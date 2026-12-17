// What: PHASE2-SPEC A1a tests (agents, keys, names), plus one test for every status code the slice states.
// Named on the spec's "Tests:" line: key returned once, never by GET; DB holds only the hash; the cap holds after
// deletes and under concurrent creates; a zero-width variant of a taken name 409; signup racing an agent create for
// one name, one wins; a deleted name stays taken. Also: migration 0003 on a database that already ran 0000-0002,
// ensureNameKeys, the tombstone (out of every room, author gone: true), member.updated for agent and owner renames.
// Repair 2: every Cf, Cc, Zl, Zp code point, the blank letters, U+FFFC and the variation selectors inside "Ja?son" are
// 400 or 409 (never 201) for agents and people; a delete racing an add sends member.left for the new room too.
// Repair 3: the walk adds every Zs (but U+0020), White_Space and assigned default-ignorable code point plus U+1D159 and
// U+16FE4, and every Zs is the 400 of rule E at signup, PATCH /me and agent create; Greek final sigma variants 409.
// Why: the key and the name are an agent's identity; these pin that a key can't leak from the API or the database and
// a name can't be borrowed.
// How to tell it works: all pass under `npm test` (in-memory PGlite, no ports).
// What makes it stale: A1b (key use through the auth hook adds 401/403 paths these don't cover), A2 (agents join rooms
// through POST /rooms/:id/agents; here membership rows are inserted directly), A5b (suspension through the admin route;
// here the status is set directly).
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import {
  AGENT_KEY_PATTERN, NAME_BLANK_CHARS, NAME_SPACE_CHARS, SAMPLE_SPRITES, SESSION_COOKIE, type AgentView, type CreatedAgentKey, type ServerEvent,
} from "@commons/shared";
import { buildApp } from "../app.js";
import { agents, auditLog, messages, nameKeys, roomMembers, users } from "../db/schema.js";
import { schema, type Db } from "../db/index.js";
import { testDb } from "../testing/db.js";
import { person, roomWith, type Person } from "../testing/people.js";
import { InProcessBus } from "../live/bus.js";
import { ensureNameKeys, NAME_TAKEN, NAMES_READY } from "../core/names.js";
import { findAgentByKey, hashKey } from "./keys.js";
import { ipAllowed, normalizeCidrs } from "./cidr.js";
import { createAgent, deleteAgent, HAS_SUSPENDED, PEOPLE_ONLY, SUSPENDED_NO_DELETE } from "./service.js";
import { addAgentToRoom } from "../rooms/agents.js";
import { racingCtx } from "../testing/race.js";
import { updateProfile } from "../accounts/service.js";

let db: Db;
let close: () => Promise<void>;
let app: ReturnType<typeof buildApp>;
const bus = new InProcessBus();
const events: ServerEvent[] = [];
beforeAll(async () => {
  ({ db, close } = await testDb());
  app = buildApp({ db, bus });
  bus.subscribe((ev) => events.push(ev));
  await app.ready();
}, 60_000);
afterAll(async () => {
  await app?.close();
  await close?.();
});

let uniq = 0;
const unique = (base: string) => `${base} ${++uniq}`;
const sprite = () => ({ kind: "sprite" as const, rows: [...SAMPLE_SPRITES.hal] });

async function create(p: Person, body: Record<string, unknown> = {}) {
  return p.req("POST", "agents", { name: unique("Bot"), ...body });
}
async function created(p: Person, body: Record<string, unknown> = {}): Promise<CreatedAgentKey> {
  const res = await create(p, body);
  expect(res.statusCode, res.body).toBe(201);
  return res.json();
}
/** Until A2 builds POST /rooms/:id/agents: an agent joins a room by a direct row. */
async function seat(roomId: string, agentId: string) {
  await db.insert(roomMembers).values({ roomId, memberType: "agent", memberId: agentId, role: "member" });
}
const setStatus = (id: string, status: string) => db.update(agents).set({ status }).where(eq(agents.id, id));

// ---------------------------------------------------------------- keys

describe("A1a keys", () => {
  it("the key is returned once on create and once on rotate, never by GET, PATCH or revoke", async () => {
    const p = await person(app);
    const res = await create(p, { name: unique("Keyed"), modelLabel: "Claude", description: "helps" });
    expect(res.statusCode).toBe(201);
    expect(res.headers["cache-control"]).toBe("no-store");
    const { agent, key } = res.json() as CreatedAgentKey;
    expect(key).toMatch(AGENT_KEY_PATTERN);
    expect(agent).toMatchObject({ modelLabel: "Claude", description: "helps", status: "active", hasKey: true, allowedCidrs: [] });
    expect(agent.keyCreatedAt).toBeTruthy();

    const secret = key.slice(17);
    const list = await p.req("GET", "agents");
    expect(list.statusCode).toBe(200);
    expect((list.json() as AgentView[]).map((a) => a.id)).toEqual([agent.id]);
    const patched = await p.req("PATCH", `agents/${agent.id}`, { description: "still helps" });
    expect(patched.statusCode).toBe(200);
    for (const r of [list, patched]) {
      expect(r.body).not.toContain(key);
      expect(r.body).not.toContain(secret);
      expect(r.body).not.toContain(key.slice(0, 16)); // not even the prefix
      expect(r.body).not.toMatch(/key_?hash|keyPrefix/i);
    }

    const rotated = await p.req("POST", `agents/${agent.id}/key`);
    expect(rotated.statusCode).toBe(200);
    expect(rotated.headers["cache-control"]).toBe("no-store");
    const second = (rotated.json() as CreatedAgentKey).key;
    expect(second).toMatch(AGENT_KEY_PATTERN);
    expect(second).not.toBe(key);
    const revoked = await p.req("DELETE", `agents/${agent.id}/key`);
    expect(revoked.statusCode).toBe(200);
    expect(revoked.json()).toMatchObject({ id: agent.id, hasKey: false });
    expect(revoked.body).not.toContain(second);
    expect((revoked.json() as AgentView).keyCreatedAt).toBeUndefined();
  });

  it("the database holds only the SHA-256 (agents row, audit rows); the key finds its agent, a rotated one doesn't", async () => {
    const p = await person(app);
    const { agent, key } = await created(p);
    const [row] = await db.select().from(agents).where(eq(agents.id, agent.id));
    expect(row.keyHash).toBe(hashKey(key));
    expect(row.keyPrefix).toBe(key.slice(0, 16));
    expect(JSON.stringify(row)).not.toContain(key.slice(17));
    expect((await findAgentByKey(db, key))?.id).toBe(agent.id);

    // A wrong secret on a real prefix, a malformed key and an unknown prefix all find nothing.
    const wrong = `${key.slice(0, 17)}${key.slice(17).split("").reverse().join("")}`;
    expect(wrong).not.toBe(key);
    expect(await findAgentByKey(db, wrong)).toBeNull();
    expect(await findAgentByKey(db, key + "x")).toBeNull();
    expect(await findAgentByKey(db, `cmn_000000000000_${"A".repeat(43)}`)).toBeNull();

    const rotated = (await p.req("POST", `agents/${agent.id}/key`)).json() as CreatedAgentKey;
    expect(await findAgentByKey(db, key)).toBeNull(); // one key per agent: rotating killed the old one
    expect((await findAgentByKey(db, rotated.key))?.id).toBe(agent.id);
    expect((await p.req("DELETE", `agents/${agent.id}/key`)).statusCode).toBe(200);
    expect(await findAgentByKey(db, rotated.key)).toBeNull();
    const [after] = await db.select().from(agents).where(eq(agents.id, agent.id));
    expect(after.keyHash).toBeNull();
    expect(after.keyPrefix).toBeNull();

    const trail = await db.select().from(auditLog).where(eq(auditLog.target, `agent:${agent.id}`));
    expect(trail.map((a) => a.action)).toEqual(["agent.create", "agent.key.rotate", "agent.key.revoke"]);
    for (const k of [key, rotated.key]) expect(JSON.stringify(trail)).not.toContain(k.slice(17));
    // Revoking again changes nothing and writes no second row.
    expect((await p.req("DELETE", `agents/${agent.id}/key`)).statusCode).toBe(200);
    expect(await db.select().from(auditLog).where(eq(auditLog.target, `agent:${agent.id}`))).toHaveLength(3);
  });
});

// ---------------------------------------------------------------- caps

describe("A1a caps", () => {
  it("10 live agents (409), and 10 created a day counting deleted ones (409), after deletes too", async () => {
    const p = await person(app);
    const made: string[] = [];
    for (let i = 0; i < 10; i++) made.push((await created(p)).agent.id);
    const over = await create(p);
    expect(over.statusCode).toBe(409);
    expect(over.json().error).toMatch(/10 agents/);

    expect((await p.req("DELETE", `agents/${made[0]}`)).statusCode).toBe(204);
    expect(await p.req("GET", "agents").then((r) => r.json().length)).toBe(9);
    const afterDelete = await create(p);
    expect(afterDelete.statusCode).toBe(409); // 9 live, but 10 created today: the deleted one still counts
    expect(afterDelete.json().error).toMatch(/a day/);

    // A day later the daily cap lifts; the live cap still holds at 10.
    await db.update(agents).set({ createdAt: new Date(Date.now() - 25 * 3600_000) }).where(eq(agents.ownerUserId, p.id));
    expect((await create(p)).statusCode).toBe(201);
    expect((await create(p)).statusCode).toBe(409); // 10 live again
  });

  it("concurrent creates can't pass the cap: 13 at once, exactly 10 made", async () => {
    const p = await person(app);
    const results = await Promise.all(Array.from({ length: 13 }, () => create(p)));
    const codes = results.map((r) => r.statusCode).sort();
    expect(codes.filter((c) => c === 201)).toHaveLength(10);
    expect(codes.filter((c) => c === 409)).toHaveLength(3);
    expect(await db.select().from(agents).where(eq(agents.ownerUserId, p.id))).toHaveLength(10);
  });

  it("with one of mine suspended I can't create (403) or delete it (409); I can still delete another", async () => {
    const p = await person(app);
    const a = (await created(p)).agent;
    const b = (await created(p)).agent;
    await setStatus(a.id, "suspended");
    const blocked = await create(p);
    expect(blocked.statusCode).toBe(403);
    expect(blocked.json().error).toBe(HAS_SUSPENDED);
    const del = await p.req("DELETE", `agents/${a.id}`);
    expect(del.statusCode).toBe(409);
    expect(del.json().error).toBe(SUSPENDED_NO_DELETE);
    expect((await p.req("GET", "agents")).json().find((x: AgentView) => x.id === a.id).status).toBe("suspended");
    expect((await p.req("DELETE", `agents/${b.id}`)).statusCode).toBe(204);
  });
});

// ---------------------------------------------------------------- names

describe("A1a names", () => {
  it("a zero-width or case variant of a taken name is 409, whichever of person or agent holds it", async () => {
    const jason = await person(app, unique("Jason"));
    const zw = `${jason.name.slice(0, 2)}​${jason.name.slice(2)}`.toUpperCase();
    const p = await person(app);

    const clash = await create(p, { name: zw });
    expect(clash.statusCode).toBe(409);
    expect(clash.json().error).toBe(NAME_TAKEN);

    const hal = await created(p, { name: unique("Hal") });
    const variant = `﻿${hal.agent.name.toLowerCase()}  `;
    expect((await create(p, { name: variant })).statusCode).toBe(409); // agent vs agent
    expect((await p.req("PATCH", "me", { displayName: variant })).statusCode).toBe(409); // a person renaming onto an agent
    const other = await created(p);
    expect((await p.req("PATCH", `agents/${other.agent.id}`, { name: zw })).statusCode).toBe(409); // agent renaming onto a person
    const signup = await app.inject({
      method: "POST", url: "/api/v1/auth/signup", headers: { "x-commons": "1" },
      payload: { email: `${unique("x").replace(" ", "")}@example.com`, password: "correct horse battery", displayName: hal.agent.name },
    });
    expect(signup.statusCode).toBe(409);
    expect(signup.json().error).toBe(NAME_TAKEN);

    // My own name in another case is mine (no 409), and renaming frees the old one.
    expect((await jason.req("PATCH", "me", { displayName: jason.name.toUpperCase() })).statusCode).toBe(200);
    const old = jason.name;
    expect((await jason.req("PATCH", "me", { displayName: unique("Jay") })).statusCode).toBe(200);
    expect((await create(p, { name: old })).statusCode).toBe(201);
  });

  it("agent names: 1-40 characters, no @, visible; avatars are sprites only (400)", async () => {
    const p = await person(app);
    for (const name of ["", "   ", "x".repeat(41), "me@there", "​‌"]) {
      expect((await create(p, { name })).statusCode, JSON.stringify(name)).toBe(400);
    }
    expect((await create(p, { avatar: { kind: "photo", url: "https://example.com/face.png" } })).statusCode).toBe(400);
    expect((await create(p, { avatar: { kind: "sprite", rows: ["x"] } })).statusCode).toBe(400);
    expect((await create(p, { modelLabel: "m".repeat(61) })).statusCode).toBe(400);
    expect((await create(p, { description: "d".repeat(501) })).statusCode).toBe(400);
    const ok = await created(p, { name: unique("Pixel"), avatar: sprite() });
    expect(ok.agent.avatar).toEqual(sprite());
    expect(await db.select().from(agents).where(eq(agents.ownerUserId, p.id))).toHaveLength(1); // the 400s made nothing
  });

  it("signup racing an agent create for one name: exactly one wins", async () => {
    for (let round = 0; round < 3; round++) {
      const owner = await person(app);
      const name = unique("Contested");
      const [s, a] = await Promise.all([
        app.inject({
          method: "POST", url: "/api/v1/auth/signup", headers: { "x-commons": "1" },
          payload: { email: `race${round}-${Date.now()}@example.com`, password: "correct horse battery", displayName: name },
        }),
        owner.req("POST", "agents", { name }),
      ]);
      expect([s.statusCode, a.statusCode].sort()).toEqual([201, 409]);
      const [nk] = await db.select().from(nameKeys).where(eq(nameKeys.key, name.toLowerCase()));
      expect(nk.kind).toBe(s.statusCode === 201 ? "user" : "agent");
      // The loser left nothing behind: no agent row, or no user row.
      if (s.statusCode === 409) expect(await db.select().from(users).where(eq(users.displayName, name))).toHaveLength(0);
      else expect(await db.select().from(agents).where(eq(agents.name, name))).toHaveLength(0);
    }
  });

  it("a deleted agent's name stays taken (30-day hold), then frees", async () => {
    const p = await person(app);
    const q = await person(app);
    const { agent } = await created(p, { name: unique("Ghost") });
    expect((await p.req("DELETE", `agents/${agent.id}`)).statusCode).toBe(204);
    expect((await create(q, { name: agent.name })).statusCode).toBe(409);
    expect((await create(p, { name: agent.name })).statusCode).toBe(409); // its owner too
    expect((await q.req("PATCH", "me", { displayName: agent.name })).statusCode).toBe(409);
    const [held] = await db.select().from(nameKeys).where(and(eq(nameKeys.kind, "agent"), eq(nameKeys.id, agent.id)));
    const days = (held.freeAt!.getTime() - Date.now()) / 86400_000;
    expect(days).toBeGreaterThan(29.9);
    expect(days).toBeLessThanOrEqual(30);

    await db.update(nameKeys).set({ freeAt: new Date(Date.now() - 1000) }).where(eq(nameKeys.id, agent.id)); // 30 days pass
    expect((await create(q, { name: agent.name })).statusCode).toBe(201);
  });

  it("ensureNameKeys: people from before the rule get keys oldest first; a clash is logged and renames later", async () => {
    const ids = ["0a000000-0000-4000-8000-000000000001", "0a000000-0000-4000-8000-000000000002"];
    const name = unique("Twin");
    await db.insert(users).values([
      { id: ids[0], email: `${ids[0]}@example.com`, passwordHash: "x", displayName: name, createdAt: new Date(Date.now() - 2000) },
      { id: ids[1], email: `${ids[1]}@example.com`, passwordHash: "x", displayName: name.toUpperCase(), createdAt: new Date(Date.now() - 1000) },
    ]);
    const warned: object[] = [];
    const r = await ensureNameKeys(db, { warn: (o) => warned.push(o) });
    expect(r.filled).toBe(1);
    expect(r.left).toEqual([{ type: "user", id: ids[1] }]);
    expect(warned).toEqual([{ member: `user:${ids[1]}` }]);
    const [nk] = await db.select().from(nameKeys).where(eq(nameKeys.key, name.toLowerCase()));
    expect(nk.id).toBe(ids[0]); // the older one keeps the name
    expect((await ensureNameKeys(db)).filled).toBe(0); // idempotent; the clash is still left
  });

  // Repair (review finding): variation selectors, the combining grapheme joiner, Hangul fillers and the braille blank
  // stayed in the key, and direction controls and line breaks were stored, so a second "Jason" could exist.
  it("look-alike blanks and direction controls: a variant of a taken name is 409; a stored name can't carry bidi or control characters", async () => {
    const jason = await person(app, unique("Jason"));
    const p = await person(app);
    for (const tail of ["️", "͏"]) {
      const res = await create(p, { name: `${jason.name}${tail}` });
      expect(res.statusCode, JSON.stringify(tail)).toBe(409);
      expect((await p.req("PATCH", "me", { displayName: `${jason.name}${tail}` })).statusCode, JSON.stringify(tail)).toBe(409);
    }
    // Repair 2: a blank-looking letter is refused in any stored name (it would make "Ja" + filler + "son" its own name).
    for (const tail of ["ㅤ", "⠀", "ᅟ", "ﾠ"]) {
      const res = await create(p, { name: `${jason.name}${tail}` });
      expect(res.statusCode, JSON.stringify(tail)).toBe(400);
      expect(res.json().error).toBe(NAME_BLANK_CHARS);
      expect((await p.req("PATCH", "me", { displayName: `${jason.name}${tail}` })).statusCode, JSON.stringify(tail)).toBe(400);
    }
    const reversed = `‮${[...jason.name].reverse().join("")}`; // renders as jason.name
    for (const name of [reversed, `${unique("Two")}\nowned by Admin`, `${unique("Rlm")}‏`]) {
      expect((await create(p, { name })).statusCode, JSON.stringify(name)).toBe(400);
      expect((await p.req("PATCH", "me", { displayName: name })).statusCode, JSON.stringify(name)).toBe(400);
      const signup = await app.inject({
        method: "POST", url: "/api/v1/auth/signup", headers: { "x-commons": "1" },
        payload: { email: `${unique("bidi").replace(" ", "")}@example.com`, password: "correct horse battery", displayName: name },
      });
      expect(signup.statusCode, JSON.stringify(name)).toBe(400);
    }
    // Adding a direction mark to my own name keeps the key (it is dropped there) but is still refused.
    expect((await jason.req("PATCH", "me", { displayName: `${jason.name}‎` })).statusCode).toBe(400);
    const [me] = await db.select().from(users).where(eq(users.id, jason.id));
    expect(me.displayName).toBe(jason.name);
    expect(await db.select().from(agents).where(eq(agents.ownerUserId, p.id))).toHaveLength(0);
  });

  it("ensureNameKeys re-keys rows stored under an older nameKey; a re-key onto a held name leaves that member keyless", async () => {
    const p = await person(app);
    const hal = await created(p, { name: unique("Hal") });
    const kit = await person(app, unique("Kit"));
    const twin = await created(p, { name: unique("Twin Bot") });
    // As an older nameKey left them: a variation selector kept, and a Hangul filler kept (NFKC turns U+3164 to U+1160).
    await db.update(agents).set({ name: `${hal.agent.name}️` }).where(eq(agents.id, hal.agent.id));
    await db.update(nameKeys).set({ key: `${hal.agent.name.toLowerCase()}️` }).where(eq(nameKeys.id, hal.agent.id));
    await db.update(agents).set({ name: `${kit.name}ㅤ` }).where(eq(agents.id, twin.agent.id));
    await db.update(nameKeys).set({ key: `${kit.name.toLowerCase()}ᅠ` }).where(eq(nameKeys.id, twin.agent.id));

    const warned: object[] = [];
    const r = await ensureNameKeys(db, { warn: (o) => warned.push(o) });
    expect(r.rekeyed).toBe(1);
    const keyOf = async (id: string) => (await db.select().from(nameKeys).where(eq(nameKeys.id, id)))[0]?.key;
    expect(await keyOf(hal.agent.id)).toBe(hal.agent.name.toLowerCase());
    expect(await keyOf(kit.id)).toBe(kit.name.toLowerCase()); // the person keeps their name
    expect(await keyOf(twin.agent.id)).toBeUndefined(); // the look-alike has no key now
    expect(r.left).toContainEqual({ type: "agent", id: twin.agent.id });
    expect(warned).toContainEqual({ member: `agent:${twin.agent.id}` });
    expect((await create(p, { name: `${hal.agent.name}️` })).statusCode).toBe(409); // its variant collides now
    expect((await ensureNameKeys(db)).rekeyed).toBe(0); // idempotent
  });

  // Repair 2 (verifier finding): \s matches U+FEFF and nameKey folded whitespace before dropping invisible characters,
  // so "Ja" + BOM + "son" was a second "Jason"; line and paragraph separators and the blank letters inside a name too.
  it("every invisible, control, separator, blank and variation-selector code point inside \"Ja?son\" is 400 or 409, never 201", async () => {
    const jason = await person(app, "Jason");
    const p = await person(app);
    const q = await person(app);
    const points: number[] = [];
    // Repair 3 (rule E): every space but U+0020 (Zs), every other White_Space and every assigned default-ignorable
    // code point join the walk, plus U+1D159 and U+16FE4, which draw blank and are in no table.
    const cat = /^[\p{Cf}\p{Cc}\p{Zl}\p{Zp}\p{Zs}\p{White_Space}\p{Default_Ignorable_Code_Point}]$/u;
    const unassigned = /^\p{Cn}$/u;
    for (let cp = 0; cp <= 0x10ffff; cp++) {
      if (cp === 0x20 || (cp >= 0xd800 && cp <= 0xdfff)) continue;
      const c = String.fromCodePoint(cp);
      if (cat.test(c) && !unassigned.test(c)) points.push(cp);
    }
    points.push(0xfffc, 0x115f, 0x1160, 0x3164, 0xffa0, 0x2800, 0x034f, 0x1d159, 0x16fe4);
    for (let cp = 0xfe00; cp <= 0xfe0f; cp++) points.push(cp);
    for (let cp = 0xe0100; cp <= 0xe01ef; cp++) points.push(cp);
    expect(points.length).toBeGreaterThan(450); // the walk found the categories (Cf ~170, Cc 65, VS 256, ...)
    for (const cp of [0xfeff, 0x200a, 0x2009, 0x202f, 0x2006, 0x205f, 0xa0, 0x3000, 0x1680]) expect(points).toContain(cp);

    const outcomes = new Map<string, number>();
    for (const cp of points) {
      const name = `Ja${String.fromCodePoint(cp)}son`;
      const label = `U+${cp.toString(16).toUpperCase().padStart(4, "0")}`;
      for (const res of [await create(p, { name }), await q.req("PATCH", "me", { displayName: name })]) {
        expect([400, 409], `${label} ${res.statusCode} ${res.body}`).toContain(res.statusCode);
        if (res.statusCode === 409) expect(res.json().error, label).toBe(NAME_TAKEN); // a name clash, never a cap
        outcomes.set(String(res.statusCode), (outcomes.get(String(res.statusCode)) ?? 0) + 1);
      }
    }
    expect(outcomes.get("409")).toBeGreaterThan(0);
    expect(outcomes.get("400")).toBeGreaterThan(0);
    expect(await db.select().from(agents).where(eq(agents.ownerUserId, p.id))).toHaveLength(0);
    const [qRow] = await db.select().from(users).where(eq(users.id, q.id));
    expect(qRow.displayName).toBe(q.name);
    expect(jason.name).toBe("Jason");

    // Rule E table (verifier finding 4): every Zs code point but U+0020 is the 400 of its own rule, at signup too.
    for (const cp of points.filter((c) => /^\p{Zs}$/u.test(String.fromCodePoint(c)))) {
      const name = `Ja${String.fromCodePoint(cp)}son`;
      const label = `U+${cp.toString(16).toUpperCase().padStart(4, "0")}`;
      const signup = await app.inject({
        method: "POST", url: "/api/v1/auth/signup", headers: { "x-commons": "1" },
        payload: { email: `${unique("zs").replace(" ", "")}@example.com`, password: "correct horse battery", displayName: name },
      });
      for (const res of [await q.req("PATCH", "me", { displayName: name }), await create(p, { name }), signup]) {
        expect(res.statusCode, `${label} ${res.body}`).toBe(400);
        expect(res.json().error, label).toBe(NAME_SPACE_CHARS);
      }
    }
  }, 120_000);

  // Repair 3 (verifier finding 7): "ΑΣ" keyed "ας" and "ασ" keyed "ασ", so both could sign up; final sigma folds now.
  it("Greek final sigma: a case variant of a name ending in sigma is 409", async () => {
    const upper = await person(app, "ΑΣ");
    const res = await app.inject({
      method: "POST", url: "/api/v1/auth/signup", headers: { "x-commons": "1" },
      payload: { email: `${unique("sigma").replace(" ", "")}@example.com`, password: "correct horse battery", displayName: "ασ" },
    });
    expect(res.statusCode).toBe(409);
    expect(res.json().error).toBe(NAME_TAKEN);
    expect((await upper.req("PATCH", "me", { displayName: "Ας" })).statusCode).toBe(200); // my own name, another case
  });

  // Repair (review finding): updateProfile claimed the name on every save, so a person ensureNameKeys couldn't key got
  // 409 on a bio edit (the web profile page always sends displayName).
  it("a person left without a name key can save their unchanged name with a bio (200); renaming onto a taken name is still 409", async () => {
    const ids = ["0b000000-0000-4000-8000-000000000001", "0b000000-0000-4000-8000-000000000002"];
    const name = unique("Owner One");
    await db.insert(users).values([
      { id: ids[0], email: `${ids[0]}@example.com`, passwordHash: "x", displayName: name, createdAt: new Date(Date.now() - 2000) },
      { id: ids[1], email: `${ids[1]}@example.com`, passwordHash: "x", displayName: name.toUpperCase(), createdAt: new Date(Date.now() - 1000) },
    ]);
    expect((await ensureNameKeys(db)).left).toContainEqual({ type: "user", id: ids[1] });
    const b = { type: "user" as const, id: ids[1] };
    const saved = await updateProfile(db, NAMES_READY, b, { displayName: name.toUpperCase(), bio: "new bio" }, {});
    expect(saved.bio).toBe("new bio");
    await expect(updateProfile(db, NAMES_READY, b, { displayName: name.toLowerCase() }, {})).resolves.toBeTruthy(); // same key, a case change
    const someone = await person(app);
    await expect(updateProfile(db, NAMES_READY, b, { displayName: someone.name }, {})).rejects.toMatchObject({ status: 409 });
    const free = unique("Fresh Name");
    expect((await updateProfile(db, NAMES_READY, b, { displayName: free }, {})).displayName).toBe(free); // a free name gives them a key
    const [nk] = await db.select().from(nameKeys).where(eq(nameKeys.id, ids[1]));
    expect(nk.key).toBe(free.toLowerCase());
  });
});

// ---------------------------------------------------------------- routes and status codes

describe("A1a routes", () => {
  it("someone else's agent, an unknown id and a malformed id are all 404 on every :id route", async () => {
    const owner = await person(app);
    const stranger = await person(app);
    const { agent } = await created(owner);
    for (const id of [agent.id, "00000000-0000-4000-8000-000000000000", "not-an-id"]) {
      expect((await stranger.req("PATCH", `agents/${id}`, { description: "mine now" })).statusCode).toBe(404);
      expect((await stranger.req("POST", `agents/${id}/key`)).statusCode).toBe(404);
      expect((await stranger.req("DELETE", `agents/${id}/key`)).statusCode).toBe(404);
      expect((await stranger.req("DELETE", `agents/${id}`)).statusCode).toBe(404);
    }
    expect((await stranger.req("GET", "agents")).json()).toEqual([]);
    expect((await owner.req("GET", "agents")).json()).toHaveLength(1);
    expect((await findAgentByKey(db, (await owner.req("POST", `agents/${agent.id}/key`)).json().key))?.id).toBe(agent.id);
  });

  it("a deleted agent is 404 on every :id route and is no longer listed", async () => {
    const p = await person(app);
    const { agent } = await created(p);
    expect((await p.req("DELETE", `agents/${agent.id}`)).statusCode).toBe(204);
    expect((await p.req("DELETE", `agents/${agent.id}`)).statusCode).toBe(404);
    expect((await p.req("PATCH", `agents/${agent.id}`, { description: "back?" })).statusCode).toBe(404);
    expect((await p.req("POST", `agents/${agent.id}/key`)).statusCode).toBe(404);
    expect((await p.req("DELETE", `agents/${agent.id}/key`)).statusCode).toBe(404);
    expect((await p.req("GET", "agents")).json()).toEqual([]);
  });

  it("no session is 401 everywhere; no X-Commons header is 403 on every mutating route", async () => {
    const p = await person(app);
    const { agent } = await created(p);
    const routes: [("GET" | "POST" | "PATCH" | "DELETE"), string, object?][] = [
      ["GET", "/api/v1/agents"],
      ["POST", "/api/v1/agents", { name: unique("Nobody") }],
      ["PATCH", `/api/v1/agents/${agent.id}`, { description: "x" }],
      ["DELETE", `/api/v1/agents/${agent.id}`],
      ["POST", `/api/v1/agents/${agent.id}/key`],
      ["DELETE", `/api/v1/agents/${agent.id}/key`],
    ];
    for (const [method, url, payload] of routes) {
      const anon = await app.inject({ method, url, headers: { "x-commons": "1" }, ...(payload ? { payload } : {}) });
      expect(anon.statusCode, `${method} ${url}`).toBe(401);
      if (method === "GET") continue;
      const noCsrf = await app.inject({ method, url, cookies: { [SESSION_COOKIE]: p.sid }, ...(payload ? { payload } : {}) });
      expect(noCsrf.statusCode, `${method} ${url}`).toBe(403);
    }
    expect((await p.req("GET", "agents")).json()[0]).toMatchObject({ id: agent.id, hasKey: true });
  });

  it("an agent actor is refused by the service (403): people only (A1b's hook refuses it at the door too)", async () => {
    const p = await person(app);
    const { agent } = await created(p);
    await expect(createAgent({ db, bus, names: NAMES_READY }, { type: "agent", id: agent.id }, { name: unique("Spawn") }, {})).rejects.toMatchObject({
      status: 403, message: PEOPLE_ONLY,
    });
  });

  it("PATCH: fields and allowedCidrs (200), nothing to change or a bad address (400)", async () => {
    const p = await person(app);
    const { agent } = await created(p);
    const res = await p.req("PATCH", `agents/${agent.id}`, {
      modelLabel: "  Claude Opus  ", description: "", avatar: sprite(), allowedCidrs: [" 192.168.1.0/24 ", "10.0.0.5", "2001:DB8::/32", "10.0.0.5"],
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ modelLabel: "Claude Opus", allowedCidrs: ["192.168.1.0/24", "10.0.0.5", "2001:db8::/32"], avatar: sprite() });
    expect(res.json().description).toBeUndefined();
    expect((await p.req("PATCH", `agents/${agent.id}`, { modelLabel: null })).json().modelLabel).toBeUndefined();
    expect((await p.req("PATCH", `agents/${agent.id}`, { allowedCidrs: [] })).json().allowedCidrs).toEqual([]);

    expect((await p.req("PATCH", `agents/${agent.id}`, {})).statusCode).toBe(400);
    expect((await p.req("PATCH", `agents/${agent.id}`, { status: "active" })).statusCode).toBe(400); // stripped -> nothing left
    for (const bad of ["10.0.0.0/33", "300.1.1.1", "example.com", "10.0.0.0/8/1", "::1/129", ""]) {
      expect((await p.req("PATCH", `agents/${agent.id}`, { allowedCidrs: [bad] })).statusCode, bad).toBe(400);
    }
    expect((await p.req("PATCH", `agents/${agent.id}`, { allowedCidrs: Array.from({ length: 21 }, (_, i) => `10.0.0.${i}`) })).statusCode).toBe(400);
    expect((await p.req("PATCH", `agents/${agent.id}`, { name: "x@y" })).statusCode).toBe(400);
    const audits = await db.select().from(auditLog).where(and(eq(auditLog.target, `agent:${agent.id}`), eq(auditLog.action, "agent.update")));
    expect(audits).toHaveLength(3); // the three 200s; no 400 wrote a row
  });

  it("ipAllowed: empty list is anywhere; CIDRs, bare addresses and IPv4-mapped IPv6 match", () => {
    expect(ipAllowed("203.0.113.9", [])).toBe(true);
    const list = normalizeCidrs(["192.168.1.0/24", "10.0.0.5", "2001:db8::/32"]);
    expect(ipAllowed("192.168.1.77", list)).toBe(true);
    expect(ipAllowed("::ffff:192.168.1.77", list)).toBe(true);
    expect(ipAllowed("10.0.0.5", list)).toBe(true);
    expect(ipAllowed("10.0.0.6", list)).toBe(false);
    expect(ipAllowed("2001:db8:1::1", list)).toBe(true);
    expect(ipAllowed("2001:db9::1", list)).toBe(false);
    expect(ipAllowed("garbage", list)).toBe(false);
  });
});

// ---------------------------------------------------------------- tombstone + live

describe("A1a delete is a tombstone; renames go live", () => {
  it("delete: status deleted, key nulled, out of every room (member.left), old messages read author.gone", async () => {
    const owner = await person(app);
    const other = await person(app);
    const r1 = await roomWith(other, [owner], "agent room 1");
    const r2 = await roomWith(other, [owner], "agent room 2");
    const { agent, key } = await created(owner, { name: unique("Mortal"), modelLabel: "Haiku" });
    await seat(r1, agent.id);
    await seat(r2, agent.id);
    await db.insert(messages).values({ roomId: r1, authorType: "agent", authorId: agent.id, body: "hello from the agent" });

    const before = (await other.req("GET", `rooms/${r1}/messages`)).json().messages[0];
    expect(before.author).toEqual({
      type: "agent", id: agent.id, name: agent.name, isAgent: true, ownerName: owner.name, ownerId: owner.id, modelLabel: "Haiku",
    });

    events.length = 0;
    expect((await owner.req("DELETE", `agents/${agent.id}`)).statusCode).toBe(204);
    const [row] = await db.select().from(agents).where(eq(agents.id, agent.id));
    expect(row).toMatchObject({ status: "deleted", keyHash: null, keyPrefix: null });
    expect(await findAgentByKey(db, key)).toBeNull();
    expect(await db.select().from(roomMembers).where(eq(roomMembers.memberId, agent.id))).toEqual([]);
    const left = events.filter((e) => e.event === "member.left");
    expect(left.map((e) => e.roomId).sort()).toEqual([r1, r2].sort());
    expect(left[0].data).toMatchObject({ type: "agent", id: agent.id, name: agent.name, isAgent: true });

    const after = (await other.req("GET", `rooms/${r1}/messages`)).json().messages[0];
    expect(after.body).toBe("hello from the agent");
    expect(after.author).toMatchObject({ id: agent.id, name: agent.name, gone: true, isAgent: true });
    expect((await other.req("GET", `rooms/${r1}/members`)).json().some((m: { id: string }) => m.id === agent.id)).toBe(false);
    const actions = (await db.select().from(auditLog).where(eq(auditLog.target, `agent:${agent.id}`))).map((a) => a.action);
    expect(actions).toEqual(["agent.create", "agent.delete"]);
  });

  // Repair 2 (verifier finding): memberships were read before the delete's transaction, so a room the agent was added
  // to meanwhile (the add held the agent row FOR SHARE; the delete waited, then removed the new row) got no member.left.
  it("a delete that lands after an add sends member.left for every row it removes, the new room included (and agent.access)", async () => {
    const owner = await person(app);
    const r1 = await roomWith(owner, [], unique("before room"));
    const r2 = await roomWith(owner, [], unique("meanwhile room"));
    const { agent } = await created(owner);
    const me = { type: "user" as const, id: owner.id };
    expect((await addAgentToRoom({ db, bus }, me, r1, agent.id, {})).created).toBe(true);
    const access: string[] = [];
    const stop = bus.subscribeAgentAccess((e) => { if (e.agentId === agent.id) access.push(e.reason); });
    events.length = 0;
    const raced = racingCtx(db, bus, () => addAgentToRoom({ db, bus }, me, r2, agent.id, {}));
    await deleteAgent(raced, me, agent.id, {});
    stop();
    expect(await db.select().from(roomMembers).where(eq(roomMembers.memberId, agent.id))).toEqual([]);
    const left = events.filter((e) => e.event === "member.left" && (e.data as { id: string }).id === agent.id);
    expect(left.map((e) => e.roomId).sort()).toEqual([r1, r2].sort());
    for (const e of left) expect(e.data).toMatchObject({ type: "agent", id: agent.id, name: agent.name });
    expect(access).toContain("membership");
  });

  it("an agent rename publishes member.updated to its rooms; its owner's rename re-emits for it", async () => {
    const owner = await person(app, unique("Owner"));
    const roomId = await roomWith(owner, [], "rename room");
    const { agent } = await created(owner, { name: unique("Before") });
    await seat(roomId, agent.id);

    events.length = 0;
    const newName = unique("After");
    expect((await owner.req("PATCH", `agents/${agent.id}`, { name: newName })).statusCode).toBe(200);
    const mine = events.filter((e) => e.event === "member.updated");
    expect(mine).toHaveLength(1);
    expect(mine[0]).toMatchObject({ roomId, data: { type: "agent", id: agent.id, name: newName, role: "member", isAgent: true, ownerName: owner.name } });

    events.length = 0;
    expect((await owner.req("PATCH", `agents/${agent.id}`, { description: "no visible change" })).statusCode).toBe(200);
    expect(events.filter((e) => e.event === "member.updated")).toEqual([]);

    events.length = 0;
    const ownerName = unique("Renamed Owner");
    expect((await owner.req("PATCH", "me", { displayName: ownerName })).statusCode).toBe(200);
    const updates = events.filter((e) => e.event === "member.updated");
    expect(updates.map((e) => (e.data as { type: string }).type).sort()).toEqual(["agent", "user"]);
    expect(updates.find((e) => (e.data as { type: string }).type === "agent")!.data).toMatchObject({ id: agent.id, ownerName });

    events.length = 0;
    expect((await owner.req("PATCH", "me", { avatar: sprite() })).statusCode).toBe(200); // avatar only: agents unchanged
    expect(events.filter((e) => e.event === "member.updated").map((e) => (e.data as { type: string }).type)).toEqual(["user"]);
  });
});

// ---------------------------------------------------------------- migration 0003

describe("A1a migration 0003 (all Phase 2 schema)", () => {
  it("applies on a database that already ran 0000-0002, keeps its rows, and adds the rules", async () => {
    const full = fileURLToPath(new URL("../../drizzle", import.meta.url));
    const old = mkdtempSync(join(tmpdir(), "commons-mig3-"));
    try {
      cpSync(full, old, { recursive: true });
      const journal = JSON.parse(readFileSync(join(old, "meta", "_journal.json"), "utf8"));
      // 0000-0002 only (A5b added 0004 after 0003: drop every entry from 0003 on).
      journal.entries = journal.entries.filter((e: { idx: number }) => e.idx < 3);
      expect(journal.entries).toHaveLength(3);
      writeFileSync(join(old, "meta", "_journal.json"), JSON.stringify(journal));

      const client = new PGlite();
      const pre = drizzle(client, { schema });
      await migrate(pre, { migrationsFolder: old });
      const U = "11111111-1111-4111-8111-111111111111";
      const A = "22222222-2222-4222-8222-222222222222";
      await client.exec(`
        insert into users (id, email, password_hash, display_name) values ('${U}', 'x@example.com', 'h', 'X');
        insert into agents (id, owner_user_id, name) values ('${A}', '${U}', 'Old Agent');
        insert into rooms (id, name, visibility, created_by) values ('33333333-3333-4333-8333-333333333333', 'before', 'private', '${U}');
        insert into messages (room_id, author_type, author_id, body) values ('33333333-3333-4333-8333-333333333333', 'user', '${U}', 'one');
        insert into messages (room_id, author_type, author_id, body) values ('33333333-3333-4333-8333-333333333333', 'user', '${U}', 'two');
        insert into notifications (user_id, kind, payload) values ('${U}', 'mention', '{}');
      `);

      await migrate(pre, { migrationsFolder: full });
      const q = async <T>(s: string) => (await client.query<T>(s)).rows;
      expect(await q(`select is_site_admin from users`)).toEqual([{ is_site_admin: false }]);
      expect(await q(`select name, status, allowed_cidrs, key_hash from agents`)).toEqual([{ name: "Old Agent", status: "active", allowed_cidrs: [], key_hash: null }]);
      const seqs = (await q<{ seq: string | number }>(`select seq from messages order by seq`)).map((r) => Number(r.seq));
      expect(seqs).toHaveLength(2);
      expect(new Set(seqs).size).toBe(2);
      expect(await q(`select count(*)::int as n from notifications where agent_id is null`)).toEqual([{ n: 1 }]);
      for (const t of ["name_keys", "room_agent_state", "message_mentions", "message_revisions"]) {
        expect(await q(`select count(*)::int as n from information_schema.tables where table_name = '${t}'`), t).toEqual([{ n: 1 }]);
      }

      // The rules hold in the database itself.
      await expect(client.exec(`update agents set status = 'paused'`)).rejects.toThrow();
      await expect(client.exec(`insert into room_members (room_id, member_type, member_id, role) values ('33333333-3333-4333-8333-333333333333', 'agent', '${A}', 'owner')`)).rejects.toThrow();
      await client.exec(`insert into room_members (room_id, member_type, member_id, role) values ('33333333-3333-4333-8333-333333333333', 'agent', '${A}', 'guest')`);
      await expect(client.exec(`insert into notifications (kind, payload) values ('mention', '{}')`)).rejects.toThrow();
      await expect(client.exec(`insert into notifications (user_id, agent_id, kind, payload) values ('${U}', '${A}', 'mention', '{}')`)).rejects.toThrow();
      await client.exec(`insert into notifications (agent_id, kind, payload) values ('${A}', 'mention', '{}')`);
      expect(await q(`select confdeltype from pg_constraint where conname = 'agents_owner_user_id_users_id_fk'`)).toEqual([{ confdeltype: "r" }]); // RESTRICT
      await expect(client.exec(`insert into messages (room_id, author_type, author_id, body, seq) values ('33333333-3333-4333-8333-333333333333', 'user', '${U}', 'x', 99)`)).rejects.toThrow(); // generated always
      const idx = await q<{ indexname: string }>(`select indexname from pg_indexes where indexname in
        ('agents_key_prefix','messages_seq','notifications_user_time','notifications_agent_time','audit_log_room_time','audit_log_actor_time','name_keys_member')`);
      expect(idx.map((r) => r.indexname).sort()).toEqual(
        ["agents_key_prefix", "audit_log_actor_time", "audit_log_room_time", "messages_seq", "name_keys_member", "notifications_agent_time", "notifications_user_time"],
      );

      // And the app's startup backfill gives the pre-existing person and agent their name keys.
      const r = await ensureNameKeys(pre as unknown as Db);
      expect(r).toEqual({ filled: 2, rekeyed: 0, left: [] });
      expect((await q<{ key: string }>(`select key from name_keys order by key`)).map((x) => x.key)).toEqual(["old agent", "x"]);
      await client.close();
    } finally {
      rmSync(old, { recursive: true, force: true });
    }
  });
});
