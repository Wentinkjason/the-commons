// Who is in a doc, as the page shows it (live/doc-peers.ts): PHASE3-SPEC D3's "a remote state claiming another name and
// a CSS colour is drawn with the real name and a derived colour" and "a malformed cursor throws nothing".
import { describe, expect, it } from "vitest";
import type { DocPeer, RoomMember } from "@commons/shared";
import { agoWords, changedWords, colorOf, peersShown } from "./doc-peers";

const member = (id: string, name: string, type: "user" | "agent" = "user") => ({ type, id, name, isAgent: type === "agent" }) as unknown as RoomMember;
const members = [member("u1", "Avery"), member("u2", "Blake"), member("a1", "Helper", "agent")];

describe("doc peers", () => {
  it("a peer claiming another name and a CSS colour is shown with the member list's name and a colour made from its id", () => {
    const hostile = {
      actor: { type: "user", id: "u2", name: "Admin", color: "red; background:url(https://evil.example)" },
      socket: "s9",
      cursor: null,
      user: { name: "Admin", color: "url(javascript:alert(1))" },
    } as unknown as DocPeer;
    const [p] = peersShown([hostile], members, "u1", () => null);
    expect(p.name).toBe("Blake");
    expect(p.color).toBe(colorOf("u2"));
    expect(p.color).toMatch(/^hsl\(\d{1,3} 70% 45%\)$/);
  });

  it("one entry per person, my other tab named as such, a stranger as Someone, a malformed peer skipped, a line reader that fails is not fatal", () => {
    const peers = [
      { actor: { type: "user", id: "u2" }, socket: "s1", cursor: null },
      { actor: { type: "user", id: "u2" }, socket: "s2", cursor: null },
      { actor: { type: "user", id: "u1" }, socket: "s3", cursor: null },
      { actor: { type: "user", id: "gone" }, socket: "s4", cursor: null },
      { actor: null, socket: "s5", cursor: null },
      {} as DocPeer,
    ] as unknown as DocPeer[];
    const shown = peersShown(peers, members, "u1", (p) => (p.socket === "s2" ? 4 : null));
    expect(shown.map((p) => [p.name, p.line])).toEqual([["Blake", 4], ["Someone", null], ["You, in another tab", null]]);
  });

  it("a doc row's last change in words", () => {
    const now = Date.parse("2026-12-03T12:00:00Z");
    const by = (id: string, name: string, type: "user" | "agent" = "user") => ({ type, id, name, isAgent: type === "agent" });
    expect(changedWords({ version: 1, createdBy: by("u1", "Old name"), updatedBy: by("u1", "Old name"), updatedAt: "2026-12-03T11:59:50Z" }, members, now)).toBe("Made by Avery just now");
    expect(changedWords({ version: 7, createdBy: by("u1", "A"), updatedBy: by("a1", "Helper", "agent"), updatedAt: "2026-12-03T11:55:00Z" }, members, now)).toBe("Changed by Helper (agent) 5 minutes ago");
    expect(agoWords("2026-12-02T10:00:00Z", now)).toBe("yesterday");
    expect(agoWords("not a date", now)).toBe("");
  });
});
