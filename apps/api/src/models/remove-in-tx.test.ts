// What: DELETE /model-builds/:id and DELETE /model-steps/:id ask their permission check again INSIDE their transaction,
// on the transaction's own handle: assertCan (wrapped for this file by vi.mock, the real one still deciding) is handed
// the very transaction removeBuild / removeStep opened (the app's db is wrapped so every transaction it opens is known),
// never ctx.db; the first check, before the transaction, is handed ctx.db. A control: a mute made inside that same
// transaction, before the check, is seen (403 `You are muted in this room`, nothing removed, the mute rolled back with
// the transaction).
// Why: both services passed ctx.db to assertCan inside the transaction (2026-12-04 repair), so a check that reads the
// database (M2b's mute read, through assertCan's `_db`) would read outside the transaction: on PostgreSQL the committed
// state, not the transaction's own; on PGlite, which runs one transaction at a time, a read through ctx.db while the
// transaction is open waits for it, a deadlock.
// Why no behaviour test tells them apart today: assertCan reads nothing through its handle yet (`_db` is unused until
// M2b), and the member it judges is the row the transaction re-read through `tx` (buildForMember / find), so the mute
// control passes on the old code too. The handle test is the code-level assertion: it fails on the old code (the
// in-transaction call was handed ctx.db).
// How to tell it works: `npm test -w apps/api -- models/remove-in-tx`.
// What makes it stale: M2b (assertCan reading sanctions: then a sanction written inside the transaction becomes the
// behaviour test), removeBuild or removeStep opening a second transaction, the app wrapping its db so ctx.db is not the
// object buildApp was handed.
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { and, eq, sql } from "drizzle-orm";
import type { StepView } from "@commons/shared";
import type { Db } from "../db/index.js";
import { modelBuilds, modelSteps, roomMembers } from "../db/schema.js";
import type { Tx } from "../core/common.js";
import { MUTED } from "../core/access.js";
import { testDb } from "../testing/db.js";
import { call, fullBuild, makeModel, modelWorld, type ModelWorld } from "../testing/models.js";

const seen = vi.hoisted(() => ({
  calls: [] as { handle: unknown; verb: string; memberId: string; refused: boolean }[],
}));
vi.mock("../core/access.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("../core/access.js")>();
  const assertCan: typeof real.assertCan = async (handle, member, verb, now) => {
    const row = { handle, verb, memberId: member.memberId, refused: false };
    seen.calls.push(row);
    try {
      return await real.assertCan(handle, member, verb, now);
    } catch (err) {
      row.refused = true;
      throw err;
    }
  };
  return { ...real, assertCan };
});

let realDb: Db;
let close: () => Promise<void>;
let w: ModelWorld;
/** Every transaction handle the app's db has opened. */
const opened = new WeakSet<object>();
/** Run inside the next transaction the app opens, before its body (then cleared). */
let first: ((tx: Tx) => Promise<void>) | null = null;

beforeAll(async () => {
  ({ db: realDb, close } = await testDb());
  const tracked = new Proxy(realDb, {
    get(target, prop, receiver) {
      if (prop === "transaction") {
        return (fn: (tx: Tx) => Promise<unknown>, config?: Parameters<Db["transaction"]>[1]) => target.transaction(async (tx) => {
          opened.add(tx);
          const hook = first;
          first = null;
          if (hook) await hook(tx);
          return fn(tx);
        }, config);
      }
      const v = Reflect.get(target, prop, receiver);
      return typeof v === "function" ? v.bind(target) : v;
    },
  });
  w = await modelWorld(tracked);
}, 60_000);
afterAll(async () => {
  await w?.app.close();
  await close?.();
});

const agent = () => ({ key: w.key });
/** The `work` checks made for the world's agent since `from`. */
const workChecks = (from: number) => seen.calls.slice(from).filter((c) => c.verb === "work" && c.memberId === w.agentId);
const isMuted = async () => {
  const [row] = await realDb.select({ p: roomMembers.permissions }).from(roomMembers)
    .where(and(eq(roomMembers.roomId, w.roomId), eq(roomMembers.memberType, "agent"), eq(roomMembers.memberId, w.agentId)));
  return (row.p as { muted?: boolean }).muted === true;
};
/** A mute of the world's agent, written through the transaction it is handed (uncommitted until it commits). */
const muteIn = (tx: Tx) => tx.execute(sql`update room_members set permissions = permissions || '{"muted": true}'::jsonb
  where room_id = ${w.roomId} and member_type = 'agent' and member_id = ${w.agentId}`).then(() => undefined);

describe("removeBuild and removeStep check `work` inside their transaction, on its handle", () => {
  it("DELETE /model-builds/:id: the first check gets ctx.db, the check inside gets the transaction it runs in", async () => {
    const doc = await makeModel(w);
    const id = (await fullBuild(w, agent(), doc)).started.build.id;
    const from = seen.calls.length;
    const res = await call(w.app, agent(), "DELETE", `model-builds/${id}`);
    expect(res.statusCode, res.body).toBe(204);
    const checks = workChecks(from);
    expect(checks).toHaveLength(2);
    expect(opened.has(checks[0].handle as object)).toBe(false); // before the transaction: ctx.db
    expect(opened.has(checks[1].handle as object)).toBe(true); // inside it: that transaction's tx, not ctx.db
  });

  it("DELETE /model-steps/:id: the same", async () => {
    const doc = await makeModel(w);
    const step = await call(w.app, agent(), "POST", `docs/${doc.id}/steps`, { text: "a note" });
    expect(step.statusCode, step.body).toBe(201);
    const from = seen.calls.length;
    const res = await call(w.app, agent(), "DELETE", `model-steps/${(step.json() as StepView).id}`);
    expect(res.statusCode, res.body).toBe(204);
    const checks = workChecks(from);
    expect(checks).toHaveLength(2);
    expect(opened.has(checks[0].handle as object)).toBe(false);
    expect(opened.has(checks[1].handle as object)).toBe(true);
  });

  it("control: a mute written inside the same transaction, before the check, is seen; nothing removed; the mute rolls back", async () => {
    const doc = await makeModel(w);
    const buildId = (await fullBuild(w, agent(), doc)).started.build.id;
    const step = (await call(w.app, agent(), "POST", `docs/${doc.id}/steps`, { text: "kept" })).json() as StepView;

    let from = seen.calls.length;
    first = muteIn;
    const rm = await call(w.app, agent(), "DELETE", `model-builds/${buildId}`);
    expect([rm.statusCode, rm.json()]).toEqual([403, { error: MUTED }]);
    expect(workChecks(from).map((c) => c.refused)).toEqual([false, true]); // the first check passed; the one inside refused
    expect((await realDb.select({ s: modelBuilds.state }).from(modelBuilds).where(eq(modelBuilds.id, buildId)))[0].s).toBe("ready");
    expect(await isMuted()).toBe(false); // the mute was the refused transaction's own

    from = seen.calls.length;
    first = muteIn;
    const rs = await call(w.app, agent(), "DELETE", `model-steps/${step.id}`);
    expect([rs.statusCode, rs.json()]).toEqual([403, { error: MUTED }]);
    expect(workChecks(from).map((c) => c.refused)).toEqual([false, true]);
    expect((await realDb.select({ r: modelSteps.removedAt }).from(modelSteps).where(eq(modelSteps.id, step.id)))[0].r).toBeNull();
    expect(await isMuted()).toBe(false);
  });
});
