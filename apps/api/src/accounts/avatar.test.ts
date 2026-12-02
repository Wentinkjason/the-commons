// What: avatar storage (avatar.ts) -- what PATCH /me stores is exactly what was sent, or a 400; never a silent drop.
// Why: test crew run 1, bug 15 (docs/testlab/2026-12-01-run1.json): sprite frames and a palette were answered 200 and
// thrown away, and invalid frames were never reported.
// Works when: these pass. Stale when: the Avatar union or the sprite format in packages/shared changes.
import { afterAll, beforeAll, describe, it, expect } from "vitest";
import { blankRows, SAMPLE_SPRITES } from "@commons/shared";
import { parseAvatar, serializeAvatar } from "./avatar.js";
import { buildApp } from "../app.js";
import type { Db } from "../db/index.js";
import { testDb } from "../testing/db.js";
import { person } from "../testing/people.js";

describe("avatar storage", () => {
  it("round-trips a sprite", () => {
    const rows = [...SAMPLE_SPRITES.ren];
    const s = serializeAvatar({ kind: "sprite", rows });
    expect(s.ok).toBe(true);
    if (s.ok) expect(parseAvatar(s.value)).toEqual({ kind: "sprite", rows });
  });
  it("rejects a bad sprite and a non-https photo", () => {
    expect(serializeAvatar({ kind: "sprite", rows: ["x"] }).ok).toBe(false);
    expect(serializeAvatar({ kind: "photo", url: "javascript:alert(1)" }).ok).toBe(false);
  });
  it("reads an old plain-url row as a photo, and null as null", () => {
    expect(parseAvatar("https://example.com/a.png")).toEqual({ kind: "photo", url: "https://example.com/a.png" });
    expect(parseAvatar(null)).toBeNull();
  });
  it("bug 15: keeps valid frames; refuses bad frames, a palette and any other extra field", () => {
    const rows = "k".repeat(16);
    const grid = Array.from({ length: 16 }, () => rows);
    const withFrames = serializeAvatar({ kind: "sprite", rows: grid, frames: [blankRows()] });
    expect(withFrames.ok && parseAvatar(withFrames.value)).toEqual({ kind: "sprite", rows: grid, frames: [blankRows()] });
    for (const bad of [
      { kind: "sprite", rows: grid, frames: "nope" },
      { kind: "sprite", rows: grid, frames: [["x"]] },
      { kind: "sprite", rows: grid, frames: [grid, grid, grid, grid] }, // 5 in total, max 4
      { kind: "sprite", rows: grid, palette: { k: "#ff0000" } },
      { kind: "sprite", rows: grid, frames: [grid], palette: { k: "#ff0000" } },
      { kind: "photo", url: "https://example.com/a.png", rows: grid },
      [grid],
    ]) {
      const r = serializeAvatar(bad);
      expect(r.ok, JSON.stringify(bad).slice(0, 80)).toBe(false);
    }
    const pal = serializeAvatar({ kind: "sprite", rows: grid, palette: { k: "#ff0000" } });
    expect(!pal.ok && pal.error).toMatch(/palette/);
  });
});

describe("bug 15 over HTTP: PATCH /me with a sprite", () => {
  let db: Db;
  let close: () => Promise<void>;
  let app: ReturnType<typeof buildApp>;
  beforeAll(async () => {
    ({ db, close } = await testDb());
    app = buildApp({ db });
  }, 60_000);
  afterAll(async () => {
    await app?.close();
    await close?.();
  });

  it("frames are stored and returned; frames \"nope\" or a palette is 400 and the stored avatar is unchanged", async () => {
    const p = await person(app);
    const grid = Array.from({ length: 16 }, () => "k".repeat(16));
    const ok = await p.req("PATCH", "me", { avatar: { kind: "sprite", rows: grid, frames: [grid] } });
    expect(ok.statusCode).toBe(200);
    expect(ok.json().avatar).toEqual({ kind: "sprite", rows: grid, frames: [grid] });
    expect((await p.req("GET", "me")).json().avatar).toEqual({ kind: "sprite", rows: grid, frames: [grid] });

    for (const avatar of [
      { kind: "sprite", rows: grid, frames: [grid], palette: { k: "#ff0000" } },
      { kind: "sprite", rows: grid, frames: "nope" },
    ]) {
      const res = await p.req("PATCH", "me", { avatar });
      expect(res.statusCode).toBe(400);
      expect(Object.keys(res.json())).toEqual(["error"]);
    }
    expect((await p.req("GET", "me")).json().avatar).toEqual({ kind: "sprite", rows: grid, frames: [grid] });
  });
});
