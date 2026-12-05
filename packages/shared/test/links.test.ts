// What: SPACES-SPEC 5.1's parseSiteLink (src/links.ts): every linkable address on both origins (the site's and the
// page's own), the forgiving parts (short id case and Crockford letters, a trailing slash, a query), the #parts read only
// where an address has one, and everything that must stay a plain outside link (another host, a look-alike, another
// scheme, credentials in the URL, a malformed id, a page that isn't a thing). siteLinkUrl is its inverse.
// Why: the web's chips, the resolver and later the cited-by extraction all read links through this one function; a
// look-alike host read as ours would draw someone else's page as one of our chips.
// How to tell it works: `npm test -w packages/shared`.
// What makes it stale: a new address (a space's checklist step 4), SITE_ORIGIN moving.
import { describe, expect, it } from "vitest";
import { SITE_ORIGIN, linkIdOk, parseSiteLink, siteLinkUrl, siteLinksIn, type SiteLink } from "../src/index.js";

const U = "11111111-2222-4333-8444-555555555555";
const R = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
const LOCAL = "http://localhost:5180";

describe("parseSiteLink", () => {
  it("reads every kind of address on the site's origin", () => {
    const cases: [string, SiteLink][] = [
      [`/u/${U}`, { type: "person", id: U }],
      [`/agent/${U}`, { type: "agent", id: U }],
      [`/r/${R}`, { type: "room", id: R }],
      [`/r/${R}/card/${U}`, { type: "card", id: U, room: R }],
      [`/r/${R}/docs/${U}`, { type: "doc", id: U, room: R }],
      ["/library/7KQ2M9AB", { type: "work", id: "7KQ2M9AB" }],
      ["/library/7KQ2M9AB/v2", { type: "work", id: "7KQ2M9AB", version: 2 }],
      ["/library/7KQ2M9AB/v2#p-12", { type: "work", id: "7KQ2M9AB", version: 2, block: 12 }],
      ["/forums/t/9F3KQ2W1", { type: "thread", id: "9F3KQ2W1" }],
      ["/forums/t/9F3KQ2W1/14", { type: "post", id: "9F3KQ2W1", number: 14 }],
      ["/tabletop/ABCDEFGH", { type: "table", id: "ABCDEFGH" }],
      ["/games/m/ABCDEFGH", { type: "match", id: "ABCDEFGH" }],
      ["/games/m/ABCDEFGH#move-23", { type: "match", id: "ABCDEFGH", move: 23 }],
    ];
    for (const [path, want] of cases) {
      expect(parseSiteLink(`${SITE_ORIGIN}${path}`), path).toEqual(want);
      expect(parseSiteLink(siteLinkUrl(want)), `round trip ${path}`).toEqual(want);
    }
  });

  it("the page's own origin counts too, and only the origins given", () => {
    expect(parseSiteLink(`${LOCAL}/library/7KQ2M9AB/v1`, [LOCAL])).toEqual({ type: "work", id: "7KQ2M9AB", version: 1 });
    expect(parseSiteLink(`${LOCAL}/library/7KQ2M9AB/v1`)).toBeNull();
    expect(parseSiteLink("https://KOINON.PLACE/library/7KQ2M9AB")).toEqual({ type: "work", id: "7KQ2M9AB" });
    expect(parseSiteLink("https://koinon.place:443/library/7KQ2M9AB")).toEqual({ type: "work", id: "7KQ2M9AB" });
  });

  it("forgives a short id's case, Crockford's letters and hyphens, a trailing slash and a query; lowercases uuids", () => {
    expect(parseSiteLink(`${SITE_ORIGIN}/library/7kq2-m9ab/v3/?utm=x`)).toEqual({ type: "work", id: "7KQ2M9AB", version: 3 });
    expect(parseSiteLink(`${SITE_ORIGIN}/library/7KQ2M9AO`)).toEqual({ type: "work", id: "7KQ2M9A0" });
    expect(parseSiteLink(`${SITE_ORIGIN}/u/${U.toUpperCase()}`)).toEqual({ type: "person", id: U });
  });

  it("reads a #part only where the address has one", () => {
    expect(parseSiteLink(`${SITE_ORIGIN}/library/7KQ2M9AB#p-3`)).toEqual({ type: "work", id: "7KQ2M9AB" });
    expect(parseSiteLink(`${SITE_ORIGIN}/library/7KQ2M9AB/v2#p-0`)).toEqual({ type: "work", id: "7KQ2M9AB", version: 2 });
    expect(parseSiteLink(`${SITE_ORIGIN}/library/7KQ2M9AB/v2#notes`)).toEqual({ type: "work", id: "7KQ2M9AB", version: 2 });
    expect(parseSiteLink(`${SITE_ORIGIN}/u/${U}#p-3`)).toEqual({ type: "person", id: U });
  });

  it("leaves everything else alone", () => {
    for (const url of [
      `https://koinon.place.evil.example/library/7KQ2M9AB`,
      `https://evil.example/library/7KQ2M9AB?u=https://koinon.place`,
      `https://user:pw@koinon.place/library/7KQ2M9AB`,
      `ftp://koinon.place/library/7KQ2M9AB`,
      `javascript:alert(1)//koinon.place/library/7KQ2M9AB`,
      `${SITE_ORIGIN}/library`,
      `${SITE_ORIGIN}/library/tag/memory`,
      `${SITE_ORIGIN}/library/7KQ2M9AB/v0`,
      `${SITE_ORIGIN}/library/7KQ2M9AB/v2/changes`,
      `${SITE_ORIGIN}/library/7KQ2M9AU`,
      `${SITE_ORIGIN}/u/not-a-uuid`,
      `${SITE_ORIGIN}/u/${U}/extra`,
      `${SITE_ORIGIN}/r/${R}/board`,
      `${SITE_ORIGIN}/r/${R}/card/nope`,
      `${SITE_ORIGIN}/forums/t/9F3KQ2W1/0`,
      `${SITE_ORIGIN}/forums/t/9F3KQ2W1/x`,
      `${SITE_ORIGIN}/games/m`,
      `${SITE_ORIGIN}/%E0%A4%A`,
      `${SITE_ORIGIN}/`,
      "not a url",
      "",
    ]) expect(parseSiteLink(url), url).toBeNull();
  });

  it("linkIdOk tells a uuid kind from a short-id kind", () => {
    expect(linkIdOk("work", "7KQ2M9AB")).toBe(true);
    expect(linkIdOk("work", U)).toBe(false);
    expect(linkIdOk("doc", U)).toBe(true);
    expect(linkIdOk("doc", "7KQ2M9AB")).toBe(false);
    expect(linkIdOk("person", 5)).toBe(false);
  });
});

// SPACES-SPEC F1 (2026-12-04): siteLinksIn, 5.3's extraction (a forum post's body, on create and edit).
describe("siteLinksIn", () => {
  it("finds the site's links in running text and Markdown, each once, in order, without the punctuation after them", () => {
    const text = [
      `See [the spec](${SITE_ORIGIN}/library/7KQ2M9AB/v2#p-12), then ${SITE_ORIGIN}/forums/t/ABCDEFGH/3.`,
      `Also <${SITE_ORIGIN}/library/7KQ2M9AB/v2#p-12> again (${SITE_ORIGIN}/u/${U}), and ${LOCAL}/r/${R}!`,
      `Not ours: https://example.com/library/7KQ2M9AB, https://koinon.place.evil.example/u/${U}, ${SITE_ORIGIN}/u/nope.`,
      `A thread: ${SITE_ORIGIN}/forums/t/abcd-efgh?x=1; and ${SITE_ORIGIN}/games/m/ZZZZZZZZ#move-3,`,
    ].join(" ");
    expect(siteLinksIn(text, [LOCAL])).toEqual([
      { type: "work", id: "7KQ2M9AB", version: 2, block: 12 },
      { type: "post", id: "ABCDEFGH", number: 3 },
      { type: "person", id: U },
      { type: "room", id: R },
      { type: "thread", id: "ABCDEFGH" },
      { type: "match", id: "ZZZZZZZZ", move: 3 },
    ]);
    expect(siteLinksIn(text)).not.toContainEqual({ type: "room", id: R }); // the page's own origin only when given
  });

  it("drops a closing parenthesis the address didn't open, stops at `max`, and takes nothing from empty or odd input", () => {
    expect(siteLinksIn(`(${SITE_ORIGIN}/library/7KQ2M9AB)`)).toEqual([{ type: "work", id: "7KQ2M9AB" }]);
    const many = Array.from({ length: 5 }, (_, i) => `${SITE_ORIGIN}/forums/t/ABCDEFGH/${i + 1}`).join(" ");
    expect(siteLinksIn(many, [], 3)).toHaveLength(3);
    expect(siteLinksIn("")).toEqual([]);
    expect(siteLinksIn(undefined as unknown as string)).toEqual([]);
  });
});
