// What: sign-up, profile and room text rules against test crew run 2 (docs/testlab/2026-12-02-run2.json): two
// overlapping PATCH /me requests (bug 6), the validator's wording on the forms (bug 10), a padded sign-up email
// (bug 11), and names / descriptions trimmed before they are measured, in the web's unit (bug 12).
// Why: a held profile save left other screens showing a name no longer stored; the sign-up and profile forms showed
// "body/displayName must NOT have fewer than 1 characters"; sign-up refused an email login accepted; an 80-emoji room
// name passed while "79 chars + a space" failed.
// How to tell it works: every test passes on in-memory PGlite (no ports). Stale when: the limits in packages/shared
// change (the tests read them), or PATCH /me stops announcing through the bus.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PassThrough } from "node:stream";
import { eq } from "drizzle-orm";
import { DISPLAY_NAME_MAX, ROOM_DESCRIPTION_MAX, ROOM_NAME_MAX, SESSION_COOKIE, type RoomMember } from "@commons/shared";
import { buildApp } from "../app.js";
import { rooms, users } from "../db/schema.js";
import type { Db } from "../db/index.js";
import { testDb } from "../testing/db.js";
import { person, roomWith } from "../testing/people.js";
import { InProcessBus, type BusEvent } from "../live/bus.js";
import { EMAIL_BAD, NAME_EMPTY, NAME_LONG, PASSWORD_SHORT } from "./service.js";
import { ROOM_DESCRIPTION_LONG, ROOM_NAME_EMPTY, ROOM_NAME_LONG } from "../rooms/service.js";

let db: Db;
let close: () => Promise<void>;
let app: ReturnType<typeof buildApp>;
const bus = new InProcessBus();
const events: BusEvent[] = [];
beforeAll(async () => {
  ({ db, close } = await testDb());
  app = buildApp({ db, bus });
  bus.subscribe((ev) => void events.push(ev));
  await app.ready();
}, 60_000);
afterAll(async () => {
  await app?.close();
  await close?.();
});

const H = { "x-commons": "1" };
let n = 0;
const unique = (s: string) => `${s} ${++n}`;
const signup = (payload: Record<string, unknown>) => app.inject({ method: "POST", url: "/api/v1/auth/signup", headers: H, payload });
const fresh = () => `run2-${++n}-${Date.now()}@example.test`;

function expectError(res: { statusCode: number; json: () => unknown }, status: number, error: string) {
  expect(res.statusCode, res.json() as never).toBe(status);
  expect(res.json()).toEqual({ error });
}

describe("bug 6: overlapping profile saves announce the state that was committed last", () => {
  /** A PATCH /me whose head goes now (the auth hook reads the row) and whose body waits. */
  function heldPatch(sid: string, json: string) {
    const stream = new PassThrough();
    const pending = app.inject({
      method: "PATCH", url: "/api/v1/me", cookies: { [SESSION_COOKIE]: sid },
      headers: { ...H, "content-type": "application/json", "content-length": String(Buffer.byteLength(json)) }, payload: stream,
    });
    return { pending, release: () => stream.end(json) };
  }
  const updates = (roomId: string, id: string) =>
    events.filter((e) => e.event === "member.updated" && e.roomId === roomId && (e.data as RoomMember).id === id).map((e) => e.data as RoomMember);

  it("a held save back to the old name sends a second member.updated, and the last one matches what is stored", async () => {
    const orig = unique("Tab Orig");
    const a = await person(app, orig);
    const b = await person(app);
    const roomId = await roomWith(a, [b]);
    const held = heldPatch(a.sid, JSON.stringify({ displayName: orig }));
    await new Promise((r) => setTimeout(r, 50));
    const renamed = unique("Tab Renamed");
    expect((await a.req("PATCH", "me", { displayName: renamed })).statusCode).toBe(200);
    held.release();
    expect((await held.pending).statusCode).toBe(200);
    const seen = updates(roomId, a.id);
    expect(seen.map((m) => m.name)).toEqual([renamed, orig]);
    const members = (await b.req("GET", `rooms/${roomId}/members`)).json() as RoomMember[];
    expect(members.find((m) => m.id === a.id)!.name).toBe(seen.at(-1)!.name);
  });

  it("a held save that repeats the value another save already stored sends nothing more", async () => {
    const a = await person(app, unique("Mirror Start"));
    const roomId = await roomWith(a);
    const next = unique("Mirror Next");
    const held = heldPatch(a.sid, JSON.stringify({ displayName: next }));
    await new Promise((r) => setTimeout(r, 50));
    expect((await a.req("PATCH", "me", { displayName: next })).statusCode).toBe(200);
    held.release();
    expect((await held.pending).statusCode).toBe(200);
    expect(updates(roomId, a.id).map((m) => m.name)).toEqual([next]);
  });

  it("avatar: a held save clearing the avatar after another save set one is announced", async () => {
    const a = await person(app);
    const roomId = await roomWith(a);
    const held = heldPatch(a.sid, JSON.stringify({ avatar: null }));
    await new Promise((r) => setTimeout(r, 50));
    expect((await a.req("PATCH", "me", { avatar: { kind: "sprite", rows: Array.from({ length: 16 }, () => "k".repeat(16)) } })).statusCode).toBe(200); // run 3: photos are refused
    held.release();
    expect((await held.pending).statusCode).toBe(200);
    const seen = updates(roomId, a.id);
    expect(seen).toHaveLength(2);
    expect(seen[1].avatar).toBeUndefined();
    const [row] = await db.select().from(users).where(eq(users.id, a.id));
    expect(row.avatar).toBeNull();
  });
});

describe("bug 10: sign-up and profile refusals are sentences a person can act on", () => {
  it("the report's four cases, and the sign-up form's own rules", async () => {
    expectError(await signup({ email: "form@localhost", password: "form-password-1", displayName: "Form One" }), 400, EMAIL_BAD);
    expectError(await signup({ email: fresh(), password: "😀😀😀😀", displayName: unique("Form Two") }), 400, PASSWORD_SHORT);
    expectError(await signup({ email: fresh(), password: "form-password-1", displayName: "   " }), 400, NAME_EMPTY);
    const a = await person(app);
    expectError(await a.req("PATCH", "me", { displayName: "", bio: "" }), 400, NAME_EMPTY);
    expectError(await a.req("PATCH", "me", { displayName: " \t " }), 400, NAME_EMPTY);
    expectError(await signup({ email: "", password: "form-password-1", displayName: unique("Form Three") }), 400, "Enter your email address");
    // Wrong JSON types are still refused, in words.
    expectError(await signup({ email: fresh(), password: 1234567890, displayName: unique("Form Four") }), 400, "password must be text");
  });

  it("passwords count what the web form counts (UTF-16 units): five emoji are ten, enough", async () => {
    const res = await signup({ email: fresh(), password: "😀😀😀😀😀", displayName: unique("Emoji Pass") });
    expect(res.statusCode).toBe(201);
  });
});

describe("bug 11: sign-up trims the email, as login does", () => {
  it("padded duplicate is 409, padded new address is 201 and stored trimmed", async () => {
    const email = `pad.${++n}@example.test`;
    expect((await signup({ email, password: "correct horse 1", displayName: unique("Pad One") })).statusCode).toBe(201);
    expectError(await signup({ email: `${email} `, password: "correct horse 1", displayName: unique("Pad Two") }), 409, "An account with that email already exists");
    expectError(await signup({ email: `\t${email.toUpperCase()}\n`, password: "correct horse 1", displayName: unique("Pad Three") }), 409, "An account with that email already exists");
    const other = `pad.new.${++n}@example.test`;
    const made = await signup({ email: `  ${other} `, password: "correct horse 1", displayName: unique("Pad Four") });
    expect(made.statusCode).toBe(201);
    expect(made.json().email).toBe(other);
    const login = await app.inject({ method: "POST", url: "/api/v1/auth/login", headers: H, payload: { email: `  ${other}  `, password: "correct horse 1" } });
    expect(login.statusCode).toBe(200);
  });
});

describe("bug 12: names and descriptions are trimmed first, then counted in UTF-16 units", () => {
  it("room name and description", async () => {
    const a = await person(app);
    const name80 = "n".repeat(ROOM_NAME_MAX);
    const padded = await a.req("POST", "rooms", { name: `${name80} `, visibility: "private" });
    expect(padded.statusCode, padded.body).toBe(201);
    expect(padded.json().name).toBe(name80);
    expectError(await a.req("POST", "rooms", { name: `${name80}n`, visibility: "private" }), 400, ROOM_NAME_LONG);
    // 80 emoji are 160 units: over, the same count the web's maxlength makes.
    expectError(await a.req("POST", "rooms", { name: "😀".repeat(ROOM_NAME_MAX), visibility: "private" }), 400, ROOM_NAME_LONG);
    expect((await a.req("POST", "rooms", { name: "😀".repeat(ROOM_NAME_MAX / 2), visibility: "private" })).statusCode).toBe(201);
    expectError(await a.req("POST", "rooms", { name: " ​ ", visibility: "private" }), 400, ROOM_NAME_EMPTY);
    const desc = await a.req("POST", "rooms", { name: "d", description: `${"d".repeat(ROOM_DESCRIPTION_MAX)}\n`, visibility: "private" });
    expect(desc.statusCode, desc.body).toBe(201);
    const [row] = await db.select().from(rooms).where(eq(rooms.id, desc.json().id));
    expect(row.description).toBe("d".repeat(ROOM_DESCRIPTION_MAX));
    expectError(
      await a.req("POST", "rooms", { name: "d", description: "d".repeat(ROOM_DESCRIPTION_MAX + 1), visibility: "private" }),
      400, ROOM_DESCRIPTION_LONG,
    );
  });

  it("display name, at sign-up and on the profile", async () => {
    const a = await person(app);
    const long = `${"m".repeat(DISPLAY_NAME_MAX)}${++n}`.slice(-DISPLAY_NAME_MAX); // exactly the limit, unique
    const saved = await a.req("PATCH", "me", { displayName: `${long} ` });
    expect(saved.statusCode, saved.body).toBe(200);
    expect(saved.json().displayName).toBe(long);
    expectError(await a.req("PATCH", "me", { displayName: `${long}x` }), 400, NAME_LONG);
    expectError(await a.req("PATCH", "me", { displayName: "😀".repeat(DISPLAY_NAME_MAX / 2 + 1) }), 400, NAME_LONG);
    const s = await signup({ email: fresh(), password: "correct horse 1", displayName: `  ${unique("Padded Name")}  ` });
    expect(s.statusCode).toBe(201);
    expect(s.json().displayName).toMatch(/^Padded Name \d+$/);
  });
});
