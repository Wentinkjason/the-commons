// What: check-then-act races on room roles and membership (outside review 2026-12-02, H5). changeRole, leaveRoom,
// updateRoomSettings and updateRoomAgent checked the caller's (and the target's) role before their transaction and
// wrote under the room lock without reading those rows again. Each test here puts the competing write between the
// service's own pre-check and its transaction (testing/race.ts) and then checks the invariants: a live room has exactly
// one owner; the caller's role as it stands under the lock must still permit the write; the target must still be a
// member; a refused write leaves no audit row and publishes no event. A refusal answers as the pre-check would have.
// Why: two hand-offs at once left two owners; a hand-off crossing the target's leave left none (no one could delete
// the room, switch its visibility or change its settings again); a mod demoted to guest still changed roles and agents.
// How to tell it works: `npm test -w apps/api`; with the re-reads under the lock removed, every test here fails
// (checked when written, 2026-12-02).
// What it can't show: PGlite runs one transaction at a time, so "between" here means "committed after the service's
// first reads and before its transaction began". The case where both transactions are open at once on Postgres rests
// on lockRoom (FOR UPDATE on the room row) and on READ COMMITTED's fresh snapshot per statement, which no test here runs.
// What makes it stale: a service that opens more than one transaction (racingCtx fires before the first only), or rooms
// gaining a second owner.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import type { Actor, CreatedAgentKey, RoomRole } from "@commons/shared";
import { buildApp } from "../app.js";
import { auditLog, roomAgentState, roomMembers, rooms } from "../db/schema.js";
import type { Db } from "../db/index.js";
import { testDb } from "../testing/db.js";
import { person, roomWith, type Person } from "../testing/people.js";
import { racingCtx } from "../testing/race.js";
import { InProcessBus, type BusEvent } from "../live/bus.js";
import { LoginLimiter } from "../accounts/rate-limit.js";
import { changeRole, leaveRoom, OWNER_COUNT_WRONG } from "./service.js";
import {
  MODS_ONLY_PERMS, OWNER_ONLY_FULL, OWNER_ONLY_SETTINGS, agentSettingsOf, updateRoomAgent, updateRoomSettings,
} from "./agents.js";

let db: Db;
let close: () => Promise<void>;
let app: ReturnType<typeof buildApp>;
const bus = new InProcessBus();
const events: BusEvent[] = [];
beforeAll(async () => {
  ({ db, close } = await testDb());
  app = buildApp({ db, bus, badKeyLimiter: new LoginLimiter(100_000) });
  bus.subscribe((ev) => events.push(ev));
  await app.ready();
}, 60_000);
afterAll(async () => {
  await app?.close();
  await close?.();
});

let n = 0;
const unique = (s: string) => `${s} ${++n}`;
const ctx = () => ({ db, bus });
const me = (p: Person): Actor => ({ type: "user", id: p.id });
/** A context whose first transaction waits for `meanwhile` to commit: the competing write lands in the gap. */
const racing = (meanwhile: () => Promise<unknown>) => racingCtx(db, bus, meanwhile);

const setRole = async (o: Person, roomId: string, who: Person, role: RoomRole) =>
  expect((await o.req("PATCH", `rooms/${roomId}/members/user/${who.id}`, { role })).statusCode).toBe(200);

/** Owner O with A and B (members) and D (a mod), policy `members` so a member can bring an agent. */
async function cast() {
  const [o, a, b, d] = [await person(app, unique("Owner")), await person(app, unique("A")), await person(app, unique("B")), await person(app, unique("Mod"))];
  const roomId = await roomWith(o, [a, b, d], unique("race room"));
  await setRole(o, roomId, d, "mod");
  expect((await o.req("PATCH", `rooms/${roomId}/settings`, { agents: { policy: "members" } })).statusCode).toBe(200);
  return { o, a, b, d, roomId };
}

const owners = async (roomId: string) =>
  (await db.select().from(roomMembers).where(and(eq(roomMembers.roomId, roomId), eq(roomMembers.role, "owner")))).map((r) => r.memberId);
const roleOf = async (roomId: string, p: Person) =>
  (await db.select().from(roomMembers).where(and(eq(roomMembers.roomId, roomId), eq(roomMembers.memberId, p.id))))[0]?.role;
const auditRows = async (roomId: string, action: string, target?: string) =>
  (await db.select().from(auditLog).where(and(eq(auditLog.roomId, roomId), eq(auditLog.action, action))))
    .filter((r) => target === undefined || r.target === target);
const eventsFor = (roomId: string, event: string, id: string) =>
  events.filter((e) => e.roomId === roomId && e.event === event && (e.data as { id?: string }).id === id);

describe("H5: role and membership races (outside review 2026-12-02)", () => {
  it("two hand-offs at once: the second finds its caller a mod under the lock and is refused; one owner", async () => {
    const { o, a, b, roomId } = await cast();
    // O's hand-off to A commits after O's hand-off to B passed its pre-check (O still owner) and before its transaction.
    const raced = racing(() => changeRole(ctx(), me(o), roomId, me(a), "owner", {}));
    await expect(changeRole(raced, me(o), roomId, me(b), "owner", {}))
      .rejects.toMatchObject({ status: 403, message: "Mods can only set member or guest" }); // what O, now a mod, is told
    expect(await owners(roomId)).toEqual([a.id]);
    expect(await roleOf(roomId, b)).toBe("member");
    expect(await auditRows(roomId, "member.role", `user:${b.id}:owner`)).toHaveLength(0);
    expect(eventsFor(roomId, "member.updated", b.id)).toHaveLength(0);
  });

  it("a hand-off crossing the target's leave: the target is gone under the lock, 404, and the room keeps its owner", async () => {
    const { o, a, roomId } = await cast();
    const raced = racing(() => leaveRoom(ctx(), me(a), roomId, {}));
    await expect(changeRole(raced, me(o), roomId, me(a), "owner", {})).rejects.toMatchObject({ status: 404, message: "No such member" });
    expect(await owners(roomId)).toEqual([o.id]);
    expect(await auditRows(roomId, "member.role")).toHaveLength(1); // cast()'s mod only
    expect(eventsFor(roomId, "member.updated", o.id)).toHaveLength(0);
  });

  it("a leave crossing a hand-off to the leaver: the leaver is the owner under the lock, 409, and stays", async () => {
    const { o, a, roomId } = await cast();
    const raced = racing(() => changeRole(ctx(), me(o), roomId, me(a), "owner", {}));
    await expect(leaveRoom(raced, me(a), roomId, {}))
      .rejects.toMatchObject({ status: 409, message: "Hand the room to someone else before leaving" });
    expect(await owners(roomId)).toEqual([a.id]);
    expect(await auditRows(roomId, "member.leave")).toHaveLength(0);
    expect(eventsFor(roomId, "member.left", a.id)).toHaveLength(0);
  });

  it("two leaves at once: the second finds no membership under the lock, 404, one audit row and one member.left", async () => {
    const { a, roomId } = await cast();
    const raced = racing(() => leaveRoom(ctx(), me(a), roomId, {}));
    await expect(leaveRoom(raced, me(a), roomId, {})).rejects.toMatchObject({ status: 404, message: "Room not found" });
    expect(await auditRows(roomId, "member.leave")).toHaveLength(1);
    expect(eventsFor(roomId, "member.left", a.id)).toHaveLength(1);
  });

  it("a mod demoted to guest meanwhile changes no one's role", async () => {
    const { o, a, d, roomId } = await cast();
    const raced = racing(() => changeRole(ctx(), me(o), roomId, me(d), "guest", {}));
    await expect(changeRole(raced, me(d), roomId, me(a), "guest", {}))
      .rejects.toMatchObject({ status: 403, message: "Only the owner or a mod can change roles" });
    expect(await roleOf(roomId, a)).toBe("member");
    expect(await auditRows(roomId, "member.role", `user:${a.id}:guest`)).toHaveLength(0);
    expect(eventsFor(roomId, "member.updated", a.id)).toHaveLength(0);
  });

  it("a mod can't demote someone the owner made a mod meanwhile", async () => {
    const { o, a, d, roomId } = await cast();
    const raced = racing(() => changeRole(ctx(), me(o), roomId, me(a), "mod", {}));
    await expect(changeRole(raced, me(d), roomId, me(a), "guest", {}))
      .rejects.toMatchObject({ status: 403, message: "Mods can only change members and guests" });
    expect(await roleOf(roomId, a)).toBe("mod");
  });

  it("an owner who handed the room off meanwhile changes no room settings", async () => {
    const { o, a, roomId } = await cast();
    const raced = racing(() => changeRole(ctx(), me(o), roomId, me(a), "owner", {}));
    await expect(updateRoomSettings(raced, me(o), roomId, { policy: "off" }, {}))
      .rejects.toMatchObject({ status: 403, message: OWNER_ONLY_SETTINGS });
    const [room] = await db.select().from(rooms).where(eq(rooms.id, roomId));
    expect(agentSettingsOf(room.settings).policy).toBe("members");
    expect(await auditRows(roomId, "room.settings")).toHaveLength(1); // cast()'s own
  });

  it("a mod demoted to guest meanwhile changes no agent's permissions; an owner who handed off gives no `full` scope", async () => {
    const { o, a, d, roomId } = await cast();
    const made = await a.req("POST", "agents", { name: unique("Bot") });
    expect(made.statusCode).toBe(201);
    const agentId = (made.json() as CreatedAgentKey).agent.id;
    expect((await a.req("POST", `rooms/${roomId}/agents`, { agentId })).statusCode).toBe(201);
    const before = events.length;

    const demoted = racing(() => changeRole(ctx(), me(o), roomId, me(d), "guest", {}));
    await expect(updateRoomAgent(demoted, me(d), roomId, agentId, { muted: true }, {}))
      .rejects.toMatchObject({ status: 403, message: MODS_ONLY_PERMS });
    const [state] = await db.select().from(roomAgentState).where(and(eq(roomAgentState.roomId, roomId), eq(roomAgentState.agentId, agentId)));
    expect(state.muted).toBe(false);
    expect(await auditRows(roomId, "room.agent.mute")).toHaveLength(0);

    const handedOff = racing(() => changeRole(ctx(), me(o), roomId, me(a), "owner", {}));
    await expect(updateRoomAgent(handedOff, me(o), roomId, agentId, { scope: "full" }, {}))
      .rejects.toMatchObject({ status: 403, message: OWNER_ONLY_FULL });
    expect(await auditRows(roomId, "room.agent.scope_full")).toHaveLength(0);
    // Only the two competing role changes went out, never anything about the agent.
    expect(events.slice(before).filter((e) => (e.data as { id?: string }).id === agentId)).toHaveLength(0);
  });
});

describe("H5 follow-up (2026-12-04): a hand-off ends with exactly one owner or not at all", () => {
  // Changed 2026-12-05 (owner decision 2026-12-04 item 15, migration `<n>_accounts_owner_guard`): this case used to write
  // a second owner row by hand and see the hand-off's own count (assertOneOwner) refuse with 409. The database now
  // refuses that row itself (the unique partial index room_members_one_owner), so the case can't be set up any more:
  // the hand write is what fails, nothing changes, and the hand-off after it passes. assertOneOwner stays as the
  // hand-off's second check (db/owner-guard.test.ts has the guard's whole proof; OWNER_COUNT_WRONG is its answer).
  it("a second owner row written without the lock is refused by the database; nothing changes; the hand-off then passes", async () => {
    const { o, a, b, roomId } = await cast();
    // A second owner, as a writer that skipped the room lock (or a hand edit) could have left one before the guard.
    await expect(db.update(roomMembers).set({ role: "owner" }).where(and(eq(roomMembers.roomId, roomId), eq(roomMembers.memberId, b.id))))
      .rejects.toThrow(/room_members_one_owner/);
    expect(await owners(roomId)).toEqual([o.id]);
    expect(await roleOf(roomId, a)).toBe("member");
    const before = events.length;
    const res = await o.req("PATCH", `rooms/${roomId}/members/user/${a.id}`, { role: "owner" });
    expect(res.statusCode).toBe(200);
    expect(await owners(roomId)).toEqual([a.id]);
    expect(await auditRows(roomId, "member.role", `user:${a.id}:owner`)).toHaveLength(1);
    expect(events.slice(before).filter((e) => e.roomId === roomId).length).toBeGreaterThan(0);
    expect(OWNER_COUNT_WRONG).toMatch(/reload and try again/); // the hand-off's own answer, should the count ever differ
  });

  it("an ordinary hand-off still passes the count", async () => {
    const { o, a, roomId } = await cast();
    expect((await o.req("PATCH", `rooms/${roomId}/members/user/${a.id}`, { role: "owner" })).statusCode).toBe(200);
    expect(await owners(roomId)).toEqual([a.id]);
  });
});
