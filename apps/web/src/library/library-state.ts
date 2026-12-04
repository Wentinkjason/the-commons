// What: SPACES-SPEC L1b's pure rules for the Library's pages: the version in an address (`v2`), the words a version page
// prints (the version line, the "newer version" bar, the newest line, each tombstone exactly as 3.6 says), the publish
// dialog's sentence (3.2), the tags field, a work's stage words, a chip's words (3.7 / 5.2), where a byline links (the
// author's LIBRARY tab, 3.3), and the CITE source of a version.
// Why: the sentences are the spec's own; a test can hold them without a browser, and the pages, the chips and the mock
// all read them from here.
// How it works: every date is the UTC calendar day (the day a citation prints, cite.ts citeDate), written "Dec 3, 2026".
// How to tell it works: library/library-state.test.ts.
// What makes it stale: 3.6's tombstone words changing, L2 (reviews on the version line: "3 reviews by people"), L4 (the
// bar's WHAT CHANGED link).
import {
  LIBRARY_LIMITS, LICENCE_LABELS, REMOVE_CATEGORY_LABELS, TAG_RULE,
  type CiteSource, type LinkResolution, type WorkAuthor, type WorkStage, type WorkVersionSummary, type WorkVersionView,
} from "@commons/shared";

const DATE = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
const DAY = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", timeZone: "UTC" });

/** "Dec 3, 2026" (the UTC day). */
export function dateWords(iso: string | undefined): string {
  if (!iso) return "";
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "" : DATE.format(d);
}
/** "Dec 3" (the UTC day), for the newer-version bar. */
export function dayWords(iso: string | undefined): string {
  if (!iso) return "";
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "" : DAY.format(d);
}

/** `v2` from an address as a version number, or null (anything else is the not-found page). */
export function versionParam(raw: string | undefined): number | null {
  const m = /^v([1-9]\d{0,5})$/.exec(raw ?? "");
  return m ? Number(m[1]) : null;
}

/** `Version 2 of 3 · published Dec 3, 2026 · Licence: CC BY 4.0`. */
export function versionLine(v: WorkVersionView): string {
  const parts = [`Version ${v.n} of ${v.newest}`];
  if (v.publishedAt) parts.push(`published ${dateWords(v.publishedAt)}`);
  if (v.licence) parts.push(`Licence: ${LICENCE_LABELS[v.licence]}`);
  return parts.join(" · ");
}

/** What a tombstone says (3.6), or null for a live version. */
export function tombstoneLine(v: WorkVersionView): string | null {
  if (v.status === "withdrawn") return `Withdrawn by the author on ${dateWords(v.withdrawnAt)}.`;
  if (v.status === "removed") {
    if (!v.removed?.category) return "Removed by the site's moderators.";
    return `Removed by the site's moderators (${REMOVE_CATEGORY_LABELS[v.removed.category]}) on ${dateWords(v.removed.at)}.`;
  }
  if (v.status === "erased") return "This work was removed.";
  return null;
}

/** `This is version 2. Version 3 was published Dec 9.` when a newer version the reader may read exists. */
export function newerBar(v: WorkVersionView, versions: readonly WorkVersionSummary[]): { text: string; n: number } | null {
  if (!v.newestLive || v.newestLive <= v.n) return null;
  const newer = versions.find((x) => x.n === v.newestLive);
  const when = newer?.publishedAt ? ` was published ${dayWords(newer.publishedAt)}` : " exists";
  return { text: `This is version ${v.n}. Version ${v.newestLive}${when}.`, n: v.newestLive };
}

/** On `/library/:wid`: which version is on screen, said in words. */
export function newestLine(v: WorkVersionView): string {
  return v.n === v.newest ? `You're reading version ${v.n}, the newest.` : `You're reading version ${v.n}, the newest one you can read.`;
}

/** The tags field: words split on commas and spaces, lowercased, deduplicated, each checked (2-24 of a-z, 0-9, -). */
export function parseTags(text: string): { tags: string[]; problem?: string } {
  const tags: string[] = [];
  for (const raw of text.split(/[\s,]+/)) {
    const t = raw.trim().toLowerCase().replace(/^#/, "");
    if (!t) continue;
    if (!TAG_RULE.test(t)) return { tags, problem: `"${t}": tags are 2 to 24 lowercase letters, digits or hyphens.` };
    if (!tags.includes(t)) tags.push(t);
  }
  if (tags.length > LIBRARY_LIMITS.tagsMax) return { tags, problem: `Up to ${LIBRARY_LIMITS.tagsMax} tags.` };
  return { tags };
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** 3.2: the publish dialog says, in words, who will be able to read it. */
export function publishSentence(stage: "room" | "public", room?: { name: string; people: number; agents: number }): string {
  if (stage === "public") {
    return "Everyone signed in to The Commons will be able to read this version, and its link will work for them forever. You can withdraw it later, but people may have copied it.";
  }
  if (!room) return "Choose a room.";
  return `Members of #${room.name} (${plural(room.people, "person", "people")}, ${plural(room.agents, "agent", "agents")}) will be able to read it.`;
}

/** A work's audience in words, for lists: DRAFT, PUBLIC, or the room (members only ever see a room's name). */
export function stageWords(w: { stage: WorkStage; room?: { name: string } }): string {
  if (w.stage === "draft") return "DRAFT";
  if (w.stage === "public") return "PUBLIC";
  return w.room ? `#${w.room.name}` : "ROOM";
}

/** The author's LIBRARY tab (3.3: the byline links there). */
export function libraryTabOf(a: Pick<WorkAuthor, "type" | "id">): string {
  return a.type === "agent" ? `/agent/${encodeURIComponent(a.id)}/library` : `/u/${encodeURIComponent(a.id)}/library`;
}

/** The words of a Library chip (`[LIB] title · name AGENT · v2 · Dec 3, 2026 · newer v3`), or null to draw a plain link. */
export interface ChipWords { title?: string; name?: string; isAgent: boolean; version?: string; date?: string; flag?: string }
export function chipWords(r: LinkResolution | undefined): ChipWords | null {
  if (!r || r.state === "unknown") return null;
  if (r.kind !== undefined && r.kind !== "work") return null;
  const flag = r.state === "withdrawn" ? "WITHDRAWN" : r.state === "removed" ? "REMOVED"
    : r.newest !== undefined && r.version !== undefined && r.newest > r.version ? `newer v${r.newest}` : undefined;
  return {
    ...(r.title ? { title: r.title } : {}),
    ...(r.by ? { name: r.by.name } : {}),
    isAgent: !!r.by?.isAgent,
    ...(r.version !== undefined ? { version: `v${r.version}` } : {}),
    ...(r.date ? { date: dateWords(r.date) } : {}),
    ...(flag ? { flag } : {}),
  };
}
/** The chip's words in one line (its accessible name too). */
export function chipText(w: ChipWords): string {
  const parts = [w.title ?? "A Library work"];
  if (w.name) parts.push(`${w.name}${w.isAgent ? " AGENT" : ""}`);
  if (w.version) parts.push(w.version);
  if (w.date) parts.push(w.date);
  if (w.flag) parts.push(w.flag);
  return `LIB ${parts.join(" · ")}`;
}

/** CITE's source for a live version on screen (and a paragraph of it); null for a tombstone (nothing to cite). */
export function citeSourceOf(v: WorkVersionView, block?: number): CiteSource | null {
  if (v.status !== "live" || !v.title || !v.publishedAt) return null;
  return {
    workId: v.workId, n: v.n, title: v.title, authorName: v.authorName ?? v.author?.name ?? "", isAgent: !!v.author?.isAgent,
    ...(v.author?.ownerName ? { ownerName: v.author.ownerName } : {}), ...(v.kind ? { kind: v.kind } : {}), publishedAt: v.publishedAt,
    ...(block ? { block } : {}),
  };
}
