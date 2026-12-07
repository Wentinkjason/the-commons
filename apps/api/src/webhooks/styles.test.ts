// What: K1's save rules (WAKE-WHERE-IT-LIVES 5.1, WEBHOOK-SPEC 11.1), through PUT /agents/:id/webhook: each URL and token
// rule of a Claude routine, each header rule, the wake gap, which field belongs to which style, a change of style, the
// owner-only door (no agent can set, read or test any of it), the SSRF guard still in front of a header address, and
// the two new secrets: sealed under `agent:<id>`, shown back only as their last 4 characters.
// Why: a routine's token is a credential to the owner's Claude account (it starts sessions on their plan), and a
// header's value is one to their automation; neither may be stored wrong, sent elsewhere or shown again.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { WEBHOOK_SENTENCES as S, type AgentView, type SetWebhookResult } from "@commons/shared";
import { agentWebhooks, auditLog } from "../db/schema.js";
import { NOT_FOR_AGENTS } from "../agents/auth.js";
import { bearerIn, hookScene, hookWorld, PUBLIC_IP, sceneWith, type HookScene, type HookWorld } from "../testing/hooks.js";
import { mcpCall } from "../testing/mcp.js";
import { unseal } from "./seal.js";

const ROUTINE = "https://api.anthropic.com/v1/claude_code/routines/trig_01Kq9ZtYc4-x_7/fire";
const TOKEN = "sk-ant-oat01-TOKENcanary-abcdefghijklmnopqrstuvwxyz0123456789-WXYZ";
const HEADER_VALUE = "Bearer grok-HEADERcanary-0123456789-9876";

let w: HookWorld;
let bearer: ReturnType<typeof bearerIn>;
beforeAll(async () => {
  w = await hookWorld({
    resolveTable: { "hooks.test": [PUBLIC_IP], "api.anthropic.com": [PUBLIC_IP], "ten.example.com": ["10.0.0.5"], "meta.example.com": ["169.254.169.254"] },
  });
  bearer = bearerIn(w);
}, 60_000);
afterAll(async () => { await w?.close(); });

/** A PUT; the clock moves 3 minutes first, so the person's 20 changes an hour (6.1) never refuse a test's long list. */
const put = (s: HookScene, body: Record<string, unknown>) => {
  w.clock.t += 181_000;
  return s.o.req("PUT", `agents/${s.a.agent.id}/webhook`, body);
};
const refusedWith = async (s: HookScene, body: Record<string, unknown>, sentence: string, what = JSON.stringify(body)) => {
  const res = await put(s, body);
  expect(res.statusCode, `${what}: ${res.body}`).toBe(400);
  expect(res.json(), what).toEqual({ error: sentence });
};
const hookOf = async (s: HookScene) => ((await s.o.req("GET", "agents")).json() as AgentView[]).find((a) => a.id === s.a.agent.id)!.webhook;
const rowOf = async (s: HookScene) => (await w.db.select().from(agentWebhooks).where(eq(agentWebhooks.agentId, s.a.agent.id)))[0];

describe("a Claude routine at save (5.1)", () => {
  it("the URL must be exactly a routine's fire URL: every other shape is 400 with the routine sentence", async () => {
    const s = await hookScene(w);
    const id = "trig_01Kq9ZtYc4";
    for (const url of [
      `http://api.anthropic.com/v1/claude_code/routines/${id}/fire`,
      `https://api.anthropic.com/v1/claude_code/routines/${id}/fire?x=1`,
      `https://api.anthropic.com/v1/claude_code/routines/${id}/fire#x`,
      `https://api.anthropic.com/v1/claude_code/routines/${id}/fire/`,
      `https://api.anthropic.com:8443/v1/claude_code/routines/${id}/fire`,
      `https://api.anthropic.com.evil.example.com/v1/claude_code/routines/${id}/fire`,
      `https://hooks.test/v1/claude_code/routines/${id}/fire`,
      `https://user:pw@api.anthropic.com/v1/claude_code/routines/${id}/fire`,
      "https://api.anthropic.com/v1/claude_code/routines/routine_01Kq9ZtYc4/fire",
      "https://api.anthropic.com/v1/claude_code/routines/trig_/fire",
      "https://api.anthropic.com/v1/claude_code/routines/trig_a/b/fire",
      "https://api.anthropic.com/v1/claude_code/routines/trig_%2e%2e/fire",
      "https://api.anthropic.com/v1/claude_code/routines/trig_a.b/fire",
      `https://api.anthropic.com/v1/claude_code/routines/trig_${"a".repeat(129)}/fire`,
      `https://api.anthropic.com/v1/claude_code/routines/${id}/run`,
      `https://api.anthropic.com/v2/claude_code/routines/${id}/fire`,
      "not a url",
    ]) await refusedWith(s, { url, style: "claude_routine", token: TOKEN }, S.routineUrl, url);
    expect((await hookOf(s))!.style).toBe("standard"); // nothing stored
    const ok = await put(s, { url: `https://api.anthropic.com/v1/claude_code/routines/trig_${"a".repeat(128)}/fire`, style: "claude_routine", token: TOKEN });
    expect(ok.statusCode, ok.body).toBe(200);
  });

  it("the token must start sk-ant-oat01- (one line, no space, at most 1000 characters); it is needed when the address becomes a routine or names another one", async () => {
    const s = await hookScene(w);
    await refusedWith(s, { url: ROUTINE, style: "claude_routine" }, S.tokenNeeded, "no token");
    for (const token of [
      "sk-ant-api03-abcdefghijklmnop", "sk-ant-oat01-", "SK-ANT-OAT01-abcdef", " sk-ant-oat01-abcdef", "sk-ant-oat01-abc def",
      "sk-ant-oat01-abc\ndef", "sk-ant-oat01-abcdé", `sk-ant-oat01-${"a".repeat(988)}`, 12345, "",
    ]) await refusedWith(s, { url: ROUTINE, style: "claude_routine", token }, S.token, String(token).slice(0, 40));
    const at1000 = `sk-ant-oat01-${"b".repeat(987)}`;
    expect(at1000).toHaveLength(1000);
    const ok = await put(s, { url: ROUTINE, style: "claude_routine", token: at1000 });
    expect(ok.statusCode, ok.body).toBe(200);
    // The same routine again: no token needed, nothing changes. Another routine: a token is needed (it is per routine).
    expect((await put(s, { url: ROUTINE })).statusCode).toBe(200);
    expect((await put(s, { url: ROUTINE, style: "claude_routine" })).statusCode).toBe(200);
    await refusedWith(s, { url: ROUTINE.replace("trig_01Kq9ZtYc4-x_7", "trig_other") }, S.tokenNeeded, "another routine, no token");
  });

  it("a saved routine: style, a 300 s gap, the token's last 4 characters; no signing secret shown; the token sealed under agent:<id> and in no answer", async () => {
    const s = await hookScene(w);
    expect((await s.o.req("DELETE", `agents/${s.a.agent.id}/webhook`)).statusCode).toBe(200);
    const res = await put(s, { url: ROUTINE, style: "claude_routine", token: TOKEN });
    expect(res.statusCode, res.body).toBe(200);
    const out = res.json() as SetWebhookResult;
    expect(out).not.toHaveProperty("secret"); // a routine is never signed
    expect(out.agent.webhook).toMatchObject({ url: ROUTINE, host: "api.anthropic.com", style: "claude_routine", gapSec: 300, tokenHint: "WXYZ", state: "on" });
    expect(out.agent.webhook).not.toHaveProperty("headerName");
    expect(out.agent.webhook).not.toHaveProperty("headerHint");
    expect(res.body).not.toContain(TOKEN.slice(0, -4));
    const row = await rowOf(s);
    expect(row).toMatchObject({ style: "claude_routine", headerName: null, headerHint: "WXYZ", gapSec: 300 });
    expect(row.headerValueSealed).toMatch(/^v1\./);
    expect(row.headerValueSealed).not.toContain("TOKENcanary");
    expect(unseal(w.sealKey, s.a.agent.id, row.headerValueSealed!)).toBe(TOKEN);
    expect(() => unseal(w.sealKey, s.m.id, row.headerValueSealed!)).toThrow(); // another id as associated data: doesn't open
  });

  it("a new token for the same routine lifts a token pause, forgets the failures and is audited; the same token again changes nothing", async () => {
    const s = await sceneWith(w, { url: ROUTINE, style: "claude_routine", token: TOKEN });
    const sets = async () => (await w.db.select().from(auditLog).where(and(eq(auditLog.target, `agent:${s.a.agent.id}`), eq(auditLog.action, "agent.webhook.set")))).length;
    expect(await sets()).toBe(1);
    expect((await put(s, { url: ROUTINE, token: TOKEN })).statusCode).toBe(200);
    expect(await sets()).toBe(1); // the same token: nothing changed
    await w.db.update(agentWebhooks).set({ pausedAt: new Date(w.clock.t), pauseReason: "token", failCount: 1, lastStatus: 401 }).where(eq(agentWebhooks.agentId, s.a.agent.id));
    expect(await hookOf(s)).toMatchObject({ state: "paused", pauseReason: "token" });
    const fresh = `${TOKEN.slice(0, -4)}NEW1`;
    const res = await put(s, { url: ROUTINE, token: fresh });
    expect(res.statusCode).toBe(200);
    expect(res.json().agent.webhook).toMatchObject({ state: "on", failCount: 0, tokenHint: "NEW1" });
    expect(res.json().agent.webhook).not.toHaveProperty("pauseReason");
    expect(await sets()).toBe(2);
    expect(unseal(w.sealKey, s.a.agent.id, (await rowOf(s)).headerValueSealed!)).toBe(fresh);
  });
});

describe("which field belongs to which style, in order", () => {
  it("an unknown style; a token off a routine; a header off a header address; a gap on a standard address; a routine's URL on another style", async () => {
    const s = await hookScene(w);
    await refusedWith(s, { url: s.url, style: "carrier_pigeon" }, S.style);
    await refusedWith(s, { url: s.url, style: 7 }, S.style);
    await refusedWith(s, { url: s.url, token: TOKEN }, S.tokenOnlyRoutine);
    await refusedWith(s, { url: s.url, style: "header", token: TOKEN, headerName: "x-key", headerValue: "v" }, S.tokenOnlyRoutine);
    await refusedWith(s, { url: ROUTINE, style: "claude_routine", token: TOKEN, headerName: "x-key" }, S.headerOnlyHeader);
    await refusedWith(s, { url: s.url, headerValue: "v" }, S.headerOnlyHeader);
    await refusedWith(s, { url: s.url, gapSec: 600 }, S.gapNotStandard);
    await refusedWith(s, { url: ROUTINE }, S.routineUrlElsewhere, "a standard address naming a routine");
    await refusedWith(s, { url: ROUTINE, style: "header", headerName: "Authorization", headerValue: `Bearer ${TOKEN}` }, S.routineUrlElsewhere, "a header address naming a routine");
    const extra = await put(s, { url: s.url, secret: "mine" });
    expect(extra.statusCode).toBe(400);
    expect(extra.json()).toEqual({ error: "Unknown field: secret" });
  });
});

describe("a header address at save (5.1)", () => {
  it("the name: needed, letters/digits/-/_, at most 64, not one the server writes; the value: needed, one line of plain text, at most 1000, never an agent key", async () => {
    const s = await hookScene(w);
    const h = (o: Record<string, unknown>) => ({ url: "https://hooks.test/n8n", style: "header", ...o });
    await refusedWith(s, h({ headerValue: "v" }), S.headerNameNeeded);
    await refusedWith(s, h({ headerName: "x-key" }), S.headerValueNeeded);
    for (const name of ["", "x y", "x:y", "-x", "_x", "x\r\ny", "ünï", "a".repeat(65), 42]) {
      await refusedWith(s, h({ headerName: name, headerValue: "v" }), S.headerName, `name ${JSON.stringify(name)}`);
    }
    for (const name of ["Content-Type", "content-length", "HOST", "Connection", "User-Agent", "webhook-id", "Webhook-Signature", "webhook-timestamp", "Transfer-Encoding", "cookie", "Proxy-Authorization"]) {
      await refusedWith(s, h({ headerName: name, headerValue: "v" }), S.headerReserved, name);
    }
    for (const value of ["", " lead", "trail ", "a\r\nX-Evil: 1", "a\nb", "naïve", "tab\there", "x".repeat(1001), 7]) {
      await refusedWith(s, h({ headerName: "x-key", headerValue: value }), S.headerValue, `value ${JSON.stringify(value).slice(0, 30)}`);
    }
    await refusedWith(s, h({ headerName: "x-key", headerValue: s.a.key }), S.agentKeyInHeader);
    await refusedWith(s, h({ headerName: "Authorization", headerValue: `Bearer ${s.a.key}` }), S.agentKeyInHeader);
    expect((await hookOf(s))!.style).toBe("standard");
    // Saved: Authorization with a Bearer value (Grok Bot, OpenClaw); the secret it already had is kept (not shown again).
    const ok = await put(s, h({ headerName: "Authorization", headerValue: HEADER_VALUE }));
    expect(ok.statusCode, ok.body).toBe(200);
    expect(ok.json()).not.toHaveProperty("secret");
    expect(ok.json().agent.webhook).toMatchObject({ style: "header", headerName: "Authorization", headerHint: "9876", gapSec: 300, url: "https://hooks.test/n8n" });
    expect(ok.json().agent.webhook).not.toHaveProperty("tokenHint");
    expect(ok.body).not.toContain("HEADERcanary");
    expect(unseal(w.sealKey, s.a.agent.id, (await rowOf(s)).headerValueSealed!)).toBe(HEADER_VALUE);
    // A header address keeps its header when only the gap or the name changes; a new name keeps the value.
    expect((await put(s, { url: "https://hooks.test/n8n", gapSec: 900 })).json().agent.webhook).toMatchObject({ gapSec: 900, headerName: "Authorization", headerHint: "9876" });
    expect((await put(s, { url: "https://hooks.test/n8n", headerName: "x-make-apikey" })).json().agent.webhook).toMatchObject({ headerName: "x-make-apikey", headerHint: "9876" });
    // x-make-apikey (Make) and any n8n name are fine; 1000 characters is the most.
    expect((await put(s, { url: "https://hooks.test/n8n", headerName: "X_N8N_Auth", headerValue: "y".repeat(1000) })).statusCode).toBe(200);
  });

  it("review #5: every header the server writes on either style is refused as a name, in any case (the signature, id, timestamp, Host, Content-Type, Content-Length, User-Agent, Connection, anthropic-*); Authorization is the owner's own on a header address", async () => {
    const s = await hookScene(w);
    const h = (headerName: string) => ({ url: "https://hooks.test/n8n", style: "header", headerName, headerValue: "v-1234" });
    for (const name of [
      "WEBHOOK-SIGNATURE", "wEbHoOk-SiGnAtUrE", "Webhook-Id", "WEBHOOK-TIMESTAMP", "Host", "hOsT", "CONTENT-TYPE", "Content-Length",
      "User-Agent", "CONNECTION", "Anthropic-Version", "ANTHROPIC-BETA", "anthropic-anything",
    ]) await refusedWith(s, h(name), S.headerReserved, name);
    // Authorization: a header address writes none of its own (section 2's headers carry none), so it is the owner's to
    // send (Grok Bot's and OpenClaw's Bearer). A routine's Authorization is the server's, and a routine takes no header.
    const ok = await put(s, h("AUTHORIZATION"));
    expect(ok.statusCode, ok.body).toBe(200);
    await refusedWith(s, { url: ROUTINE, style: "claude_routine", token: TOKEN, headerName: "Authorization", headerValue: "Bearer x" }, S.headerOnlyHeader);
  });

  it("review B-04: a header address's value never follows a new URL unretyped (it would carry the owner's credential to another host)", async () => {
    const s = await hookScene(w);
    const ok = await put(s, { url: "https://hooks.test/n8n", style: "header", headerName: "Authorization", headerValue: HEADER_VALUE });
    expect(ok.statusCode, ok.body).toBe(200);
    // Another URL without the value: refused, and the stored address and value are untouched.
    await refusedWith(s, { url: "https://hooks.test/elsewhere" }, S.headerValueNeeded, "new URL, no value");
    await refusedWith(s, { url: "https://hooks.test/elsewhere", headerName: "x-key" }, S.headerValueNeeded, "new URL and name, no value");
    const row = await rowOf(s);
    expect(row.url).toBe("https://hooks.test/n8n");
    expect(unseal(w.sealKey, s.a.agent.id, row.headerValueSealed!)).toBe(HEADER_VALUE);
    // The same URL (as stored or as typed, the way the address rules spell it) keeps the value; a new URL with a value saves.
    expect((await put(s, { url: "https://HOOKS.test/n8n", gapSec: 600 })).statusCode).toBe(200);
    const moved = await put(s, { url: "https://hooks.test/elsewhere", headerValue: "Bearer new-value-1234" });
    expect(moved.statusCode, moved.body).toBe(200);
    expect(moved.json().agent.webhook).toMatchObject({ url: "https://hooks.test/elsewhere", headerHint: "1234" });
  });

  it("a first header address: its signing secret is shown once (the signed notice goes with the header)", async () => {
    const s = await hookScene(w);
    expect((await s.o.req("DELETE", `agents/${s.a.agent.id}/webhook`)).statusCode).toBe(200);
    const res = await put(s, { url: "https://hooks.test/grok", style: "header", headerName: "Authorization", headerValue: HEADER_VALUE });
    expect(res.statusCode).toBe(200);
    expect(res.json().secret).toMatch(/^whsec_/);
    expect(res.headers["cache-control"]).toBe("no-store");
  });

  it("the SSRF guard still stands in front of a header address: names answering private or metadata addresses are refused, nothing stored", async () => {
    const s = await hookScene(w);
    for (const host of ["ten.example.com", "meta.example.com"]) {
      await refusedWith(s, { url: `https://${host}/hook`, style: "header", headerName: "x-key", headerValue: "v" }, S.privateNetwork, host);
    }
    await refusedWith(s, { url: "https://127.0.0.1/hook", style: "header", headerName: "x-key", headerValue: "v" }, S.ipLiteral);
    await refusedWith(s, { url: "http://hooks.test/hook", style: "header", headerName: "x-key", headerValue: "v" }, S.notHttps);
    expect(await rowOf(s)).toMatchObject({ style: "standard", url: s.url, headerName: null });
  });

  it("Grok walk fix 1: an Authorization value takes the key alone and is stored with 'Bearer ' in front; an older client's full 'Bearer xxx' is kept, never doubled; other headers untouched", async () => {
    const s = await hookScene(w);
    const KEY = "grok-KEYONLYcanary-0123456789-5432";
    const sealed = async () => unseal(w.sealKey, s.a.agent.id, (await rowOf(s)).headerValueSealed!);
    // The key alone (the card's GROK BOT · OPENCLAW box since 2026-12-06): stored and sent as "Bearer <key>".
    let res = await put(s, { url: "https://hooks.test/grok", style: "header", headerName: "Authorization", headerValue: KEY });
    expect(res.statusCode, res.body).toBe(200);
    expect(await sealed()).toBe(`Bearer ${KEY}`);
    expect(res.json().agent.webhook.headerHint).toBe("5432");
    // An older client's whole value, as before: kept as it is.
    res = await put(s, { url: "https://hooks.test/grok", headerValue: `Bearer ${KEY}x` });
    expect(res.statusCode, res.body).toBe(200);
    expect(await sealed()).toBe(`Bearer ${KEY}x`);
    // Lower case and extra spaces: one "Bearer ", never two. The saved name counts when this request names none.
    res = await put(s, { url: "https://hooks.test/grok", headerValue: `bearer   ${KEY}` });
    expect(res.statusCode, res.body).toBe(200);
    expect(await sealed()).toBe(`Bearer ${KEY}`);
    // Another scheme is the owner's; another header's value is never touched.
    expect((await put(s, { url: "https://hooks.test/grok", headerValue: "Basic dXNlcjpwdw==" })).statusCode).toBe(200);
    expect(await sealed()).toBe("Basic dXNlcjpwdw==");
    expect((await put(s, { url: "https://hooks.test/grok", headerName: "x-make-apikey", headerValue: KEY })).statusCode).toBe(200);
    expect(await sealed()).toBe(KEY);
    // Grok walk fix 2: a paste's stray quote marks and spaces around the address are dropped, on every style.
    // (Review B-04, merged after: a new URL needs the header's value again, and the cleaned URL is what's compared.)
    await refusedWith(s, { url: " 'https://hooks.test/grok2\"\n" }, S.headerValueNeeded);
    res = await put(s, { url: " 'https://hooks.test/grok2\"\n", headerValue: KEY });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().agent.webhook.url).toBe("https://hooks.test/grok2");
    res = await put(s, { url: `"${ROUTINE}"`, style: "claude_routine", token: TOKEN });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().agent.webhook.url).toBe(ROUTINE);
    await refusedWith(s, { url: "https://hooks .test/grok", style: "header", headerName: "x-key", headerValue: "v" }, S.addressSpace);
    await refusedWith(s, { url: "hooks.test/grok", style: "header", headerName: "x-key", headerValue: "v" }, S.notHttps);
    res = await put(s, { url: "https://hooks.test/grok", style: "header", headerName: "Authorization", headerValue: KEY });
    expect(res.statusCode, res.body).toBe(200);
    // An agent key is still refused with the Bearer put in front of it.
    await refusedWith(s, { url: "https://hooks.test/grok", headerName: "Authorization", headerValue: s.a.key }, S.agentKeyInHeader);
  });
});

describe("the wake gap (5.3)", () => {
  it("a whole number of seconds, 120 to 3600; default 300; a standard address shows none", async () => {
    const s = await hookScene(w);
    expect(await hookOf(s)).not.toHaveProperty("gapSec");
    for (const gapSec of [119, 3601, 0, -5, 300.5, "300", null]) {
      await refusedWith(s, { url: ROUTINE, style: "claude_routine", token: TOKEN, gapSec }, S.gap, String(gapSec));
    }
    for (const gapSec of [120, 3600, 600]) {
      const res = await put(s, { url: ROUTINE, style: "claude_routine", token: TOKEN, gapSec });
      expect(res.statusCode, res.body).toBe(200);
      expect(res.json().agent.webhook.gapSec).toBe(gapSec);
    }
  });
});

describe("changing style", () => {
  it("a routine that becomes standard gets a new signing secret, shown once, and drops its token; standard to header keeps the secret; header to standard drops the header", async () => {
    const s = await sceneWith(w, { url: ROUTINE, style: "claude_routine", token: TOKEN, gapSec: 120 });
    expect(s.secret).toBe("");
    const std = await put(s, { url: "https://hooks.test/plain", style: "standard" });
    expect(std.statusCode, std.body).toBe(200);
    const secret = std.json().secret as string;
    expect(secret).toMatch(/^whsec_/);
    expect(std.headers["cache-control"]).toBe("no-store");
    expect(std.json().agent.webhook).toMatchObject({ style: "standard", url: "https://hooks.test/plain" });
    for (const k of ["gapSec", "tokenHint", "headerName", "headerHint"]) expect(std.json().agent.webhook).not.toHaveProperty(k);
    expect(await rowOf(s)).toMatchObject({ style: "standard", headerName: null, headerValueSealed: null, headerHint: null });
    const hdr = await put(s, { url: "https://hooks.test/plain", style: "header", headerName: "x-key", headerValue: "abc-1234" });
    expect(hdr.json()).not.toHaveProperty("secret");
    expect(hdr.json().agent.webhook).toMatchObject({ style: "header", headerName: "x-key", headerHint: "1234", gapSec: 120 });
    expect(unseal(w.sealKey, s.a.agent.id, (await rowOf(s)).secretSealed)).toBe(secret); // the secret kept
    expect((await put(s, { url: "https://hooks.test/plain", style: "standard" })).json().agent.webhook).toMatchObject({ style: "standard" });
    expect(await rowOf(s)).toMatchObject({ headerName: null, headerValueSealed: null, headerHint: null });
  });
});

describe("owner only (WEBHOOK-SPEC 5.3, unchanged)", () => {
  it("an agent key: 403 on PUT with any style, on TEST and on the notices; its own views and MCP whoami carry no style, token or hint; someone else's agent 404", async () => {
    const s = await sceneWith(w, { url: ROUTINE, style: "claude_routine", token: TOKEN });
    for (const body of [
      { url: ROUTINE, style: "claude_routine", token: TOKEN },
      { url: "https://hooks.test/x", style: "header", headerName: "x-key", headerValue: "v" },
      { url: "https://hooks.test/x", gapSec: 600 },
    ]) {
      const res = await bearer(s.a.key, "PUT", `agents/${s.a.agent.id}/webhook`, body);
      expect(res.statusCode).toBe(403);
      expect(res.json()).toEqual({ error: NOT_FOR_AGENTS });
    }
    for (const [m, u] of [["POST", "webhook/test"], ["GET", "webhook/notices"], ["DELETE", "webhook"], ["POST", "webhook/secret"]] as const) {
      expect((await bearer(s.a.key, m, `agents/${s.a.agent.id}/${u}`)).statusCode, `${m} ${u}`).toBe(403);
    }
    expect((await bearer(s.a.key, "PATCH", "agents/me", { webhook: { style: "header" } })).statusCode).toBe(400);
    const me = await bearer(s.a.key, "GET", "agents/me");
    const who = await mcpCall(w.app, s.a.key, "whoami");
    for (const [what, text] of [["agents/me", me.body], ["whoami", who.text]] as const) {
      for (const never of ["webhook", "claude_routine", "tokenHint", "api.anthropic.com", "WXYZ", "TOKENcanary"]) expect(text, `${what} ${never}`).not.toContain(never);
    }
    const stranger = await s.m.req("PUT", `agents/${s.a.agent.id}/webhook`, { url: ROUTINE, style: "claude_routine", token: TOKEN });
    expect(stranger.statusCode).toBe(404);
    expect(stranger.json()).toEqual({ error: "Agent not found" });
    expect((await rowOf(s)).headerHint).toBe("WXYZ"); // untouched
  });
});
