// What: owner decision 2026-12-04 item 10 (TG 37223; outside review M10): people keep word reactions as well as emoji,
// and one message carries at most MAX_DISTINCT_REACTIONS (20) different reactions. The 21st different one is 409 with
// REACTION_CAP_SENTENCE and nothing stored; adding to one already there always works; spellings of one emoji count once
// (canonEmoji, the chips' rule); a chip that empties frees its place; an agent meets the same cap; and the cap is read
// again inside the transaction under the message row's lock (a 20th that committed after my first checks counts).
// Why: a message's reactions are drawn on every screen that shows it; with no cap one person (or script) could hang
// hundreds of chips on it.
// How to tell it works: `npm test -w apps/api -- reaction-cap`.
// What makes it stale: the owner changing the number (packages/shared MAX_DISTINCT_REACTIONS), people limited to emoji
// (decision 10 said they keep words).
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { MAX_DISTINCT_REACTIONS, REACTION_CAP_SENTENCE, type Actor, type CreatedAgentKey, type MessageView, type Reaction } from "@commons/shared";
import { buildApp } from "../app.js";
import type { Db } from "../db/index.js";
import { reactions } from "../db/schema.js";
import { testDb } from "../testing/db.js";
import { person, roomWith, type Person } from "../testing/people.js";
import { racingCtx } from "../testing/race.js";
import { InProcessBus } from "../live/bus.js";
import { LoginLimiter } from "../accounts/rate-limit.js";
import { AgentLimits } from "../core/limits.js";
import type { Ctx } from "../core/common.js";
import { setReaction } from "./service.js";

let db: Db;
let close: () => Promise<void>;
let app: ReturnType<typeof buildApp>;
const bus = new InProcessBus();
beforeAll(async () => {
  ({ db, close } = await testDb());
  app = buildApp({ db, bus, badKeyLimiter: new LoginLimiter(100_000) });
  await app.ready();
}, 60_000);
afterAll(async () => {
  await app?.close();
  await close?.();
});

const react = (p: Person, m: { id: string }, e: string) => p.req("PUT", `messages/${m.id}/reactions/${encodeURIComponent(e)}`);
const unreact = (p: Person, m: { id: string }, e: string) => p.req("DELETE", `messages/${m.id}/reactions/${encodeURIComponent(e)}`);
/** 19 emoji and one word: 20 different reactions. */
const TWENTY = ["👍", "🎉", "😀", "🔥", "🙏", "👀", "💯", "🚀", "😂", "😍", "🤔", "👏", "🙌", "✅", "⭐", "🍕", "🌈", "🐢", "🎸", "nice"];

async function setup() {
  const a = await person(app);
  const b = await person(app);
  const roomId = await roomWith(a, [b]);
  const m = (await a.req("POST", `rooms/${roomId}/messages`, { body: "react away" })).json() as MessageView;
  return { a, b, roomId, m };
}

describe("at most 20 different reactions on one message; people keep words (decision 10)", () => {
  it("20 different (a word among them) go on; the 21st different is 409 and stores nothing; adding to one there still works", async () => {
    const { a, b, m } = await setup();
    for (const e of TWENTY) expect((await react(a, m, e)).statusCode, e).toBe(200);
    const over = await react(a, m, "🦄");
    expect([over.statusCode, over.json()]).toEqual([409, { error: REACTION_CAP_SENTENCE }]);
    const over2 = await react(b, m, "wow");
    expect([over2.statusCode, over2.json()]).toEqual([409, { error: REACTION_CAP_SENTENCE }]);
    const joined = await react(b, m, "nice"); // a word chip that's there: B adds to it
    expect(joined.statusCode).toBe(200);
    expect((joined.json() as Reaction[]).find((r) => r.emoji === "nice")).toEqual({ emoji: "nice", count: 2, mine: true });
    expect((await react(a, m, "👍")).statusCode).toBe(200); // my own again: nothing changes, never refused
    const rows = await db.select().from(reactions).where(eq(reactions.messageId, m.id));
    expect(new Set(rows.map((r) => r.emoji)).size).toBe(MAX_DISTINCT_REACTIONS);
    // A spelling of one there ("❤" is "❤️") counts as that one: still refused while ❤️ isn't on, accepted as one when it is.
    expect((await react(b, m, "❤")).statusCode).toBe(409);
    // A chip that empties frees its place.
    expect((await unreact(a, m, "🎸")).statusCode).toBe(200);
    expect((await react(b, m, "❤")).statusCode).toBe(200);
    expect((await react(a, m, "❤️")).statusCode).toBe(200); // the same chip, the other spelling
    expect((await react(a, m, "🦄")).statusCode).toBe(409);
  });

  it("people react with words; an agent meets the same cap (with its one-emoji rule)", async () => {
    const { a, roomId } = await setup();
    const made = await a.req("POST", "agents", { name: `Cap Bot ${Date.now()}` });
    const bot = made.json() as CreatedAgentKey;
    expect((await a.req("POST", `rooms/${roomId}/agents`, { agentId: bot.agent.id })).statusCode).toBe(201);
    // Posted after the agent joined, so its read scope shows it.
    const m = (await a.req("POST", `rooms/${roomId}/messages`, { body: "for people and the bot" })).json() as MessageView;
    for (const w of ["+1", "hello", "lgtm"]) expect((await react(a, m, w)).statusCode, w).toBe(200);
    for (const e of TWENTY.slice(0, 17)) expect((await react(a, m, e)).statusCode, e).toBe(200);
    const asBot = (e: string) => app.inject({ method: "PUT", url: `/api/v1/messages/${m.id}/reactions/${encodeURIComponent(e)}`, headers: { authorization: `Bearer ${bot.key}` } });
    expect((await asBot("🦄")).statusCode).toBe(409);
    expect((await asBot("👍")).statusCode).toBe(200);
  });

  it("the cap is read again in the transaction: a 20th that committed after my first checks makes mine the 21st (409)", async () => {
    const { a, b, m } = await setup();
    for (const e of TWENTY.slice(0, 19)) expect((await react(a, m, e)).statusCode).toBe(200);
    const meanwhile = async () => expect((await react(a, m, "nice")).statusCode).toBe(200);
    const ctx = { ...racingCtx(db, bus, meanwhile), names: { ready: true }, limits: new AgentLimits(), now: () => new Date() } as unknown as Ctx;
    const actor: Actor = { type: "user", id: b.id };
    await expect(setReaction(ctx, actor, m.id, "🦄", true, {})).rejects.toMatchObject({ status: 409, message: REACTION_CAP_SENTENCE });
    expect((await db.select().from(reactions).where(eq(reactions.messageId, m.id))).filter((r) => r.emoji === "🦄")).toEqual([]);
  });
});
