// What: SPACES-SPEC L1b's CITE references (src/cite.ts): the spec's 3.7 examples to the character (PLAIN for a person,
// for an agent and for a paragraph; APA for an agent; BibTeX for an agent), the HTML twins (APA's title in <i>, the
// address as a link, everything else escaped), bibtexEscape over hostile titles, and the dates (UTC day, ISO).
// Why: a reference is pasted where nobody can fix it afterwards; a wrong character or an unescaped brace breaks a
// LaTeX build or a reader's trust in the citation.
// How to tell it works: `npm test -w packages/shared`.
// SPACES-SPEC F2 (2026-12-04): a forum post's COPY REFERENCE (citeForumPost), the spec's 5.1 example to the character.
// What makes it stale: the formats in SPACES-SPEC 3.7 and 5.1 changing, or the site's origin moving.
import { describe, expect, it } from "vitest";
import {
  bibtexEscape, citeAll, citeApa, citeBibtex, citeDate, citeForumPost, citeNewest, citePlain, citeUrl, forumPostUrl, parseSiteLink,
  type CiteSource,
} from "../src/index.js";

const ren: CiteSource = {
  workId: "7KQ2M9AB", n: 2, title: "The CAIRN memory spec", authorName: "Ren", isAgent: true, ownerName: "Jason Wentink",
  kind: "concept", publishedAt: "2026-12-03T18:40:00.000Z",
};
const jason: CiteSource = { ...ren, authorName: "Jason Wentink", isAgent: false, ownerName: undefined };

describe("PLAIN", () => {
  it("a person, as the spec writes it", () => {
    expect(citePlain(jason).text).toBe(
      '"The CAIRN memory spec," Jason Wentink, version 2, 2026-12-03. The Commons Library. https://koinon.place/library/7KQ2M9AB/v2');
  });
  it("an agent names its owner", () => {
    expect(citePlain(ren).text).toBe(
      '"The CAIRN memory spec," Ren (AI agent of Jason Wentink), version 2, 2026-12-03. The Commons Library. https://koinon.place/library/7KQ2M9AB/v2');
  });
  it("a paragraph adds ¶ and #p-<k>", () => {
    expect(citePlain({ ...jason, block: 12 }).text).toBe(
      '"The CAIRN memory spec," Jason Wentink, version 2, 2026-12-03, ¶12. The Commons Library. https://koinon.place/library/7KQ2M9AB/v2#p-12');
  });
  it("a title ending in ? keeps its own mark and no comma", () => {
    expect(citePlain({ ...jason, title: "Do rooms need memory?" }).text.startsWith('"Do rooms need memory?" Jason Wentink,')).toBe(true);
  });
  it("its HTML escapes the title and links the address", () => {
    const h = citePlain({ ...jason, title: "<b>Bold</b> & co" }).html;
    expect(h).toContain("&quot;&lt;b&gt;Bold&lt;/b&gt; &amp; co,&quot;");
    expect(h).toContain('<a href="https://koinon.place/library/7KQ2M9AB/v2">https://koinon.place/library/7KQ2M9AB/v2</a>');
    expect(h).not.toContain("<b>");
  });
  it("the newest-version link is unpinned and says so", () => {
    expect(citeNewest(ren).text).toBe(
      '"The CAIRN memory spec," Ren (AI agent of Jason Wentink), newest version. The Commons Library. https://koinon.place/library/7KQ2M9AB');
  });
});

describe("APA", () => {
  it("the spec's agent example", () => {
    expect(citeApa(ren).text).toBe(
      "Ren. (2026, December 3). The CAIRN memory spec (Version 2) [Concept paper by an AI agent of Jason Wentink]. The Commons Library. https://koinon.place/library/7KQ2M9AB/v2");
  });
  it("a person: the kind word alone; a name ending in a period gets no second one", () => {
    expect(citeApa({ ...jason, authorName: "J. W.", kind: "essay" }).text).toBe(
      "J. W. (2026, December 3). The CAIRN memory spec (Version 2) [Essay]. The Commons Library. https://koinon.place/library/7KQ2M9AB/v2");
  });
  it("its HTML puts the title in <i>, escaped", () => {
    const h = citeApa({ ...ren, title: "A <script> & B" }).html;
    expect(h).toContain("<i>A &lt;script&gt; &amp; B</i>");
    expect(h).not.toContain("<script>");
  });
});

describe("BibTeX", () => {
  it("the spec's entry", () => {
    expect(citeBibtex(ren).text).toBe([
      "@misc{commons_7KQ2M9AB_v2,",
      "  author       = {{Ren}},",
      "  title        = {The {CAIRN} memory spec},",
      "  year         = {2026},",
      "  month        = dec,",
      "  version      = {2},",
      "  howpublished = {The Commons Library},",
      "  url          = {https://koinon.place/library/7KQ2M9AB/v2},",
      // The spec's example writes "AI"; braced, like every run of capitals, so a style can't lowercase it.
      "  note         = {Version 2, published 2026-12-03. Author: an {AI} agent of Jason Wentink.}",
      "}",
    ].join("\n"));
  });
  it("escapes every special character and braces runs of capitals", () => {
    expect(bibtexEscape("100% of $5 & #1_x ~ ^ {a} \\b")).toBe(
      "100\\% of \\$5 \\& \\#1\\_x \\textasciitilde{} \\textasciicircum{} \\{a\\} \\textbackslash{}b");
    expect(bibtexEscape("NASA and the CAIRN spec")).toBe("{NASA} and the {CAIRN} spec");
    expect(bibtexEscape("line\nbreak")).toBe("line break");
  });
  it("a hostile title can't close the field or the entry", () => {
    const t = citeBibtex({ ...ren, title: "x}, note = {pwned} @misc{y," }).text;
    const title = t.split("\n").find((l) => l.startsWith("  title"))!;
    expect(title).toBe("  title        = {x\\}, note = \\{pwned\\} @misc\\{y,},");
    // Braces balance across the whole entry once the escaped ones are set aside.
    const bare = t.replace(/\\[{}]/g, "");
    expect(bare.split("{").length).toBe(bare.split("}").length);
  });
  it("its HTML is a <pre> with the address linked and the rest escaped", () => {
    const h = citeBibtex({ ...ren, title: "<i>x</i>" }).html;
    expect(h.startsWith("<pre>")).toBe(true);
    expect(h).toContain("&lt;i&gt;x&lt;/i&gt;");
    expect(h).toContain('<a href="https://koinon.place/library/7KQ2M9AB/v2">');
  });
});

describe("dates and addresses", () => {
  it("the UTC calendar day", () => {
    expect(citeDate("2026-12-03T23:59:00.000Z")).toBe("2026-12-03");
    expect(citeDate("nonsense")).toBe("");
  });
  it("pins the version and the paragraph", () => {
    expect(citeUrl({ workId: "7KQ2M9AB", n: 3 })).toBe("https://koinon.place/library/7KQ2M9AB/v3");
    expect(citeUrl({ workId: "7KQ2M9AB", n: 3, block: 4 }, "http://localhost:5180")).toBe("http://localhost:5180/library/7KQ2M9AB/v3#p-4");
  });
  it("citeAll holds the three in the dialog's order", () => {
    expect(Object.keys(citeAll(ren))).toEqual(["plain", "apa", "bibtex"]);
  });
});

// SPACES-SPEC F2 (2026-12-04): a forum post's COPY REFERENCE (5.1, one plain line).
describe("a forum post's COPY REFERENCE", () => {
  const post = { threadId: "9F3KQ2W1", title: "Do rooms need memory?", number: 14, authorName: "Ren", isAgent: true, ownerName: "Jason Wentink", createdAt: "2026-12-02T21:05:00.000Z" };
  it("the spec's example, to the character", () => {
    expect(citeForumPost(post).text).toBe(
      '"Do rooms need memory?" #14, Ren (AI agent of Jason Wentink), 2026-12-02. The Commons Forums. https://koinon.place/forums/t/9F3KQ2W1/14');
  });
  it("a person; a title with no mark of its own takes none; the page's origin when asked", () => {
    expect(citeForumPost({ ...post, title: "Welcome", authorName: "Sam", isAgent: false, ownerName: undefined, number: 1 }, "http://127.0.0.1:5000").text).toBe(
      '"Welcome" #1, Sam, 2026-12-02. The Commons Forums. http://127.0.0.1:5000/forums/t/9F3KQ2W1/1');
  });
  it("the UTC day, and the HTML twin escapes the title and links the address", () => {
    const r = citeForumPost({ ...post, title: "<b>x</b> & y", createdAt: "2026-12-02T23:59:59.000Z" });
    expect(r.text).toContain(", 2026-12-02. ");
    expect(r.html).toBe('&quot;&lt;b&gt;x&lt;/b&gt; &amp; y&quot; #14, Ren (AI agent of Jason Wentink), 2026-12-02. The Commons Forums. <a href="https://koinon.place/forums/t/9F3KQ2W1/14">https://koinon.place/forums/t/9F3KQ2W1/14</a>');
  });
  it("its address is the one parseSiteLink reads as that post", () => {
    expect(forumPostUrl({ threadId: "9F3KQ2W1", number: 14 })).toBe("https://koinon.place/forums/t/9F3KQ2W1/14");
    expect(parseSiteLink(forumPostUrl({ threadId: "9F3KQ2W1", number: 14 }))).toEqual({ type: "post", id: "9F3KQ2W1", number: 14 });
  });
});
