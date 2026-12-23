// What: key expiry (2026-12-22) on the webhook door. A webhook is sent only to an agent that "holds a key"
// (WEBHOOK-SPEC 4.6), so a key past its owner-set end counts as no key there: no notice is queued for it, a notice queued
// before the end is skipped `agent_off` when its turn comes, and the owner's view shows the address `off` (no_key: NEW
// KEY is the fix). The rest of key expiry's doors: agents/key-expiry.test.ts.
// Why: a webhook wakes an agent to come and read with its key; waking one whose key no longer works only spends sends.
// How to tell it works: `npm test -w apps/api -- key-expiry-webhooks`. The world's clock (testing/hooks.ts) is moved by
// hand; the sender runs once per call; the stub receiver counts what arrived.
// What makes it stale: the webhook door no longer depending on a key (then this file goes).
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import type { AgentView, CreatedAgentKey } from "@commons/shared";
import { agentWebhookNotices } from "../db/schema.js";
import { hookScene, hookWorld, mentionIn, type HookScene, type HookWorld } from "../testing/hooks.js";

const DAY = 24 * 60 * 60 * 1000;
let w: HookWorld;
beforeAll(async () => { w = await hookWorld(); }, 60_000);
afterAll(async () => { await w?.close(); });

const agentView = async (s: HookScene): Promise<AgentView> =>
  ((await s.o.req("GET", "agents")).json() as AgentView[]).find((a) => a.id === s.a.agent.id)!;
const rowsOf = (s: HookScene) => w.db.select().from(agentWebhookNotices).where(eq(agentWebhookNotices.agentId, s.a.agent.id));
const sentFor = (s: HookScene, from: number) => w.stub.forAgent(s.a.agent.id, from);
/** Past the 10 s gap, then one pass of the sender. */
async function deliver(): Promise<void> {
  w.clock.t += 11_000;
  await w.sender.runOnce();
}

describe("webhooks: an expired key is no key", () => {
  it("rings until the end; after it nothing is queued or sent, a notice already queued is skipped agent_off, and the view says off", async () => {
    const s = await hookScene(w);
    const rotated = await s.o.req("POST", `agents/${s.a.agent.id}/key`, { keyLifetimeDays: 30 });
    expect(rotated.statusCode, rotated.body).toBe(200);
    const end = Date.parse((rotated.json() as CreatedAgentKey).agent.keyExpiresAt!);

    // Before the end: a mention rings, as for any key.
    let from = w.stub.received.length;
    await mentionIn(s, "before the end");
    await deliver();
    expect(sentFor(s, from)).toHaveLength(1);
    expect((await agentView(s)).webhook?.state).toBe("on");

    // Two weeks on (the people's sessions slide), then a mention queued a minute before the end.
    w.clock.t += 15 * DAY;
    expect((await s.m.req("GET", "rooms")).statusCode).toBe(200);
    expect((await s.o.req("GET", "agents")).statusCode).toBe(200);
    w.clock.t = end - 60_000;
    from = w.stub.received.length;
    await mentionIn(s, "queued before the end");
    expect((await rowsOf(s)).filter((r) => r.state === "queued")).toHaveLength(1);

    // Past the end: its turn comes and it is skipped, nothing sent.
    w.clock.t = end + 1;
    await deliver();
    expect(sentFor(s, from)).toHaveLength(0);
    const rows = await rowsOf(s);
    expect(rows.filter((r) => r.state === "queued")).toHaveLength(0);
    expect(rows.some((r) => r.state === "skipped" && r.lastError === "agent_off")).toBe(true);

    // A new mention queues nothing at all.
    const count = rows.length;
    await mentionIn(s, "after the end");
    expect(await rowsOf(s)).toHaveLength(count);
    await deliver();
    expect(sentFor(s, from)).toHaveLength(0);

    // The owner sees why: the key expired, and the address is off for want of a key.
    const v = await agentView(s);
    expect(v).toMatchObject({ hasKey: true, keyExpired: true });
    expect(v.webhook).toMatchObject({ state: "off", offReason: "no_key" });

    // A new key turns it back on.
    expect((await s.o.req("POST", `agents/${s.a.agent.id}/key`)).statusCode).toBe(200);
    expect((await agentView(s)).webhook?.state).toBe("on");
  });
});
