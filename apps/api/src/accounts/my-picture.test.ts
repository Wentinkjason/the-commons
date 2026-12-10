// What: Beta card #35 (2026-12-10, a fresh-user UX walk: "no way to set your own picture"), the API half of MY PICTURE on
// /profile (apps/web/src/components/MyPicture.tsx). A person's picture is a 16x16 sprite saved by PATCH /me:
//   - only its owner sets it: the session's own row changes, another person's PATCH /me never touches it, there is no
//     route that names someone else (PATCH /users/:id is 404), signed out is 401 and an agent key is 403;
//   - the limits hold, each a 400 that leaves the stored picture as it was: 16 rows of 16, palette letters only, at most
//     4 frames, a sprite has no other field, a photo is refused (PHOTO_AVATARS_OFF), and a string is not an avatar;
//   - what others see: a person sharing a room reads the sprite on the profile; removing it (null) clears it for both.
// Why: the web control is only as safe as this route; these are the rules it leans on, written down in one place.
// How to tell it works: `npm test -w apps/api -- accounts/my-picture` (PGlite in memory).
// What makes it stale: photo avatars returning through the files gate, or the sprite format in packages/shared changing.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { MAX_FRAMES, SPRITE_SIZE, type Me } from "@commons/shared";
import { buildApp } from "../app.js";
import type { Db } from "../db/index.js";
import { testDb } from "../testing/db.js";
import { person, roomWith, type Person } from "../testing/people.js";
import { LoginLimiter } from "./rate-limit.js";
import { PHOTO_AVATARS_OFF } from "./avatar.js";
import { NOT_FOR_AGENTS } from "../agents/auth.js";

let db: Db;
let close: () => Promise<void>;
let app: ReturnType<typeof buildApp>;
beforeAll(async () => {
  ({ db, close } = await testDb());
  app = buildApp({ db, badKeyLimiter: new LoginLimiter(100_000), loginLimiter: new LoginLimiter(100_000) });
  await app.ready();
}, 60_000);
afterAll(async () => {
  await app?.close();
  await close?.();
});

const grid = (ch: string) => Array.from({ length: SPRITE_SIZE }, () => ch.repeat(SPRITE_SIZE));
const SMILE = grid("k").map((row, y) => (y === 8 ? "h".repeat(SPRITE_SIZE) : row));
const avatarOf = async (p: Person) => ((await p.req("GET", "me")).json() as Me).avatar ?? null;

describe("only the owner sets their own picture", () => {
  it("PATCH /me stores the sprite on the signed-in person's row, and on nobody else's", async () => {
    const a = await person(app), b = await person(app);
    const res = await a.req("PATCH", "me", { avatar: { kind: "sprite", rows: SMILE } });
    expect(res.statusCode, res.body).toBe(200);
    expect((res.json() as Me).avatar).toEqual({ kind: "sprite", rows: SMILE });
    expect(await avatarOf(a)).toEqual({ kind: "sprite", rows: SMILE });
    expect(await avatarOf(b)).toBeNull();

    // B's own save changes B alone.
    expect((await b.req("PATCH", "me", { avatar: { kind: "sprite", rows: grid("h") } })).statusCode).toBe(200);
    expect(await avatarOf(a)).toEqual({ kind: "sprite", rows: SMILE });
  });

  it("no route names someone else's picture; signed out is 401; an agent key is 403", async () => {
    const a = await person(app), b = await person(app);
    expect((await a.req("PATCH", "me", { avatar: { kind: "sprite", rows: SMILE } })).statusCode).toBe(200);
    for (const url of [`users/${a.id}`, `users/${a.id}/profile`, `users/${a.id}/avatar`]) {
      const r = await b.req("PATCH", url, { avatar: { kind: "sprite", rows: grid("h") } });
      expect([404, 405], `${url}: ${r.statusCode}`).toContain(r.statusCode);
    }
    // A body can't aim at another id either: unknown fields are the schema's 400.
    const aimed = await b.req("PATCH", "me", { id: a.id, avatar: { kind: "sprite", rows: grid("h") } });
    expect(aimed.statusCode).toBe(400);

    const signedOut = await app.inject({ method: "PATCH", url: "/api/v1/me", headers: { "x-commons": "1" }, payload: { avatar: null } });
    expect(signedOut.statusCode).toBe(401);

    const made = await a.req("POST", "agents", { name: `Picture Bot ${Date.now()}` });
    expect(made.statusCode, made.body).toBe(201);
    const key = made.json().key as string;
    const byAgent = await app.inject({ method: "PATCH", url: "/api/v1/me", headers: { authorization: `Bearer ${key}` }, payload: { avatar: { kind: "sprite", rows: grid("h") } } });
    expect(byAgent.statusCode).toBe(403);
    expect(byAgent.json().error).toBe(NOT_FOR_AGENTS);

    expect(await avatarOf(a)).toEqual({ kind: "sprite", rows: SMILE });
  });
});

describe("size and type limits", () => {
  it("each bad picture is a 400 in words and the stored one stays", async () => {
    const p = await person(app);
    expect((await p.req("PATCH", "me", { avatar: { kind: "sprite", rows: SMILE } })).statusCode).toBe(200);
    const cases: [string, unknown, RegExp][] = [
      ["15 rows", { kind: "sprite", rows: grid("k").slice(1) }, /16/],
      ["17 rows", { kind: "sprite", rows: [...grid("k"), "k".repeat(16)] }, /16/],
      ["a row of 17", { kind: "sprite", rows: grid("k").map((r, i) => (i === 0 ? r + "k" : r)) }, /16/],
      ["a letter not in the palette", { kind: "sprite", rows: grid("!") }, /./],
      ["too many frames", { kind: "sprite", rows: SMILE, frames: Array.from({ length: MAX_FRAMES }, () => SMILE) }, /frames/],
      ["a palette of my own", { kind: "sprite", rows: SMILE, palette: { k: "#ff0000" } }, /palette/],
      ["a photo", { kind: "photo", url: "https://example.com/me.png" }, new RegExp(PHOTO_AVATARS_OFF.slice(0, 20))],
      ["an unknown kind", { kind: "gif", rows: SMILE }, /kind/],
    ];
    for (const [what, avatar, words] of cases) {
      const r = await p.req("PATCH", "me", { avatar });
      expect(r.statusCode, `${what}: ${r.body}`).toBe(400);
      expect(r.json().error, what).toMatch(words);
    }
    // Not an object at all: the schema's 400.
    for (const avatar of ["https://example.com/me.png", 7, [SMILE]]) {
      expect((await p.req("PATCH", "me", { avatar })).statusCode, JSON.stringify(avatar).slice(0, 40)).toBe(400);
    }
    expect(await avatarOf(p)).toEqual({ kind: "sprite", rows: SMILE });
  });
});

describe("what others see", () => {
  it("a roommate reads the sprite on my profile; null removes it for both of us", async () => {
    const a = await person(app), b = await person(app);
    await roomWith(a, [b]);
    expect((await a.req("PATCH", "me", { avatar: { kind: "sprite", rows: SMILE, frames: [grid("h")] } })).statusCode).toBe(200);
    const seen = await b.req("GET", `users/${a.id}/profile`);
    expect(seen.statusCode, seen.body).toBe(200);
    expect(seen.json().avatar).toEqual({ kind: "sprite", rows: SMILE, frames: [grid("h")] });

    expect((await a.req("PATCH", "me", { avatar: null })).statusCode).toBe(200);
    expect(await avatarOf(a)).toBeNull();
    expect((await b.req("GET", `users/${a.id}/profile`)).json().avatar).toBeUndefined();
  });
});
