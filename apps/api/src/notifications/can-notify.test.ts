// What: PHASE3-SPEC C0b's canNotify(from, to) seam. Every notification row and every mention row is written by one
// function (notifications/write.ts addressMembers), which asks canNotify for each target first; today canNotify is always
// true (M8's personal block fills it). Here the module is replaced by one that refuses one person, and a post that
// names them (by id and by typed "@name") writes no message_mentions row and no notification for them, while the other
// person named is notified as before and the post itself is a plain 201.
// Why: M8 promises that every notification and mention kind, present and future, passes through canNotify; that only
// holds if there is one writer and it asks. Later kinds (card.assigned, card.mention, card.comment, moderation) are
// written through addressMembers too.
// How to tell it works: `npm test -w apps/api` (in-memory PGlite, app.inject).
// What makes it stale: M8 (canNotify reads user_blocks; this file's stand-in then becomes the real block).
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import type { MessageView } from "@commons/shared";
import { buildApp } from "../app.js";
import type { Db } from "../db/index.js";
import { messageMentions, notifications } from "../db/schema.js";
import { testDb } from "../testing/db.js";
import { person, roomWith } from "../testing/people.js";
import { InProcessBus } from "../live/bus.js";
import { AgentLimits } from "../core/limits.js";
import { postSystemLine } from "../chat/system-lines.js";

const refused = vi.hoisted(() => ({ ids: new Set<string>(), asked: [] as string[] }));
vi.mock("./can-notify.js", () => ({
  canNotify: async (_db: unknown, from: { type: string; id: string }, to: { type: string; id: string }) => {
    refused.asked.push(`${from.type}:${from.id}>${to.type}:${to.id}`);
    return !refused.ids.has(to.id);
  },
}));

let db: Db;
let close: () => Promise<void>;
let app: ReturnType<typeof buildApp>;
beforeAll(async () => {
  ({ db, close } = await testDb());
  app = buildApp({ db });
  await app.ready();
}, 60_000);
afterAll(async () => {
  await app?.close();
  await close?.();
});

describe("canNotify gates every notification and mention row (PHASE3-SPEC C0b)", () => {
  it("a refused target gets no mention row and no notification; the others do; the post is 201", async () => {
    const author = await person(app, "Gate Author");
    const blocker = await person(app, "Gate Blocker");
    const other = await person(app, "Gate Other");
    const roomId = await roomWith(author, [blocker, other]);
    refused.ids.add(blocker.id);
    const res = await author.req("POST", `rooms/${roomId}/messages`, {
      body: "hi @Gate Blocker and @Gate Other", mentions: [{ type: "user", id: blocker.id }],
    });
    expect(res.statusCode, res.body).toBe(201);
    const msg = res.json() as MessageView;
    const rows = await db.select().from(messageMentions).where(eq(messageMentions.messageId, msg.id));
    expect(rows.map((r) => r.memberId)).toEqual([other.id]);
    const notes = await db.select().from(notifications);
    expect(notes.filter((n) => n.userId === blocker.id)).toHaveLength(0);
    expect(notes.filter((n) => n.userId === other.id)).toHaveLength(1);
    expect(refused.asked).toEqual(expect.arrayContaining([`user:${author.id}>user:${blocker.id}`, `user:${author.id}>user:${other.id}`]));
  });

  it("a stored system line's mentions ask it too (PHASE3-SPEC B1): a refused target gets no row; the line posts", async () => {
    const author = await person(app, "Line Author");
    const blocker = await person(app, "Line Blocker");
    const other = await person(app, "Line Other");
    const roomId = await roomWith(author, [blocker, other]);
    refused.ids.add(blocker.id);
    const bus = new InProcessBus();
    const ctx = { db, bus, names: { ready: true }, limits: new AgentLimits(), now: () => new Date() };
    const line = await postSystemLine(ctx, {
      roomId, actor: { type: "user", id: author.id }, system: { kind: "doc.created", docId: roomId },
      mentions: [{ type: "user", id: blocker.id }, { type: "user", id: other.id }],
    });
    expect(line).not.toBeNull();
    const rows = await db.select().from(messageMentions).where(eq(messageMentions.messageId, line!.id));
    expect(rows.map((r) => r.memberId)).toEqual([other.id]);
    expect(refused.asked).toContain(`user:${author.id}>user:${blocker.id}`);
  });
});
