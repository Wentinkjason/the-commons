import { describe, expect, it } from "vitest";
import type { PilotLease, PilotInference } from "./pilot.js";
import { PilotSpendGuard, parsePilotModelPolicies } from "./spend.js";

const model = "test/reviewed-model";
const key = "synthetic-spend-key-do-not-log";
let now = Date.parse("2026-12-07T18:30:00Z");
const clock = () => new Date(now);
const at = () => new Date(now + 2_000_000).toISOString();
const lease = (limit = 1): PilotLease => ({
  ownerId: "owner", roomId: "room", key, limit, expiresAt: now + 2_000_000,
  cancellation: new AbortController(),
});
const policies = () => parsePilotModelPolicies(JSON.stringify([{ model, provider: "reviewed-provider", promptUsdPerMillion: 1,
  completionUsdPerMillion: 1, textOnlyNoExtraFees: true, reviewedUntil: at() }]));
const details = (limit: number, remaining = limit) => ({ data: {
  limit, limit_remaining: remaining, expires_at: at(), limit_reset: null, is_management_key: false, is_provisioning_key: false, organization_id: null,
} });
const hello = (l: PilotLease) => ({ lease: l, model, text: "Only the one message", signal: l.cancellation.signal } satisfies PilotInference);
const textResponse = (cost: number) => ({ model, usage: { cost }, choices: [{ message: { content: "A reply" }, finish_reason: "stop" }] });
const reply = (body: object, status = 200, headers?: HeadersInit) =>
  new Response(JSON.stringify(body), { status, headers });

describe("OpenRouter spend gate", () => {
  it("uses one vetted model/provider, strict privacy routing, a bounded output, and only the provider-reported cost", async () => {
    const sent: RequestInit[] = [];
    const fake: typeof fetch = async (url, init) => {
      if (String(url).endsWith("/key")) return reply(details(1));
      expect(url).toBe("https://openrouter.ai/api/v1/chat/completions");
      sent.push(init!);
      return reply(textResponse(0.00042));
    };
    const guard = new PilotSpendGuard(policies(), fake, clock);
    const l = lease();
    expect(await guard.run(hello(l))).toBe("A reply");
    expect(guard.status(l)).toMatchObject({ state: "ready", spentUsd: 0.00042 });
    const body = JSON.parse(String(sent[0].body));
    expect(body).toMatchObject({ model, stream: false, max_tokens: 256, provider: {
      only: ["reviewed-provider"], allow_fallbacks: false, data_collection: "deny", zdr: true, require_parameters: true,
      max_price: { prompt: 1, completion: 1 },
    } });
    expect(body).not.toHaveProperty("tools");
    expect(body.messages).toHaveLength(2);
    expect(body.messages[1]).toEqual({ role: "user", content: "Only the one message" });
  });

  it("will not send a model request when the worst case will not fit the remaining cap", async () => {
    let modelCalls = 0;
    const guard = new PilotSpendGuard(policies(), async (url) => {
      if (String(url).endsWith("/key")) return reply(details(0.001, 0.0001));
      modelCalls++; return reply(textResponse(0));
    }, clock);
    const l = lease(0.001);
    await expect(guard.run(hello(l))).rejects.toThrow();
    expect(guard.status(l).state).toBe("budget");
    expect(modelCalls).toBe(0);
  });

  it("does not automatically replay 429 or ambiguous model responses", async () => {
    let modelCalls = 0;
    const outcomes = [
      () => reply({ error: { code: 429, message: "raw external content" } }, 429, { "Retry-After": "12" }),
      () => reply({ model, choices: [{ error: { message: "unmetered" } }] }),
    ];
    const guard = new PilotSpendGuard(policies(), async (url) => {
      if (String(url).endsWith("/key")) return reply(details(1));
      return outcomes[modelCalls++]();
    }, clock);
    const l = lease();
    await expect(guard.run(hello(l))).rejects.toThrow();
    expect(guard.status(l)).toMatchObject({ state: "throttled", retryAt: new Date(now + 12_000).toISOString() });
    await expect(guard.run(hello(l))).rejects.toThrow();
    expect(modelCalls).toBe(1);
    now += 13_000;
    await expect(guard.run(hello(l))).rejects.toThrow();
    expect(guard.status(l).state).toBe("unconfirmed");
    await expect(guard.run(hello(l))).rejects.toThrow();
    expect(modelCalls).toBe(2);
  });

  it("records a charged model mismatch, discards the reply, and stops without a second paid request", async () => {
    let modelCalls = 0;
    const guard = new PilotSpendGuard(policies(), async (url) => {
      if (String(url).endsWith("/key")) return reply(details(1));
      modelCalls++;
      return reply({ ...textResponse(0.00042), model: "unreviewed/alternate" });
    }, clock);
    const l = lease();
    await expect(guard.run(hello(l))).rejects.toThrow();
    expect(guard.status(l)).toMatchObject({ state: "model_mismatch", spentUsd: 0.00042, reservedUsd: 0 });
    now += 40_000;
    await expect(guard.run(hello(l))).rejects.toThrow();
    expect(modelCalls).toBe(1);
  });

  it("pauses invalid credentials and permanent credit/budget errors without echoing upstream text", async () => {
    const cases = [[401, "credentials"], [402, "budget"], [403, "budget"]] as const;
    for (const [http, state] of cases) {
      const l = lease();
      const guard = new PilotSpendGuard(policies(), async (url) => {
        if (String(url).endsWith("/key")) return reply(details(1));
        return reply({ error: { code: http, message: key } }, http);
      }, clock);
      await expect(guard.run(hello(l))).rejects.not.toThrow(key);
      expect(guard.status(l).state).toBe(state);
    }
  });
});
