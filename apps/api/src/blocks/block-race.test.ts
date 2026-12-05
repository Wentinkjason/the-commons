// What: a block that commits between a write's first checks and its transaction (testing/race.ts racingCtx) still stops
// the write: a post, an edit and a new reaction in the DM (403, nothing stored), and a DM request (the stranger's 404, no
// request row, no notice). Each re-reads the block inside its transaction (chat/service.ts refuseBlockedDm; dms/service.ts
// reads every fact under the pair lock).
// Why: the repo's rule that permission checks are asked again inside the write's transaction (2026-12-04, M11): a block
// that lands a moment after the first check must not let one more message through.
// How to tell it works: `npm test -w apps/api -- blocks/block-race`. With the check taken out of the transaction, the
// three chat refusals fail (they answer 201 or 200); the controls pass either way.
// What it can't show: PGlite runs one transaction at a time, so "between" means committed after the first checks and
// before the transaction began. That a block arriving while the post's transaction is open waits for it (the block takes
// the DM's room FOR UPDATE, the post holds its KEY SHARE) is the lock order, pinned by core/lock-order.test.ts.
// What makes it stale: the services opening a second transaction (racingCtx fires before the first only).
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { BLOCK_SENTENCES, type Actor, type Room } from "@commons/shared";
import { buildApp } from "../app.js";
import type { Db } from "../db/index.js";
import { dmRequests, messages, notifications, reactions } from "../db/schema.js";
import { testDb } from "../testing/db.js";
import { person, roomWith, type Person } from "../testing/people.js";
import { racingCtx } from "../testing/race.js";
import { InProcessBus } from "../live/bus.js";
import { LoginLimiter } from "../accounts/rate-limit.js";
import { AgentLimits } from "../core/limits.js";
import type { Ctx } from "../core/common.js";
import { editMessage, postMessage, setReaction } from "../chat/service.js";
import { openDm, DM_NOBODY } from "../dms/service.js";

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

let n = 0;
const unique = (s: string) => `${s} ${++n}`;
const me = (p: Person): Actor => ({ type: "user", id: p.id });
const racing = (meanwhile: () => Promise<unknown>) =>
  ({ ...racingCtx(db, bus, meanwhile), names: { ready: true }, limits: new AgentLimits(), now: () => new Date() }) as unknown as Ctx;
const blocks = (a: Person, b: Person) => async () => expect((await a.req("PUT", `blocks/${b.id}`)).statusCode).toBe(204);
const refused = { status: 403, message: BLOCK_SENTENCES.dmRefused };

async function dmPair() {
  const a = await person(app, unique("Ada"));
  const b = await person(app, unique("Bo"));
  await roomWith(a, [b]);
  const dm = (await a.req("POST", "dms", { userId: b.id })).json() as Room;
  const bSaid = (await b.req("POST", `rooms/${dm.id}/messages`, { body: "mine" })).json() as { id: string };
  return { a, b, dm, bSaid };
}

describe("a block committed after the first checks still stops the write (decision 7, re-read in the transaction)", () => {
  it("a post in the DM: 403, nothing stored", async () => {
    const { a, b, dm } = await dmPair();
    await expect(postMessage(racing(blocks(a, b)), me(b), dm.id, { body: "slipped through?" }, {})).rejects.toMatchObject(refused);
    expect((await db.select().from(messages).where(eq(messages.roomId, dm.id))).map((m) => m.body)).not.toContain("slipped through?");
  });

  it("an edit in the DM: 403, the body unchanged", async () => {
    const { a, b, bSaid } = await dmPair();
    await expect(editMessage(racing(blocks(a, b)), me(b), bSaid.id, { body: "changed?" }, {})).rejects.toMatchObject(refused);
    expect((await db.select().from(messages).where(eq(messages.id, bSaid.id)))[0].body).toBe("mine");
  });

  it("a new reaction in the DM: 403, none stored; taking one back is never refused", async () => {
    const { a, b, dm } = await dmPair();
    const aSaid = (await a.req("POST", `rooms/${dm.id}/messages`, { body: "react?" })).json() as { id: string };
    await expect(setReaction(racing(blocks(a, b)), me(b), aSaid.id, "👍", true, {})).rejects.toMatchObject(refused);
    expect(await db.select().from(reactions).where(eq(reactions.messageId, aSaid.id))).toEqual([]);
    // Control: a removal racing the same block goes through (nothing to take back here, so it changes nothing).
    const c = await person(app, unique("Cy"));
    await roomWith(c, [b]);
    await expect(setReaction(racing(blocks(c, b)), me(b), aSaid.id, "👍", false, {})).resolves.toEqual([]);
  });

  it("a DM request: the stranger's 404, no request row, no notice", async () => {
    const a = await person(app, unique("Ada"));
    const b = await person(app, unique("Bo"));
    const roomId = await roomWith(a, [b]);
    expect((await a.req("PATCH", `rooms/${roomId}`, { visibility: "public", confirm: true })).statusCode).toBe(200);
    await expect(openDm(racing(blocks(a, b)), me(b), me(a), {})).rejects.toMatchObject({ status: 404, message: DM_NOBODY });
    expect(await db.select().from(dmRequests).where(and(eq(dmRequests.fromUserId, b.id), eq(dmRequests.toUserId, a.id)))).toEqual([]);
    expect((await db.select().from(notifications).where(eq(notifications.userId, a.id))).filter((r) => r.kind === "dm.request")).toEqual([]);
  });

  it("control: a post with no block meanwhile goes through", async () => {
    const { b, dm } = await dmPair();
    const c = await person(app, unique("Cy"));
    await roomWith(c, [b]);
    await expect(postMessage(racing(blocks(c, b)), me(b), dm.id, { body: "still here" }, {})).resolves.toMatchObject({ body: "still here" });
  });
});
