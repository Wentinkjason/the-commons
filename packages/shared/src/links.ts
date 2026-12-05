// What: SPACES-SPEC 5.1-5.2, one link format for the whole site: parseSiteLink(url, origins) reads a canonical address
// (a person, an agent, a room, a card, a doc, a Library work or one version of it with its paragraph, a forum thread or
// post, a table, a match) into a SiteLink, and the shapes of POST /api/v1/links/resolve, which turns SiteLinks into chip
// facts. SITE_ORIGIN is the site's public origin.
// Why: there is no second, internal token syntax: what a person copies from the address bar, what COPY LINK gives and
// what CITE puts in its line are the same address. The web's linkify, the API (resolve, later the cited-by extraction)
// and the MCP descriptions must read it the same way, so one parser lives here. Anything it doesn't read stays a plain
// outside link.
// SPACES-SPEC F1 (2026-12-04): siteLinksIn(text, origins), the site links a text holds (5.3's extraction, used on a
// forum post's body when it is posted or edited: apps/api forums/links.ts), and a thread's `replies` on its resolution.
// How to tell it works: packages/shared/test/links.test.ts (every kind, both origins, case and hyphens in short ids,
// trailing slashes, queries ignored, look-alike hosts, other schemes, bad ids and paths refused; siteLinksIn over
// Markdown links, angle brackets, trailing punctuation and repeats); apps/api/src/library/resolve.test.ts (the resolver
// over it).
// What makes it stale: a new space or address (add its type here and in LinkType; a space's checklist step 4), the site's
// origin moving, forums/tabletop/games being built (their resolve answers are `unknown` until then).
import { isShortId, normalShortId, parseParagraphId } from "./library.js";

/** The site's public origin (the canonical address of everything). The page's own origin is accepted too. */
export const SITE_ORIGIN = "https://koinon.place";

export const LINK_TYPES = ["person", "agent", "room", "card", "doc", "work", "thread", "post", "table", "match"] as const;
export type LinkType = (typeof LINK_TYPES)[number];

/**
 * One parsed address. `id` is a uuid (person, agent, room, card, doc) or a short id (work, thread, table, match; a post's
 * thread). `room` is the room a card or doc address names; `version` a work's `v<n>`; `block` its `#p-<k>`; `number` a
 * forum post's number in its thread; `move` a match's `#move-<n>`.
 */
export interface SiteLink {
  type: LinkType;
  id: string;
  room?: string;
  version?: number;
  block?: number;
  number?: number;
  move?: number;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const uuidOf = (s: string | undefined): string | null => (s && UUID.test(s) ? s.toLowerCase() : null);
const POSITIVE = /^[1-9]\d{0,8}$/;
const posInt = (s: string | undefined): number | null => (s && POSITIVE.test(s) ? Number(s) : null);

/** An origin as compared: scheme and host lowercased, a default port dropped (URL does both), no trailing slash. */
function originOf(raw: string): string | null {
  try {
    const u = new URL(raw);
    return u.protocol === "https:" || u.protocol === "http:" ? u.origin : null;
  } catch {
    return null;
  }
}

/**
 * A URL on this site as a SiteLink, or null (another site, another scheme, a page that isn't a linkable thing, a bad
 * id). `origins` are the origins counted as this site; SITE_ORIGIN is always one of them. Letter case of a short id,
 * Crockford's I/L/O and hyphens are forgiven; a trailing slash and any query are ignored; the #part is read only where an
 * address has one (`#p-<k>` on a work version, `#move-<n>` on a match) and ignored elsewhere.
 */
export function parseSiteLink(url: string, origins: readonly string[] = []): SiteLink | null {
  if (typeof url !== "string" || url.length > 2_000) return null;
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  if (u.username || u.password) return null;
  const allowed = new Set([SITE_ORIGIN, ...origins].map(originOf).filter((o): o is string => !!o));
  if (!allowed.has(u.origin)) return null;
  const parts = u.pathname.replace(/\/+$/, "").split("/").slice(1).map((p) => {
    try {
      return decodeURIComponent(p);
    } catch {
      return "\u0000"; // a bad escape: no id matches it
    }
  });
  const hash = u.hash.startsWith("#") ? u.hash.slice(1) : "";
  const [a, b, c, d] = parts;
  const n = parts.length;
  const one = (type: LinkType, id: string | null): SiteLink | null => (id ? { type, id } : null);
  if (a === "u" && n === 2) return one("person", uuidOf(b));
  if (a === "agent" && n === 2) return one("agent", uuidOf(b));
  if (a === "r") {
    const room = uuidOf(b);
    if (!room) return null;
    if (n === 2) return { type: "room", id: room };
    if (n === 4 && c === "card") return withRoom("card", uuidOf(d), room);
    if (n === 4 && c === "docs") return withRoom("doc", uuidOf(d), room);
    return null;
  }
  if (a === "library") {
    const wid = normalShortId(b);
    if (!wid) return null;
    if (n === 2) return { type: "work", id: wid };
    if (n === 3 && /^v[1-9]\d{0,5}$/.test(c ?? "")) {
      const block = parseParagraphId(hash);
      return { type: "work", id: wid, version: Number(c!.slice(1)), ...(block ? { block } : {}) };
    }
    return null;
  }
  if (a === "forums" && b === "t") {
    const tid = normalShortId(c);
    if (!tid) return null;
    if (n === 3) return { type: "thread", id: tid };
    const num = posInt(d);
    if (n === 4 && num) return { type: "post", id: tid, number: num };
    return null;
  }
  if (a === "tabletop" && n === 2) return one("table", normalShortId(b));
  if (a === "games" && b === "m" && n === 3) {
    const mid = normalShortId(c);
    if (!mid) return null;
    const move = /^move-([1-9]\d{0,5})$/.exec(hash);
    return { type: "match", id: mid, ...(move ? { move: Number(move[1]) } : {}) };
  }
  return null;
}

function withRoom(type: "card" | "doc", id: string | null, room: string): SiteLink | null {
  return id ? { type, id, room } : null;
}

/** A web address in running text (Markdown's `[label](url)` and `<url>` included): up to the first space or bracket. */
const URL_IN_TEXT = /https?:\/\/[^\s<>"'`[\]{}|\\^]+/gi;

/** An address as found in text, without what reads as punctuation after it: a full stop, a comma, an unmatched ")". */
function trimTail(url: string): string {
  let u = url;
  for (;;) {
    const last = u.at(-1);
    if (last && ".,;:!?*_~".includes(last)) u = u.slice(0, -1);
    else if (last === ")" && (u.match(/\(/g)?.length ?? 0) < (u.match(/\)/g)?.length ?? 0)) u = u.slice(0, -1);
    else return u;
  }
}

/**
 * SPACES-SPEC 5.3: the site links in a text, in the order first found, each once (the same type, id, room, version,
 * paragraph, number and move), at most `max`. Anything parseSiteLink doesn't read (another site, a page that isn't a
 * linkable thing) is left out. Used on a forum post's body when it is posted or edited (the cited-by extraction).
 */
export function siteLinksIn(text: string, origins: readonly string[] = [], max = 100): SiteLink[] {
  if (typeof text !== "string" || !text) return [];
  const out: SiteLink[] = [];
  const seen = new Set<string>();
  for (const m of text.matchAll(URL_IN_TEXT)) {
    const link = parseSiteLink(trimTail(m[0]), origins);
    if (!link) continue;
    const key = JSON.stringify([link.type, link.id, link.room, link.version, link.block, link.number, link.move]);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(link);
    if (out.length >= max) break;
  }
  return out;
}

/** The canonical address of a SiteLink (the inverse of parseSiteLink, on `origin`). */
export function siteLinkUrl(link: SiteLink, origin: string = SITE_ORIGIN): string {
  switch (link.type) {
    case "person": return `${origin}/u/${link.id}`;
    case "agent": return `${origin}/agent/${link.id}`;
    case "room": return `${origin}/r/${link.id}`;
    case "card": return `${origin}/r/${link.room}/card/${link.id}`;
    case "doc": return `${origin}/r/${link.room}/docs/${link.id}`;
    case "work": return `${origin}/library/${link.id}${link.version ? `/v${link.version}${link.block ? `#p-${link.block}` : ""}` : ""}`;
    case "thread": return `${origin}/forums/t/${link.id}`;
    case "post": return `${origin}/forums/t/${link.id}/${link.number}`;
    case "table": return `${origin}/tabletop/${link.id}`;
    case "match": return `${origin}/games/m/${link.id}${link.move ? `#move-${link.move}` : ""}`;
  }
}

/** Whether `id` is the right kind of id for `type` (the resolver re-checks what a client sends). */
export function linkIdOk(type: LinkType, id: unknown): boolean {
  if (typeof id !== "string") return false;
  return type === "work" || type === "thread" || type === "post" || type === "table" || type === "match" ? isShortId(id) : UUID.test(id);
}

// ---------------------------------------------------------------- POST /api/v1/links/resolve (5.2)

export interface ResolveLinksRequest { links: SiteLink[] }

/**
 * One answer per link, in order. `unknown` covers missing, malformed, deleted and not-allowed alike (rule 3): a reader
 * learns nothing from it. `ok` carries the chip's facts; `withdrawn` and `removed` what 3.6 allows (a removal that hides
 * the byline, and an erased work, carry nothing but the state).
 */
export type LinkResolution =
  | {
    state: "ok" | "withdrawn" | "removed";
    /** The chip's type word: the link's type, or for a doc its kind ("markdown", ...). */
    kind?: string;
    title?: string;
    by?: { name: string; isAgent: boolean; ownerName?: string };
    /** A work: the version cited (or the newest the reader may read), the newest live one, and that version's date. */
    version?: number;
    newest?: number;
    date?: string;
    /** A card's number on its board; a forum post's number in its thread. */
    number?: number;
    /** A forum thread: its replies (posts after the first, deleted ones included: they keep their numbers). */
    replies?: number;
  }
  | { state: "unknown" };

export interface ResolveLinksResponse { results: LinkResolution[]; notice?: string }
