// What: parseAvatar (accounts/avatar.ts) hands out a stored avatar only in a shape the web can draw: a sprite that passes
// the same validateSprite the write uses, or a photo with a URL; anything else stored reads as no avatar.
// Why: outside review 2026-12-02, M24. parseAvatar returned whatever JSON the column held, so a sprite of the wrong
// shape (written by hand, or by an older rule) reached every viewer and threw in their browser while it was drawn.
// How to tell it works: `npm test -w apps/api`; on the code before, each wrong shape comes back as stored (4 fail).
// What makes it stale: the Avatar union in packages/shared changing, or uploads bringing photos back (then the photo
// case needs the host rule too).
import { describe, expect, it } from "vitest";
import { parseAvatar, sharedAvatar } from "./avatar.js";

const rows = Array.from({ length: 16 }, () => ".".repeat(16));

describe("M24: a stored avatar is handed out only in a shape that draws", () => {
  it("a sprite whose rows aren't 16 strings of 16 is no avatar", () => {
    expect(parseAvatar(JSON.stringify({ kind: "sprite", rows: "not a list" }))).toBeNull();
    expect(parseAvatar(JSON.stringify({ kind: "sprite" }))).toBeNull();
    expect(parseAvatar(JSON.stringify({ kind: "sprite", rows: [1, 2, 3] }))).toBeNull();
    expect(sharedAvatar(JSON.stringify({ kind: "sprite", rows: { a: 1 } }))).toBeNull();
  });

  it("an unknown kind, or a photo with no URL, is no avatar", () => {
    expect(parseAvatar(JSON.stringify({ kind: "banner", rows }))).toBeNull();
    expect(parseAvatar(JSON.stringify({ kind: "photo" }))).toBeNull();
    expect(parseAvatar(JSON.stringify({ rows }))).toBeNull();
  });

  it("a good sprite (with or without frames), an old photo row and a JSON photo still read as before", () => {
    expect(parseAvatar(JSON.stringify({ kind: "sprite", rows }))).toEqual({ kind: "sprite", rows });
    expect(parseAvatar(JSON.stringify({ kind: "sprite", rows, frames: [rows] }))).toEqual({ kind: "sprite", rows, frames: [rows] });
    expect(parseAvatar("https://example.org/me.png")).toEqual({ kind: "photo", url: "https://example.org/me.png" });
    expect(parseAvatar(JSON.stringify({ kind: "photo", url: "https://example.org/me.png" }))).toEqual({ kind: "photo", url: "https://example.org/me.png" });
    expect(parseAvatar(null)).toBeNull();
    expect(parseAvatar("{not json")).toBeNull();
  });
});
