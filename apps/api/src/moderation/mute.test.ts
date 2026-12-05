// What: MOD-CONTROLS-SPEC MC-A1 (mute in the API) and the rules every action shares: who may act on whom (owner, mod,
// member, guest, for mute, suspend and ban, for a change and for a lift), every status and sentence of section 8 and the
// order of the checks, what a mute stops and leaves (the person's verbs, the seven hand-checked doors, their agents),
// replacing, a timed mute ending by the clock, the mod limits, the hand-off refusal, myStanding.
// Why: a mute that misses one door, or a mod who can reach past the owner's decisions of 2026-12-04 (PLAN.md TG 37223
// items 1-4: mods mute and suspend up to 7 days, only the owner bans, the person reads "a mod", a mute quiets their
// agents), is the failure Jason asked to rule out.
// How to tell it works: `npm test -w apps/api -- moderation/mute` (in-memory PGlite, app.inject, a fake clock).
// What makes it stale: a new verb or a new door that writes in a room (moderation/walk.test.ts lists every route), a
// change to the owner's decisions, or MOD_SENTENCES.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq, isNull } from "drizzle-orm";
import {
  MOD_SENTENCES as S, type CreatedAgentKey, type MessageView, type NotificationsPage, type Room, type Sanction, type SanctionsPage,
} from "@commons/shared";
import { buildApp } from "../app.js";
import type { Db } from "../db/index.js";
import { roomSanctions } from "../db/schema.js";
import { testDb } from "../testing/db.js";
import { person, roomWith, type Person } from "../testing/people.js";
import { racingCtx } from "../testing/race.js";
import { InProcessBus } from "../live/bus.js";
import { LoginLimiter } from "../accounts/rate-limit.js";
import { PEOPLE_UNLIMITED } from "../testing/limits.js";
import { AgentLimits } from "../core/limits.js";
import { CANT_POST, CANT_REACT, CANT_WORK } from "../core/access.js";
import { KEY_IN_TEXT } from "../core/text.js";
import type { Ctx } from "../core/common.js";
import { postMessage } from "../chat/service.js";
import { askForReview } from "../library/notes.js";

let db: Db;
let close: () => Promise<void>;
let app: ReturnType<typeof buildApp>;
const bus = new InProcessBus();
let t = Date.UTC(2031, 0, 6, 12);
const clock = () => new Date(t);
beforeAll(async () => {
  ({ db, close } = await testDb());
  // PEOPLE_UNLIMITED (merge with blocks, 2026-12-05): one owner makes a room per case on a frozen clock, past decision
  // 9's rooms-an-hour; the mods' own limits (MC section 2) are other buckets and still count here.
  app = buildApp({ db, bus, clock, badKeyLimiter: new LoginLimiter(100_000), limits: PEOPLE_UNLIMITED });
  await app.ready();
}, 60_000);
afterAll(async () => {
  await app?.close();
  await close?.();
});

const HOUR = 3600;
const DAY = 24 * HOUR;
let n = 0;
const unique = (s: string) => `${s} ${++n}`;

interface World { o: Person; m1: Person; m2: Person; a: Person; b: Person; g: Person; roomId: string }
let cast: Omit<World, "roomId"> | undefined;
/** One cast of people (sign-ups are slow), a fresh room per call: owner O, mods M1 and M2, members A and B, guest G. */
async function world(name = "shop"): Promise<World> {
  cast ??= {
    o: await person(app, "Olive Owner"), m1: await person(app, "Mona Mod"), m2: await person(app, "Milo Mod"),
    a: await person(app, "Ada Member"), b: await person(app, "Ben Member"), g: await person(app, "Gus Guest"),
  };
  const { o, m1, m2, a, b, g } = cast;
  const roomId = await roomWith(o, [m1, m2, a, b, g], unique(name));
  for (const [p, role] of [[m1, "mod"], [m2, "mod"], [g, "guest"]] as const) {
    expect((await o.req("PATCH", `rooms/${roomId}/members/user/${p.id}`, { role })).statusCode).toBe(200);
  }
  return { ...cast, roomId };
}

type Body = Record<string, unknown>;
const act = (kind: string, id: string, extra: Body = {}): Body => ({
  target: { type: "user", id }, kind, reason: "Cool off", ...(kind === "ban" ? {} : { duration: HOUR }), ...extra,
});
const issue = (p: Person, roomId: string, body: unknown) => p.req("POST", `rooms/${roomId}/sanctions`, body);
const lift = (p: Person, roomId: string, sid: string, body?: unknown) => p.req("POST", `rooms/${roomId}/sanctions/${sid}/lift`, body ?? {});
const err = (res: { statusCode: number; json: () => unknown }) => [res.statusCode, (res.json() as { error?: string }).error];
const openRows = (roomId: string, userId: string) => db.select().from(roomSanctions)
  .where(and(eq(roomSanctions.roomId, roomId), eq(roomSanctions.targetId, userId), isNull(roomSanctions.endedAt)));
const post = (p: Person, roomId: string, body = "hello") => p.req("POST", `rooms/${roomId}/messages`, { body });

describe("who may act on whom (MC section 2, with the owner's decision: only the owner bans)", () => {
  it("owner, mod, member and guest against each other and themselves, for all three actions", async () => {
    const roles = ["o", "m1", "a", "g"] as const;
    const targets = ["o", "m1", "m2", "a", "g"] as const;
    const want = (actor: string, target: string, kind: string): [number, string | undefined] => {
      if (actor === "a" || actor === "g") return [403, S.modsOnly];
      if (actor === "m1" && kind === "ban") return [403, S.ownerOnlyBan];
      if (actor === target) return [403, S.notYourself];
      if (actor === "m1" && (target === "o" || target === "m2")) return [403, S.membersAndGuestsOnly];
      return [201, undefined];
    };
    for (const kind of ["mute", "suspend", "ban"]) {
      for (const actor of roles) {
        for (const target of targets) {
          const w = await world();
          const res = await issue(w[actor], w.roomId, act(kind, w[target].id));
          const [status, error] = want(actor, target, kind);
          expect(res.statusCode, `${actor} ${kind}s ${target}: ${res.body}`).toBe(status);
          if (error) expect(res.json().error, `${actor} ${kind}s ${target}`).toBe(error);
        }
      }
    }
  }, 240_000);

  it("the owner sending their own id in capitals is refused, and nobody acts on the owner", async () => {
    const w = await world();
    for (const kind of ["mute", "suspend", "ban"]) {
      expect(err(await issue(w.o, w.roomId, act(kind, w.o.id.toUpperCase())))).toEqual([403, S.notYourself]);
    }
    expect(err(await issue(w.m1, w.roomId, act("mute", w.o.id.toUpperCase())))).toEqual([403, S.membersAndGuestsOnly]);
    expect(await openRows(w.roomId, w.o.id)).toHaveLength(0);
  });

  it("a change: the owner replaces any; a mod only what a mod issued, within 7 days", async () => {
    const w = await world();
    expect((await issue(w.o, w.roomId, act("mute", w.a.id))).statusCode).toBe(201);
    expect(err(await issue(w.m1, w.roomId, act("mute", w.a.id)))).toEqual([403, S.ownerOnlyChange]);
    expect((await issue(w.m1, w.roomId, act("mute", w.b.id))).statusCode).toBe(201);
    expect((await issue(w.m2, w.roomId, act("mute", w.b.id, { duration: 2 * HOUR }))).statusCode).toBe(201);
    expect(err(await issue(w.m2, w.roomId, act("mute", w.b.id, { duration: 8 * DAY })))).toEqual([403, S.ownerOnlyMuteLong]);
    expect((await issue(w.o, w.roomId, act("mute", w.b.id, { duration: 30 * DAY }))).statusCode).toBe(201);
    expect(await openRows(w.roomId, w.b.id)).toHaveLength(1);
  });

  it("a lift: the owner lifts anything; a mod only a mod's, never on someone now a mod; nobody their own", async () => {
    const w = await world();
    const byOwner = (await issue(w.o, w.roomId, act("mute", w.a.id))).json() as Sanction;
    const byMod = (await issue(w.m1, w.roomId, act("mute", w.b.id))).json() as Sanction;
    expect(err(await lift(w.m2, w.roomId, byOwner.id))).toEqual([403, S.ownerOnlyLift]);
    expect(err(await lift(w.a, w.roomId, byMod.id))).toEqual([403, S.modsOnly]);
    expect(err(await lift(w.g, w.roomId, byMod.id))).toEqual([403, S.modsOnly]);
    // B is made a mod: a mod no longer lifts on them (the owner still does).
    expect((await w.o.req("PATCH", `rooms/${w.roomId}/members/user/${w.b.id}`, { role: "mod" })).statusCode).toBe(200);
    expect(err(await lift(w.m2, w.roomId, byMod.id))).toEqual([403, S.membersAndGuestsOnly]);
    const lifted = await lift(w.o, w.roomId, byMod.id, { reason: "  sorted  " });
    expect(lifted.statusCode, lifted.body).toBe(200);
    expect(lifted.json()).toMatchObject({ id: byMod.id, endedHow: "lifted", endReason: "sorted", endedBy: { id: w.o.id } });
    expect((await lift(w.o, w.roomId, byOwner.id)).statusCode).toBe(200);
    // The person a sanction is on can't lift it: here the mod M1, muted by the owner, is refused as muted first.
    const onMod = (await issue(w.o, w.roomId, act("mute", w.m1.id))).json() as Sanction;
    expect(err(await lift(w.m1, w.roomId, onMod.id))).toEqual([403, S.mutedUntil(new Date(t + HOUR * 1000).toISOString())]);
  });
});

describe("every refusal of section 8, in the order of checks", () => {
  it("signed out 401, an agent key 403, a stranger 404, a DM 403 to its member and 404 to a stranger", async () => {
    const w = await world();
    const stranger = await person(app, unique("Stranger"));
    const anon = await app.inject({ method: "POST", url: `/api/v1/rooms/${w.roomId}/sanctions`, headers: { "x-commons": "1" }, payload: act("mute", w.a.id) });
    expect(anon.statusCode).toBe(401);
    const bot = (await w.o.req("POST", "agents", { name: unique("Mod Bot") })).json() as CreatedAgentKey;
    for (const [method, url] of [
      ["POST", `rooms/${w.roomId}/sanctions`], ["GET", `rooms/${w.roomId}/sanctions`], ["POST", `rooms/${w.roomId}/sanctions/${w.roomId}/lift`],
      ["GET", "me/sanctions"], ["POST", `rooms/${w.roomId}/return`],
    ] as const) {
      const res = await app.inject({ method, url: `/api/v1/${url}`, headers: { authorization: `Bearer ${bot.key}` }, ...(method === "POST" ? { payload: {} } : {}) });
      expect(res.statusCode, `${method} ${url} as an agent`).toBe(403);
    }
    // A stranger: 404 before anything about the body (a bad body included).
    expect(err(await issue(stranger, w.roomId, { nonsense: true }))).toEqual([404, "Room not found"]);
    expect(err(await stranger.req("GET", `rooms/${w.roomId}/sanctions`))).toEqual([404, "Room not found"]);
    // A DM: 403 to its member on all three routes, 404 to a stranger.
    const dm = (await w.a.req("POST", "dms", { userId: w.b.id })).json() as Room;
    expect(err(await issue(w.a, dm.id, act("mute", w.b.id)))).toEqual([403, S.dmNoMod]);
    expect(err(await w.a.req("GET", `rooms/${dm.id}/sanctions`))).toEqual([403, S.dmNoMod]);
    expect(err(await lift(w.a, dm.id, dm.id))).toEqual([403, S.dmNoMod]);
    expect(err(await issue(stranger, dm.id, act("mute", w.b.id)))).toEqual([404, "Room not found"]);
  });

  it("role 403, then muted 403, then the body 400, then the target, then the limits, then the 409s", async () => {
    const w = await world();
    // A member with a bad body: the role's 403, not the body's 400.
    expect(err(await issue(w.a, w.roomId, { nonsense: true }))).toEqual([403, S.modsOnly]);
    // A muted mod with a bad body: the mute's 403.
    const m = await issue(w.o, w.roomId, act("mute", w.m2.id, { duration: undefined }));
    expect(m.statusCode, m.body).toBe(201);
    expect(err(await issue(w.m2, w.roomId, { nonsense: true }))).toEqual([403, S.muted]);
    // A mod with a bad body naming the owner: the body's 400 before the target's 403.
    expect(err(await issue(w.m1, w.roomId, act("mute", w.o.id, { reason: "x" })))).toEqual([400, S.reasonRule]);
  });

  it("the body: the reason, unknown keys, dryRun and revokeInvites, the kind, the target, the length", async () => {
    const w = await world();
    const cases: [Body, string][] = [
      [act("mute", w.a.id, { reason: undefined }), S.reasonRule],
      [act("mute", w.a.id, { reason: "  ab  " }), S.reasonRule],
      [act("mute", w.a.id, { reason: "x".repeat(501) }), S.reasonRule],
      [act("mute", w.a.id, { reason: "​​​​" }), S.reasonRule],
      [act("mute", w.a.id, { reason: 42 }), S.reasonRule],
      [act("mute", w.a.id, { reason: "bad \u0000 byte" }), "Text can't contain the NUL character (U+0000)"],
      [act("mute", w.a.id, { reason: `look cmn_${"a".repeat(12)}_${"b".repeat(43)}` }), KEY_IN_TEXT],
      [act("mute", w.a.id, { extra: 1 }), "Unknown field: extra"],
      [act("ban", w.a.id, { dryRun: true }), "Unknown field: dryRun"],
      [act("ban", w.a.id, { revokeInvites: "all" }), "Unknown field: revokeInvites"],
      [{ ...act("mute", w.a.id), target: { type: "user", id: w.a.id, name: "Ada" } }, "Unknown field: target.name"],
      [act("kick", w.a.id), S.kindRule],
      [{ ...act("mute", w.a.id), target: { type: "agent", id: w.a.id } }, S.agentTarget],
      [{ ...act("mute", w.a.id), target: { type: "room", id: w.a.id } }, S.targetRule],
      [{ ...act("mute", w.a.id), target: w.a.id }, S.targetRule],
      [act("mute", w.a.id, { duration: 0 }), S.durationRule],
      [act("mute", w.a.id, { duration: 59 }), S.durationRule],
      [act("mute", w.a.id, { duration: 31 * DAY }), S.durationRule],
      [act("mute", w.a.id, { duration: 90.5 }), S.durationRule],
      [act("mute", w.a.id, { duration: "3600" }), S.durationRule],
      [act("suspend", w.a.id, { duration: undefined }), S.durationRule],
      [act("ban", w.a.id, { duration: HOUR }), S.banNoEnd],
    ];
    for (const [body, error] of cases) expect(err(await issue(w.o, w.roomId, body)), JSON.stringify(body)).toEqual([400, error]);
    expect(await openRows(w.roomId, w.a.id)).toHaveLength(0); // dryRun included: nothing written
    expect(err(await issue(w.o, w.roomId, []))).toEqual([400, S.kindRule]);
  });

  it("a mod's lengths and bans (403), the target (404, 403), the 409s", async () => {
    const w = await world();
    expect(err(await issue(w.m1, w.roomId, act("suspend", w.a.id, { duration: 8 * DAY })))).toEqual([403, S.ownerOnlySuspendLong]);
    expect(err(await issue(w.m1, w.roomId, act("mute", w.a.id, { duration: 8 * DAY })))).toEqual([403, S.ownerOnlyMuteLong]);
    expect(err(await issue(w.m1, w.roomId, act("mute", w.a.id, { duration: undefined })))).toEqual([403, S.ownerOnlyMuteLong]);
    expect(err(await issue(w.m1, w.roomId, act("ban", w.a.id)))).toEqual([403, S.ownerOnlyBan]);
    expect((await issue(w.o, w.roomId, act("suspend", w.a.id, { duration: 8 * DAY }))).statusCode).toBe(201);
    expect((await issue(w.o, w.roomId, act("mute", w.b.id, { duration: 8 * DAY }))).statusCode).toBe(201);
    const stranger = await person(app, unique("Never Here"));
    expect(err(await issue(w.o, w.roomId, act("mute", stranger.id)))).toEqual([404, S.noSuchMember]);
    expect(err(await issue(w.o, w.roomId, act("suspend", stranger.id)))).toEqual([404, S.noSuchMember]);
    expect(err(await issue(w.o, w.roomId, act("ban", stranger.id)))).toEqual([404, S.noSuchMember]);
    expect(err(await issue(w.o, w.roomId, act("mute", "not-an-id")))).toEqual([404, S.noSuchMember]);
    expect((await issue(w.o, w.roomId, act("ban", w.g.id))).statusCode).toBe(201);
    expect(err(await issue(w.o, w.roomId, act("ban", w.g.id)))).toEqual([409, S.alreadyBanned]);
  });

  it("lift: another room's id and an unknown id 404, twice 409, a NUL note 400 (not 500), the list's before 400", async () => {
    const w = await world();
    const other = await world("other");
    const theirs = (await issue(other.o, other.roomId, act("mute", other.a.id))).json() as Sanction;
    const mine = (await issue(w.o, w.roomId, act("mute", w.a.id))).json() as Sanction;
    expect(err(await lift(w.o, w.roomId, theirs.id))).toEqual([404, S.noSuchSanction]);
    expect(err(await lift(w.o, w.roomId, "11111111-1111-4111-8111-111111111111"))).toEqual([404, S.noSuchSanction]);
    expect(err(await lift(w.o, w.roomId, "nope"))).toEqual([404, S.noSuchSanction]);
    expect(err(await lift(w.o, w.roomId, mine.id, { reason: "a \u0000 b" }))).toEqual([400, "Text can't contain the NUL character (U+0000)"]);
    expect(err(await lift(w.o, w.roomId, mine.id, { reason: "x".repeat(501) }))).toEqual([400, S.liftNoteRule]);
    expect(err(await lift(w.o, w.roomId, mine.id, { reason: "ok", dryRun: true }))).toEqual([400, "Unknown field: dryRun"]);
    expect((await lift(w.o, w.roomId, mine.id, { reason: "   " })).json()).not.toHaveProperty("endReason"); // blank: none
    expect(err(await lift(w.o, w.roomId, mine.id))).toEqual([409, S.alreadyEnded]);
    expect(err(await w.o.req("GET", `rooms/${w.roomId}/sanctions?state=all&before=${theirs.id}`))).toEqual([400, S.beforeNotHere]);
    expect(err(await w.o.req("GET", `rooms/${w.roomId}/sanctions?state=nope`))).toEqual([400, S.stateRule]);
    expect(err(await w.a.req("GET", `rooms/${w.roomId}/sanctions`))).toEqual([403, S.modsOnly]);
    const page = (await w.o.req("GET", `rooms/${w.roomId}/sanctions?state=all&before=${mine.id}`)).json() as SanctionsPage;
    expect(page.sanctions).toEqual([]);
  });
});

describe("what a mute stops and what it leaves", () => {
  it("a muted member: no post, edit, react (add or take back), board, invite or agent; reads, marks read, deletes their own, leaves", async () => {
    const w = await world();
    const mine = (await post(w.a, w.roomId, "before")).json() as MessageView;
    const theirs = (await post(w.b, w.roomId, "theirs")).json() as MessageView;
    expect((await w.a.req("PUT", `messages/${theirs.id}/reactions/%F0%9F%91%8D`)).statusCode).toBe(200);
    const bot = (await w.a.req("POST", "agents", { name: unique("A Bot") })).json() as CreatedAgentKey;
    expect((await w.o.req("PATCH", `rooms/${w.roomId}/settings`, { agents: { policy: "members" } })).statusCode).toBe(200);
    const m = await issue(w.o, w.roomId, act("mute", w.a.id));
    expect(m.statusCode, m.body).toBe(201);
    const words = S.mutedUntil(new Date(t + HOUR * 1000).toISOString());
    expect(err(await post(w.a, w.roomId))).toEqual([403, words]);
    expect(err(await w.a.req("PATCH", `messages/${mine.id}`, { body: "edited" }))).toEqual([403, words]);
    expect(err(await w.a.req("PUT", `messages/${theirs.id}/reactions/%E2%9D%A4%EF%B8%8F`))).toEqual([403, words]);
    expect(err(await w.a.req("DELETE", `messages/${theirs.id}/reactions/%F0%9F%91%8D`))).toEqual([403, words]);
    expect(err(await w.a.req("POST", `rooms/${w.roomId}/boards`, { name: "plans" }))).toEqual([403, words]);
    expect(err(await w.a.req("POST", `rooms/${w.roomId}/invites`, {}))).toEqual([403, words]);
    expect(err(await w.a.req("POST", `rooms/${w.roomId}/agents`, { agentId: bot.agent.id }))).toEqual([403, words]);
    // Still allowed: read, mark read, delete their own message, leave.
    expect((await w.a.req("GET", `rooms/${w.roomId}/messages`)).statusCode).toBe(200);
    expect((await w.a.req("POST", `rooms/${w.roomId}/read`, { messageId: theirs.id })).statusCode).toBe(204);
    expect((await w.a.req("DELETE", `messages/${mine.id}`)).statusCode).toBe(204);
    // The room is told nothing; the person's own room read says why, without a name.
    const room = (await w.a.req("GET", `rooms/${w.roomId}`)).json() as Room;
    expect(room.myStanding).toEqual({ sanctionId: m.json().id, kind: "mute", reason: "Cool off", byRole: "owner", until: new Date(t + HOUR * 1000).toISOString(), appealed: false });
    expect(((await w.b.req("GET", `rooms/${w.roomId}`)).json() as Room).myStanding).toBeUndefined();
    // Mute, leave, rejoin: still muted.
    expect((await w.a.req("DELETE", `rooms/${w.roomId}/members/me`)).statusCode).toBe(204);
    const code = (await w.o.req("POST", `rooms/${w.roomId}/invites`, {})).json().code as string;
    expect((await w.a.req("POST", `invites/${code}/accept`)).statusCode).toBe(200);
    expect(err(await post(w.a, w.roomId))).toEqual([403, words]);
  });

  it("a muted mod: no sanction, lift, role change, deleting another's message or changing an agent; still reads the list", async () => {
    const w = await world();
    expect((await w.o.req("PATCH", `rooms/${w.roomId}/settings`, { agents: { policy: "members" } })).statusCode).toBe(200);
    const bBot = (await w.b.req("POST", "agents", { name: unique("B Bot") })).json() as CreatedAgentKey;
    expect((await w.b.req("POST", `rooms/${w.roomId}/agents`, { agentId: bBot.agent.id })).statusCode).toBe(201);
    const byM1 = (await issue(w.m1, w.roomId, act("mute", w.a.id))).json() as Sanction;
    const theirs = (await post(w.b, w.roomId, "b's words")).json() as MessageView;
    expect((await issue(w.o, w.roomId, act("mute", w.m1.id))).statusCode).toBe(201);
    const words = S.mutedUntil(new Date(t + HOUR * 1000).toISOString());
    expect(err(await issue(w.m1, w.roomId, act("mute", w.b.id)))).toEqual([403, words]);
    expect(err(await lift(w.m1, w.roomId, byM1.id))).toEqual([403, words]);
    expect(err(await w.m1.req("PATCH", `rooms/${w.roomId}/members/user/${w.b.id}`, { role: "guest" }))).toEqual([403, words]);
    expect(err(await w.m1.req("DELETE", `messages/${theirs.id}`))).toEqual([403, words]);
    expect(err(await w.m1.req("PATCH", `rooms/${w.roomId}/agents/${bBot.agent.id}`, { post: false }))).toEqual([403, words]);
    expect(err(await w.m1.req("DELETE", `rooms/${w.roomId}/agents/${bBot.agent.id}`))).toEqual([403, words]);
    expect((await w.m1.req("GET", `rooms/${w.roomId}/sanctions`)).statusCode).toBe(200);
    expect((await w.m1.req("GET", `rooms/${w.roomId}/agents`)).statusCode).toBe(200);
    expect((await w.m1.req("GET", `rooms/${w.roomId}/audit`)).statusCode).toBe(200);
  });

  it("the owner can't hand the room to a muted person (409), and can once it is lifted", async () => {
    const w = await world();
    const s = (await issue(w.o, w.roomId, act("mute", w.m1.id))).json() as Sanction;
    expect(err(await w.o.req("PATCH", `rooms/${w.roomId}/members/user/${w.m1.id}`, { role: "owner" }))).toEqual([409, S.liftMuteFirst]);
    expect((await lift(w.o, w.roomId, s.id)).statusCode).toBe(200);
    expect((await post(w.m1, w.roomId, "back")).statusCode).toBe(201); // at once
    expect((await w.o.req("PATCH", `rooms/${w.roomId}/members/user/${w.m1.id}`, { role: "owner" })).statusCode).toBe(200);
  });

  it("a post that passed its first check and meets a mute inside the write is refused", async () => {
    const w = await world();
    const racing = { ...racingCtx(db, bus, async () => {
      expect((await issue(w.o, w.roomId, act("mute", w.a.id))).statusCode).toBe(201);
    }), names: { ready: true }, limits: new AgentLimits(), now: clock } as unknown as Ctx;
    await expect(postMessage(racing, { type: "user", id: w.a.id }, w.roomId, { body: "sneaking in" }, {}))
      .rejects.toMatchObject({ status: 403, message: S.mutedUntil(new Date(t + HOUR * 1000).toISOString()) });
    const page = (await w.o.req("GET", `rooms/${w.roomId}/messages`)).json() as { messages: MessageView[] };
    expect(page.messages.map((x) => x.body)).not.toContain("sneaking in");
  });
});

// The coordinator's decisions at the merge (2026-12-05): a review request from a muted author to a member of the room
// they're muted in is speech into that room (refused in the mute's words, before and under the rooms' lock); managing
// their own work (withdraw, restore, the draft, hiding and unhiding notes on it) is not, and stays allowed.
describe("the Library while muted (decided at the merge, 2026-12-05)", () => {
  /** A public work by `p` with one live version. */
  async function publicWork(p: Person) {
    const w = await p.req("POST", "works", { title: unique("a paper"), body: "<p>one</p><p>two</p>" });
    expect(w.statusCode, w.body).toBe(201);
    const wid = w.json().id as string;
    const pub = await p.req("POST", `works/${wid}/publish`, { stage: "public" });
    expect(pub.statusCode, pub.body).toBe(201);
    return wid;
  }
  const ask = (p: Person, wid: string, who: Person) => p.req("POST", `works/${wid}/review-requests`, { member: { type: "user", id: who.id } });
  /**
   * The cast's owner and a FRESH author (a) and member (b) in a new room: the cast's own Ada and Ben share every earlier
   * test's room, where Ada may still be muted, and a request to Ben would rightly be refused for one of those.
   */
  async function world(name: string): Promise<{ o: Person; a: Person; b: Person; roomId: string }> {
    const o = await person(app, unique("Lib Owner"));
    const a = await person(app, unique("Lib Author"));
    const b = await person(app, unique("Lib Member"));
    return { o, a, b, roomId: await roomWith(o, [a, b], unique(name)) };
  }

  it("a review request to a member of the room I'm muted in is 403 in the mute's words; to someone I share only another room with, it goes; lifted, it goes", async () => {
    const w = await world("lib");
    const c = await person(app, unique("Cleo Elsewhere"));
    await roomWith(w.a, [c], unique("elsewhere")); // A and C share only this room, where nobody is muted
    const wid = await publicWork(w.a);
    const mute = (await issue(w.o, w.roomId, act("mute", w.a.id))).json() as Sanction;
    expect(err(await ask(w.a, wid, w.b))).toEqual([403, S.mutedUntil(new Date(t + HOUR * 1000).toISOString())]);
    expect((await ask(w.a, wid, c)).statusCode).toBe(201);
    // An id that names nobody is still the one 404 (asked before the mute).
    expect(err(await w.a.req("POST", `works/${wid}/review-requests`, { member: { type: "user", id: "00000000-0000-4000-8000-000000000000" } })))
      .toEqual([404, "Member not found"]);
    expect((await lift(w.o, w.roomId, mute.id)).statusCode).toBe(200);
    expect((await ask(w.a, wid, w.b)).statusCode).toBe(201);
  });

  it("a request that passed its first check and meets a mute inside the write is refused, and no request is written", async () => {
    const w = await world("lib-race");
    const wid = await publicWork(w.a);
    const racing = { ...racingCtx(db, bus, async () => {
      expect((await issue(w.o, w.roomId, act("mute", w.a.id))).statusCode).toBe(201);
    }), names: { ready: true }, limits: new AgentLimits(), now: clock } as unknown as Ctx;
    await expect(askForReview(racing, { type: "user", id: w.a.id }, wid, { member: { type: "user", id: w.b.id } }, {}))
      .rejects.toMatchObject({ status: 403, message: S.mutedUntil(new Date(t + HOUR * 1000).toISOString()) });
    const page = (await w.a.req("GET", `works/${wid}/review-requests`)).json() as { requests: unknown[] };
    expect(page.requests).toEqual([]);
  });

  it("managing my own work stays allowed while muted: the draft, withdraw, restore, hiding and unhiding a note on it", async () => {
    const w = await world("lib-own");
    const wid = await publicWork(w.a);
    const note = await w.b.req("POST", `works/${wid}/versions/1/notes`, { block: "p-1", body: "a note on A's work" });
    expect(note.statusCode, note.body).toBe(201);
    expect((await issue(w.o, w.roomId, act("mute", w.a.id))).statusCode).toBe(201);
    const work = (await w.a.req("GET", `works/${wid}`)).json() as { draft?: { rev: number } };
    const draft = await w.a.req("PUT", `works/${wid}/draft`, { title: "still mine", expectRev: work.draft?.rev ?? 1 });
    expect(draft.statusCode, draft.body).toBe(200);
    expect((await w.a.req("POST", `work-notes/${note.json().id}/hide`)).statusCode).toBeLessThan(300);
    expect((await w.a.req("POST", `work-notes/${note.json().id}/unhide`)).statusCode).toBeLessThan(300);
    expect((await w.a.req("POST", `works/${wid}/withdraw`, {})).statusCode).toBeLessThan(300);
    expect((await w.a.req("POST", `works/${wid}/restore`, {})).statusCode).toBeLessThan(300);
  });
});

describe("replacing, and a timed mute ending by the clock", () => {
  it("a new mute replaces the old in one step: one open row, the old superseded, one bell row for it", async () => {
    const w = await world();
    const first = (await issue(w.o, w.roomId, act("mute", w.a.id))).json() as Sanction;
    const second = (await issue(w.o, w.roomId, act("mute", w.a.id, { duration: 2 * HOUR, reason: "Spam" }))).json() as Sanction;
    expect(await openRows(w.roomId, w.a.id)).toHaveLength(1);
    const all = (await w.o.req("GET", `rooms/${w.roomId}/sanctions?state=all`)).json() as SanctionsPage;
    expect(all.sanctions.map((s) => [s.id, s.endedHow ?? null])).toEqual([[second.id, null], [first.id, "superseded"]]);
    const bell = (await w.a.req("GET", "notifications")).json() as NotificationsPage;
    const rows = bell.notifications.filter((x) => x.kind === "moderation" && [first.id, second.id].includes(x.sanctionId!));
    expect(rows.map((x) => [x.sanctionId, x.sanctionWhat])).toEqual([[second.id, "changed"], [first.id, "issued"]]);
  });

  it("two mutes at once make one open row", async () => {
    const w = await world();
    const both = await Promise.all([issue(w.o, w.roomId, act("mute", w.a.id)), issue(w.m1, w.roomId, act("mute", w.a.id))]);
    expect(both.some((r) => r.statusCode === 201)).toBe(true);
    expect(await openRows(w.roomId, w.a.id)).toHaveLength(1);
  });

  it("a timed mute ends by the fake clock with no request between; a new one is accepted while the old reads expired", async () => {
    const w = await world();
    const first = (await issue(w.o, w.roomId, act("mute", w.a.id, { duration: 60 }))).json() as Sanction;
    expect((await post(w.a, w.roomId)).statusCode).toBe(403);
    t += 60_000;
    expect((await post(w.a, w.roomId, "free")).statusCode).toBe(201);
    expect(((await w.a.req("GET", `rooms/${w.roomId}`)).json() as Room).myStanding).toBeUndefined();
    const listed = (await w.o.req("GET", `rooms/${w.roomId}/sanctions?state=all`)).json() as SanctionsPage;
    expect(listed.sanctions[0]).toMatchObject({ id: first.id, endedHow: "expired", endedAt: first.expiresAt });
    expect(((await w.o.req("GET", `rooms/${w.roomId}/sanctions`)).json() as SanctionsPage).sanctions).toEqual([]);
    const again = await issue(w.o, w.roomId, act("mute", w.a.id));
    expect(again.statusCode, again.body).toBe(201);
    const [old] = await db.select().from(roomSanctions).where(eq(roomSanctions.id, first.id));
    expect(old).toMatchObject({ endedHow: "expired" }); // tidied by the new write: ended at its end, by nobody
    expect(old.endedAt?.toISOString()).toBe(first.expiresAt);
    expect(old.endedBy).toBeNull();
  });
});

describe("the mod limits (MC section 2)", () => {
  it("a mod's 11th action in an hour is 429 with retryAfter; the owner's passes; an hour later the mod's passes", async () => {
    const w = await world();
    const extra = await Promise.all([1, 2, 3].map((i) => person(app, unique(`Extra ${i}`))));
    const code = (await w.o.req("POST", `rooms/${w.roomId}/invites`, {})).json().code as string;
    for (const p of extra) expect((await p.req("POST", `invites/${code}/accept`)).statusCode).toBe(200);
    // Ten actions: mutes and changes and lifts all count.
    const s1 = (await issue(w.m1, w.roomId, act("mute", w.a.id))).json() as Sanction; // 1
    expect((await issue(w.m1, w.roomId, act("mute", w.a.id, { duration: 2 * HOUR }))).statusCode).toBe(201); // 2 (a change)
    expect((await lift(w.m1, w.roomId, ((await openRows(w.roomId, w.a.id))[0]).id)).statusCode).toBe(200); // 3 (a lift)
    for (const p of [w.b, w.g, ...extra, w.a]) expect((await issue(w.m1, w.roomId, act("mute", p.id))).statusCode).toBe(201); // 4-9
    expect((await issue(w.m1, w.roomId, act("suspend", w.b.id))).statusCode).toBe(201); // 10
    const over = await issue(w.m1, w.roomId, act("mute", extra[0].id, { duration: 2 * HOUR }));
    expect(err(over)).toEqual([429, S.tooMany]);
    expect(over.json().retryAfter).toBe(3600);
    expect(over.headers["retry-after"]).toBe("3600");
    // Over the limit, the 429 comes before a 409 (s1 was replaced, so it has ended): MC section 8's order.
    expect(err(await lift(w.m1, w.roomId, s1.id))).toEqual([429, S.tooMany]);
    expect((await issue(w.o, w.roomId, act("mute", extra[1].id, { duration: 3 * HOUR }))).statusCode).toBe(201); // the owner
    t += 3600_000;
    expect((await issue(w.m1, w.roomId, act("mute", extra[2].id, { duration: 2 * HOUR }))).statusCode).toBe(201);
  });
});

describe("their agents (MC section 6)", () => {
  it("an agent whose owner is muted gets the words of a switched-off permission, never the mute; its room reads don't change", async () => {
    const w = await world();
    expect((await w.o.req("PATCH", `rooms/${w.roomId}/settings`, { agents: { policy: "members" } })).statusCode).toBe(200);
    const bot = (await w.a.req("POST", "agents", { name: unique("Ada Bot") })).json() as CreatedAgentKey;
    expect((await w.a.req("POST", `rooms/${w.roomId}/agents`, { agentId: bot.agent.id })).statusCode).toBe(201);
    const as = (method: "GET" | "POST" | "PUT" | "PATCH", url: string, payload?: object) =>
      app.inject({ method, url: `/api/v1/${url}`, headers: { authorization: `Bearer ${bot.key}` }, ...(payload ? { payload } : {}) });
    const theirs = (await post(w.b, w.roomId, "to react to")).json() as MessageView;
    const board = await w.o.req("POST", `rooms/${w.roomId}/boards`, { name: "work" });
    const boardId = board.json().board.id as string;
    const before = { list: (await as("GET", "rooms")).body, room: (await as("GET", `rooms/${w.roomId}`)).body };
    expect((await issue(w.o, w.roomId, act("mute", w.a.id))).statusCode).toBe(201);
    expect(err(await as("POST", `rooms/${w.roomId}/messages`, { body: "for my owner" }))).toEqual([403, CANT_POST]);
    expect(err(await as("PUT", `messages/${theirs.id}/reactions/%F0%9F%91%8D`))).toEqual([403, CANT_REACT]);
    expect(err(await as("POST", `boards/${boardId}/cards`, { title: "a card" }))).toEqual([403, CANT_WORK]);
    // It still reads, and nothing it reads changed.
    expect((await as("GET", `rooms/${w.roomId}/messages`)).statusCode).toBe(200);
    expect((await as("GET", "rooms")).body).toBe(before.list);
    expect((await as("GET", `rooms/${w.roomId}`)).body).toBe(before.room);
    for (const r of [await as("GET", "rooms"), await as("GET", `rooms/${w.roomId}`), await as("GET", "notifications")]) {
      expect(r.body).not.toContain("Cool off");
    }
  });
});
