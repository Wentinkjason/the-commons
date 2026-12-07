// What: unit tests for finding web addresses in message text (linkify.ts).
// Why: test crew run 3, UX 7: addresses were dead text, including the invite link the app tells you to send.
// How to tell it works: `npm test -w apps/web` passes.
// What makes it stale: linkify.ts changes its rule.
import { describe, expect, it } from "vitest";
import { linkPieces } from "./linkify";

describe("linkPieces", () => {
  it("finds http and https addresses and leaves sentence punctuation as text", () => {
    expect(linkPieces("see https://example.com/a?b=1. ok")).toEqual([
      { text: "see " }, { text: "https://example.com/a?b=1", href: "https://example.com/a?b=1" }, { text: ". ok" },
    ]);
    expect(linkPieces("(http://x.test/wiki/A_(b)) and more").map((p) => p.href).filter(Boolean)).toEqual(["http://x.test/wiki/A_(b)"]);
  });

  it("an address on this site is an in-app path", () => {
    const p = linkPieces("join https://commons.test/invite/abc123!", "https://commons.test");
    expect(p[1]).toEqual({ text: "https://commons.test/invite/abc123", href: "https://commons.test/invite/abc123", inApp: "/invite/abc123" });
    expect(p[2]).toEqual({ text: "!" });
  });

  it("review M-11: an address on this site whose path starts // or /\\ is never an in-app path (it would leave the site)", () => {
    for (const url of ["https://commons.test//evil.example/x", "https://commons.test/%2F%2Fevil.example", "https://commons.test/\\evil.example"]) {
      const p = linkPieces(`see ${url}`, "https://commons.test");
      const link = p.find((x) => x.href)!;
      expect(link.inApp, url).toBeUndefined();
      expect(link.href).toBe(url);
    }
  });

  it("no address, other schemes and a bare scheme stay text", () => {
    expect(linkPieces("plain words")).toEqual([{ text: "plain words" }]);
    expect(linkPieces("javascript:alert(1) ftp://x")).toEqual([{ text: "javascript:alert(1) ftp://x" }]);
    expect(linkPieces("https:// alone")).toEqual([{ text: "https:// alone" }]);
  });
});
