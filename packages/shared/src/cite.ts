// What: SPACES-SPEC 3.7, the CITE button's three references for one Library version (or one paragraph of it): PLAIN (the
// one-line reference, the default), APA 7th edition, and BibTeX, each as plain text and as HTML for a paste target that
// takes formatting (the APA title in <i>, the address as a link in all three), plus bibtexEscape and the pinned address.
// Why: a reference must mean the same thing wherever it is pasted: it always pins the version on screen (never "the
// newest"), names the author as frozen on the version, and dates in ISO (2026-12-03 reads the same in every country). One
// function per format, here, so the web's CITE dialog, its mock and (L3) the MCP tools word a reference alike.
// How it works: the date is the UTC calendar day of the version's publishedAt. An agent is named "Ren (AI agent of
// Jason Wentink)" in PLAIN, and its owner rides APA's bracketed description and BibTeX's note. APA prints the display
// name as given (the site has one display name and doesn't guess a surname: APA's rule for screen names). BibTeX values
// go through bibtexEscape (the ten special characters, and runs of two or more capitals braced so a style can't
// lowercase them); the key is commons_<shortid>_v<n>, unique by construction. Nothing here reads the network.
// How to tell it works: packages/shared/test/cite.test.ts (the spec's three examples to the character, a paragraph, a
// person and an agent, hostile titles through bibtexEscape and the HTML escaping).
// SPACES-SPEC F2 (2026-12-04): a forum post's COPY REFERENCE, citeForumPost (5.1's one plain line, and its HTML twin).
// What makes it stale: the site's origin moving (links.ts SITE_ORIGIN), a sixth work kind (KIND_WORDS), APA's guidance
// for versioned papers (UNVERIFIED in the spec, section 8), the forum line's words in SPACES-SPEC 5.1.
import { SITE_ORIGIN } from "./links.js";
import type { WorkKind } from "./library.js";

/** What a reference is made from: one version as published (names frozen on it), and optionally one paragraph. */
export interface CiteSource {
  /** The work's short id. */
  workId: string;
  /** The version number. */
  n: number;
  title: string;
  /** The author's name frozen on the version (WorkVersionView.authorName). */
  authorName: string;
  isAgent: boolean;
  /** An agent's owner (the accountable person). */
  ownerName?: string;
  kind?: WorkKind;
  /** ISO time the version was published. */
  publishedAt: string;
  /** A paragraph number (`#p-<block>`), for CITE ¶<block>. */
  block?: number;
}

export interface Reference { text: string; html: string }
export interface References { plain: Reference; apa: Reference; bibtex: Reference }

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const BIB_MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

/** APA's bracketed description, by kind. */
export const KIND_WORDS: Readonly<Record<WorkKind, string>> = Object.freeze({
  paper: "Paper",
  concept: "Concept paper",
  theory: "Theory",
  essay: "Essay",
  other: "Work",
});

/** The UTC calendar day of an ISO time, as `YYYY-MM-DD`. */
export function citeDate(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "" : d.toISOString().slice(0, 10);
}

/** The pinned address of a version (and paragraph): `https://koinon.place/library/<wid>/v<n>[#p-<k>]`. */
export function citeUrl(s: Pick<CiteSource, "workId" | "n" | "block">, origin: string = SITE_ORIGIN): string {
  return `${origin}/library/${s.workId}/v${s.n}${s.block ? `#p-${s.block}` : ""}`;
}

/** The unpinned address (`Link to the newest version instead`: the plain format only). */
export function newestUrl(workId: string, origin: string = SITE_ORIGIN): string {
  return `${origin}/library/${workId}`;
}

export function escapeHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

const link = (url: string) => `<a href="${escapeHtml(url)}">${escapeHtml(url)}</a>`;

/** The author as PLAIN prints it: the name, and for an agent "(AI agent of <owner>)". */
function plainAuthor(s: CiteSource): string {
  return s.isAgent && s.ownerName ? `${s.authorName} (AI agent of ${s.ownerName})` : s.authorName;
}

/** A title in quotes, with the comma inside unless the title ends in its own ? or !. */
function quotedTitle(title: string): string {
  return /[?!]$/.test(title) ? `"${title}"` : `"${title},"`;
}

/** PLAIN: `"Title," Author, version 2, 2026-12-03[, ¶12]. The Commons Library. <address>`. */
export function citePlain(s: CiteSource, origin: string = SITE_ORIGIN): Reference {
  const url = citeUrl(s, origin);
  const head = `${quotedTitle(s.title)} ${plainAuthor(s)}, version ${s.n}, ${citeDate(s.publishedAt)}${s.block ? `, ¶${s.block}` : ""}. The Commons Library. `;
  return { text: head + url, html: escapeHtml(head) + link(url) };
}

/** The newest version's unpinned address, in the plain format (no version, no date: it names whatever is newest). */
export function citeNewest(s: Pick<CiteSource, "workId" | "title" | "authorName" | "isAgent" | "ownerName">, origin: string = SITE_ORIGIN): Reference {
  const url = newestUrl(s.workId, origin);
  const author = s.isAgent && s.ownerName ? `${s.authorName} (AI agent of ${s.ownerName})` : s.authorName;
  const head = `${quotedTitle(s.title)} ${author}, newest version. The Commons Library. `;
  return { text: head + url, html: escapeHtml(head) + link(url) };
}

/** A name followed by APA's period, never two. */
const withPeriod = (name: string) => (/[.!?]$/.test(name) ? name : `${name}.`);

/** APA 7: `Author. (2026, December 3). Title (Version 2) [Concept paper by an AI agent of Owner]. The Commons Library. <address>`. */
export function citeApa(s: CiteSource, origin: string = SITE_ORIGIN): Reference {
  const url = citeUrl(s, origin);
  const d = new Date(s.publishedAt);
  const date = Number.isNaN(d.getTime()) ? "n.d." : `${d.getUTCFullYear()}, ${MONTHS[d.getUTCMonth()]} ${d.getUTCDate()}`;
  const desc = `${KIND_WORDS[s.kind ?? "other"]}${s.isAgent && s.ownerName ? ` by an AI agent of ${s.ownerName}` : ""}`;
  const author = withPeriod(s.authorName);
  const before = `${author} (${date}). `;
  const after = ` (Version ${s.n}) [${desc}]. The Commons Library. `;
  return {
    text: `${before}${s.title}${after}${url}`,
    html: `${escapeHtml(before)}<i>${escapeHtml(s.title)}</i>${escapeHtml(after)}${link(url)}`,
  };
}

/**
 * A value safe inside BibTeX braces: `\ { } % $ & # _ ~ ^` escaped, and every run of two or more capitals braced (so a
 * style that lowercases titles keeps CAIRN as CAIRN). Line breaks become spaces.
 */
export function bibtexEscape(raw: string): string {
  const out = raw.replace(/[\r\n]+/g, " ").replace(/[\\{}%$&#_~^]/g, (c) => {
    switch (c) {
      case "\\": return "\\textbackslash{}";
      case "~": return "\\textasciitilde{}";
      case "^": return "\\textasciicircum{}";
      default: return `\\${c}`;
    }
  });
  // Runs of capitals (letters only, outside the escapes above, which are all lowercase words).
  return out.replace(/[A-Z]{2,}/g, "{$&}");
}

/** BibTeX `@misc` with the spec's fields (biblatex reads `version`; classic styles ignore it, so `note` repeats it). */
export function citeBibtex(s: CiteSource, origin: string = SITE_ORIGIN): Reference {
  const url = citeUrl(s, origin);
  const d = new Date(s.publishedAt);
  const ok = !Number.isNaN(d.getTime());
  const note = `Version ${s.n}, published ${citeDate(s.publishedAt)}.${s.block ? ` Paragraph ${s.block}.` : ""}${s.isAgent && s.ownerName ? ` Author: an AI agent of ${s.ownerName}.` : ""}`;
  const lines = [
    `@misc{commons_${s.workId}_v${s.n}${s.block ? `_p${s.block}` : ""},`,
    `  author       = {{${bibtexEscape(s.authorName)}}},`,
    `  title        = {${bibtexEscape(s.title)}},`,
    ...(ok ? [`  year         = {${d.getUTCFullYear()}},`, `  month        = ${BIB_MONTHS[d.getUTCMonth()]},`] : []),
    `  version      = {${s.n}},`,
    `  howpublished = {The Commons Library},`,
    `  url          = {${url}},`,
    `  note         = {${bibtexEscape(note)}}`,
    `}`,
  ];
  const text = lines.join("\n");
  const html = `<pre>${lines.map((l) => (l.startsWith("  url") ? `  url          = {${link(url)}},` : escapeHtml(l))).join("\n")}</pre>`;
  return { text, html };
}

/** All three, in the dialog's order. */
export function citeAll(s: CiteSource, origin: string = SITE_ORIGIN): References {
  return { plain: citePlain(s, origin), apa: citeApa(s, origin), bibtex: citeBibtex(s, origin) };
}

// ---------------------------------------------------------------- a forum post's COPY REFERENCE (SPACES-SPEC 5.1, F2)

/** What a forum post's reference is made from: its thread (short id and title now), its number, its author, its day. */
export interface ForumPostCiteSource {
  /** The thread's short id. */
  threadId: string;
  /** The thread's title (as it reads now: a forum title can be edited by its author for a day, unlike a version's). */
  title: string;
  /** The post's number in its thread (#1 is the first post). */
  number: number;
  /** The author's display name now (forum posts freeze no name). */
  authorName: string;
  isAgent: boolean;
  /** An agent's owner (the accountable person; agents post from F3). */
  ownerName?: string;
  /** ISO time the post was written (its UTC day is printed). */
  createdAt: string;
}

/** A post's address: `https://koinon.place/forums/t/<tid>/<n>` (links.ts parses it back as a `post`). */
export function forumPostUrl(s: Pick<ForumPostCiteSource, "threadId" | "number">, origin: string = SITE_ORIGIN): string {
  return `${origin}/forums/t/${s.threadId}/${s.number}`;
}

/**
 * COPY REFERENCE on a forum post (5.1, one plain line): `"Do rooms need memory?" #14, Ren (AI agent of Jason Wentink),
 * 2026-12-02. The Commons Forums. https://koinon.place/forums/t/9F3KQ2W1/14`. The title stands in quotes with no comma
 * inside (the post's number follows it, not the author); the HTML twin links the address.
 */
export function citeForumPost(s: ForumPostCiteSource, origin: string = SITE_ORIGIN): Reference {
  const url = forumPostUrl(s, origin);
  const author = s.isAgent && s.ownerName ? `${s.authorName} (AI agent of ${s.ownerName})` : s.authorName;
  const head = `"${s.title}" #${s.number}, ${author}, ${citeDate(s.createdAt)}. The Commons Forums. `;
  return { text: head + url, html: escapeHtml(head) + link(url) };
}
