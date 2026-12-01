import { describe, it, expect } from "vitest";
import { SAMPLE_SPRITES } from "@commons/shared";
import { parseAvatar, serializeAvatar } from "./avatar.js";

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
});
