// What: the profile editor's pure rules (profile-edit.ts): only what changed is sent, the shared validator's sentences
// before the request, the link list's add / remove / move, and how a link is shown (real host, rel, LIVE STREAM).
// How to tell it works: `npm test -w apps/web`.
import { describe, expect, it } from "vitest";
import { LABEL_ADDRESS, LINKS_MAX, LINK_HTTPS, SIGNATURE_LINES, type Me } from "@commons/shared";
import {
  OUTSIDE_LINK_REL, addLink, collapseScheme, draftOf, editLink, finalPatch, joinedLabel, linkErrorTarget, linkListStatus, linkShown,
  moveLink, patchOf, problemOf, removeLink,
} from "./profile-edit";

const me = (over: Partial<Me> = {}): Me => ({
  id: "u1", email: "a@example.com", displayName: "Jason", bio: "Builder.", avatar: null, createdAt: "2026-12-01T12:00:00.000Z",
  profileVisibility: "rooms", links: [{ label: "Site", url: "https://example.com/", kind: "site" }], signature: null, tours: {}, ...over,
});

describe("patchOf: only what changed", () => {
  it("an untouched form sends nothing", () => {
    expect(patchOf(me(), draftOf(me()))).toEqual({});
  });
  it("each field alone", () => {
    const m = me();
    const d = draftOf(m);
    expect(patchOf(m, { ...d, bio: "  Builder.  " })).toEqual({}); // compared trimmed, as stored
    expect(patchOf(m, { ...d, bio: "Maker." })).toEqual({ bio: "Maker." });
    expect(patchOf(m, { ...d, profileVisibility: "everyone" })).toEqual({ profileVisibility: "everyone" });
    expect(patchOf(m, { ...d, signature: "Line one\nLine two" })).toEqual({ signature: "Line one\nLine two" });
    expect(patchOf(m, { ...d, displayName: " Jason " })).toEqual({});
  });
  it("clearing a signature sends null; a stored one unchanged sends nothing", () => {
    const m = me({ signature: "Hi" });
    expect(patchOf(m, { ...draftOf(m), signature: "  " })).toEqual({ signature: null });
    expect(patchOf(m, { ...draftOf(m), signature: "Hi  " })).toEqual({});
  });
  it("links by value and order; a link the server would store the same is no change", () => {
    const m = me({ links: [{ label: "A", url: "https://a.example.com/", kind: "site" }, { label: "B", url: "https://b.example.com/", kind: "social" }] });
    const d = draftOf(m);
    const swapped = moveLink(d, d.links[1].key, -1);
    expect(patchOf(m, swapped).links?.map((l) => l.label)).toEqual(["B", "A"]);
    const recased = editLink(d, d.links[0].key, { url: "https://A.example.com" });
    const p = patchOf(m, recased);
    expect(p.links).toBeDefined();
    expect(problemOf(p)).toBeNull();
    expect(finalPatch(m, p)).toEqual({});
  });
});

describe("problemOf: the API's own sentences before the request", () => {
  it("links and signature through the shared validator", () => {
    const m = me();
    const d = draftOf(m);
    expect(problemOf(patchOf(m, editLink(d, d.links[0].key, { url: "http://example.com" })))).toBe(`Link 1: ${LINK_HTTPS}`);
    expect(problemOf(patchOf(m, { ...d, signature: "a\nb\nc" }))).toBe(SIGNATURE_LINES);
    expect(problemOf(patchOf(m, { ...d, displayName: "  " }))).toBe("Your name can't be empty");
    expect(problemOf({})).toBeNull();
  });
});

describe("the link list", () => {
  it("adds up to the cap, removes, moves within its ends", () => {
    let d = draftOf(me({ links: [] }));
    for (let i = 0; i < LINKS_MAX + 2; i++) d = addLink(d);
    expect(d.links).toHaveLength(LINKS_MAX);
    // Repair 2026-12-02: a new row starts empty (the placeholder shows https://); it was prefilled with "https://".
    expect(d.links[0]).toMatchObject({ url: "", kind: "social", label: "" });
    const [first, second] = d.links;
    expect(moveLink(d, first.key, -1)).toBe(d); // already first
    expect(moveLink(d, d.links[LINKS_MAX - 1].key, 1)).toBe(d); // already last
    expect(moveLink(d, first.key, 1).links.slice(0, 2).map((l) => l.key)).toEqual([second.key, first.key]);
    expect(removeLink(d, first.key).links.map((l) => l.key)).not.toContain(first.key);
  });
});

describe("the editor's typing aids (repair 2026-12-02, review 'person-on-a-phone')", () => {
  it("a scheme pasted after another collapses to the last; anything else is left as typed", () => {
    expect(collapseScheme("https://https://www.twitch.tv/averybench")).toBe("https://www.twitch.tv/averybench");
    expect(collapseScheme("https://https://https://x.example")).toBe("https://x.example");
    expect(collapseScheme("https://http://x.example")).toBe("http://x.example");
    expect(collapseScheme("https://www.twitch.tv/https://x")).toBe("https://www.twitch.tv/https://x");
    expect(collapseScheme("htt")).toBe("htt");
  });
  it("a refusal names its row and field, so the editor can focus it", () => {
    expect(linkErrorTarget("Link 3: give it a label")).toEqual({ index: 2, field: "label" });
    expect(linkErrorTarget("Link 1: labels max out at 40 characters")).toEqual({ index: 0, field: "label" });
    expect(linkErrorTarget("Link 2: Labels can't contain invisible characters")).toEqual({ index: 1, field: "label" });
    expect(linkErrorTarget(`Link 2: ${LABEL_ADDRESS}`)).toEqual({ index: 1, field: "label" });
    expect(linkErrorTarget("Link 4: kind must be one of social, stream, site, other")).toEqual({ index: 3, field: "kind" });
    expect(linkErrorTarget(`Link 1: ${LINK_HTTPS}`)).toEqual({ index: 0, field: "url" });
    expect(linkErrorTarget("You can have at most 8 links")).toBeNull();
  });
  it("the status line after a move, a remove, an add", () => {
    expect(linkListStatus("moved", 0, 8)).toBe("Link moved to 1 of 8");
    expect(linkListStatus("removed", 2, 7)).toBe("Link 3 removed, 7 left");
    expect(linkListStatus("added", 3, 4)).toBe("Link 4 added");
  });
});

describe("how a link is shown", () => {
  it("a stored URL the validator refuses gets no href (review finding 6: a second lock)", () => {
    expect(linkShown({ label: "Bad", url: "javascript:alert(1)", kind: "site" })).toEqual({ label: "Bad", host: "", stream: false });
    expect(linkShown({ label: "Ok", url: "https://example.com/", kind: "site" }).href).toBe("https://example.com/");
  });
  it("label, the real host (punycode kept), LIVE STREAM for a stream, and the rel", () => {
    expect(linkShown({ label: "Stream", url: "https://www.twitch.tv/x", kind: "stream" })).toEqual({ label: "Stream", host: "www.twitch.tv", stream: true, href: "https://www.twitch.tv/x" });
    expect(linkShown({ label: "Apple", url: "https://xn--pple-43d.com/", kind: "site" })).toEqual({ label: "Apple", host: "xn--pple-43d.com", stream: false, href: "https://xn--pple-43d.com/" });
    expect(OUTSIDE_LINK_REL).toBe("noopener noreferrer nofollow ugc");
    expect(joinedLabel("2026-12-01T12:00:00.000Z")).toBe("Joined December 2026");
  });
});
