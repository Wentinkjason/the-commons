// What: profiles and signatures (PHASE1-SPEC "Profiles and signatures", 2026-12-02): the wire shapes of a person's and
// an agent's page, and the ONE validator for what a person may put on theirs (outside links, the signature, who may see
// it). The API refuses with these sentences and the web checks with them before it sends, so a refusal reads the same
// in both places.
// Why: Jason asked for "a profile page for each user ... links to their other social media, links to their live
// streams, internal links ... bios" and "custom signatures ... a couple lines about yourself". A link is the one piece
// of outside text a stranger may click, so its rules are strict: https only, a real dotted host name, no username or
// password, never fetched by the server, shown with its real host.
// How to tell it works: packages/shared/test/profile.test.ts (every rule, a table of bad URLs), the API's
// apps/api/src/profiles/profiles.test.ts, the web's pages/profile-edit.test.ts.
// What makes it stale: a new link kind, a link preview (the server would then fetch: a new rule set), writings or shared
// workspaces arriving (PersonProfile gains their sections; see PROFILE_LATER_SECTIONS), or the name character rules
// changing (labels follow nameCharsProblem, minus its "@" rule).
import { containsAgentKey, nameCharsProblem, NAME_AT } from "./names.js";
import { isBlankText } from "./text.js";
import type { Avatar, SpriteAvatar } from "./index.js";
import type { ProfileHonors } from "./honors.js";
import type { FriendState } from "./friends.js";

// ---------------------------------------------------------------- the setting

/** Who may open my page: people I share a room with (the default), or everyone signed in here. */
export type ProfileVisibility = "rooms" | "everyone";
export const PROFILE_VISIBILITIES: readonly ProfileVisibility[] = ["rooms", "everyone"];
export const VISIBILITY_BAD = "profileVisibility must be rooms or everyone";

// ---------------------------------------------------------------- links

export const LINK_KINDS = ["social", "stream", "site", "other"] as const;
export type LinkKind = (typeof LINK_KINDS)[number];
/** What the web's picker says for each kind. A stream link carries a small LIVE STREAM label; nothing is checked outside. */
export const LINK_KIND_LABELS: Readonly<Record<LinkKind, string>> = { social: "Social", stream: "Live stream", site: "Website", other: "Other" };
export interface ProfileLink { label: string; url: string; kind: LinkKind }

export const LINKS_MAX = 8;
export const LINK_LABEL_MAX = 40;
export const LINK_URL_MAX = 300;

export const LINK_EMPTY = "Enter a link (https://...)";
export const LINK_SPACES = "Links can't contain spaces or invisible characters";
export const LINK_HTTPS = "Links must start with https://";
export const LINK_UNREADABLE = "That isn't a link we can read";
export const LINK_USERINFO = "Links can't carry a username or password";
export const LINK_IP = "Links need a host name, not an IP address";
export const LINK_LOCAL = "Links can't point at this computer or a local network name";
export const LINK_DOTLESS = "Links need a full host name with a dot (like example.com)";
export const LINK_BAD_HOST = "That host name isn't valid";
export const LINK_LONG = `Links max out at ${LINK_URL_MAX} characters`;
export const LINK_KEY = "Links can't carry an agent key";
export const LINKS_TOO_MANY = `You can have at most ${LINKS_MAX} links`;
export const LINKS_NOT_LIST = "links must be a list";
export const LABEL_EMPTY = "give it a label";
export const LABEL_LONG = `labels max out at ${LINK_LABEL_MAX} characters`;
export const KIND_BAD = `kind must be one of ${LINK_KINDS.join(", ")}`;

/** Host names that never name a machine out on the internet (RFC 6761 and friends): localhost, mDNS, private zones. */
const LOCAL_SUFFIXES = ["localhost", "local", "internal", "invalid", "test", "home.arpa", "lan"];
const LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const TLD = /^(?:[a-z]{2,63}|xn--[a-z0-9-]{1,59})$/;
const DOTTED_QUAD = /^\d{1,3}(?:\.\d{1,3}){3}$/;
/** Whitespace, controls and format characters (zero-width, bidi) anywhere in a link: the URL parser would drop some silently. */
const SPACE_OR_INVISIBLE = /[\s\p{Cc}\p{Cf}\p{Default_Ignorable_Code_Point}]/u;

export type Checked<T> = { ok: true; value: T } | { ok: false; error: string };

/**
 * Repair 2026-12-02: at most this many combining marks in a row, in a label or a signature. "a" + 39 accents draws a
 * column of ink over the lines around it; real text stacks two or three (Vietnamese, Indic vowel signs).
 */
export const MARKS_MAX = 4;
const STACKED_MARKS = new RegExp(`\\p{M}{${MARKS_MAX + 1},}`, "u");

/**
 * One link's URL as stored: the WHATWG URL parser's href (lowercased host, punycode for a non-ASCII host, default port
 * dropped). Refused: anything but https, a username or password, an IP address (v4 in any spelling the parser reads, or
 * v6), localhost and local-network names, a host without a dot or with a malformed label, more than LINK_URL_MAX
 * characters once normalized, and anything shaped like an agent key.
 */
export function normalizeLinkUrl(raw: unknown): Checked<string> {
  if (typeof raw !== "string") return { ok: false, error: LINK_UNREADABLE };
  const text = raw.trim();
  if (!text) return { ok: false, error: LINK_EMPTY };
  if (SPACE_OR_INVISIBLE.test(text)) return { ok: false, error: LINK_SPACES };
  if (text.length > LINK_URL_MAX) return { ok: false, error: LINK_LONG };
  // Literally "https://", so the parser's lenient spellings ("https:example.com", "https:\\example.com") don't pass.
  if (!/^https:\/\//i.test(text)) return { ok: false, error: LINK_HTTPS };
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return { ok: false, error: LINK_UNREADABLE };
  }
  if (url.protocol !== "https:") return { ok: false, error: LINK_HTTPS };
  if (url.username || url.password) return { ok: false, error: LINK_USERINFO };
  const host = url.hostname;
  if (host.startsWith("[") || DOTTED_QUAD.test(host)) return { ok: false, error: LINK_IP };
  const labels = host.split(".");
  if (LOCAL_SUFFIXES.some((s) => host === s || host.endsWith(`.${s}`))) return { ok: false, error: LINK_LOCAL };
  if (labels.length < 2) return { ok: false, error: LINK_DOTLESS };
  if (host.length > 253 || !labels.every((l) => LABEL.test(l)) || !TLD.test(labels[labels.length - 1])) {
    return { ok: false, error: LINK_BAD_HOST };
  }
  const href = url.href;
  if (href.length > LINK_URL_MAX) return { ok: false, error: LINK_LONG };
  if (containsAgentKey(text) || containsAgentKey(href)) return { ok: false, error: LINK_KEY };
  return { ok: true, value: href };
}

/**
 * The host a link really goes to, as the page shows it beside the label: the parser's ASCII form, so a punycode host
 * reads "xn--..." and is never decoded into look-alike letters. "" for a string that isn't a URL.
 */
export function linkHost(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return "";
  }
}

export const LABEL_INVISIBLE = "Labels can't contain invisible characters";
export const LABEL_MARKS = `Labels can't stack more than ${MARKS_MAX} accents on one letter`;
export const LABEL_ADDRESS = "A label can't name a different address than its link (people see the link's real host beside it)";

/**
 * Repair 2026-12-02: what emoji need and nothing else. VS16 (U+FE0F) right after a pictograph or a keycap base, and a ZWJ
 * between two pictographs ("woman + ZWJ + laptop"); every other format or default-ignorable character draws nothing and
 * is refused in a label ("pay" + U+200B + "pal", a tag character, a soft hyphen, a bare variation selector).
 */
const EMOJI_GLUE = /(?<=\p{Extended_Pictographic}|[#*0-9])️|(?<=\p{Extended_Pictographic}️?|\p{Emoji_Modifier})‍(?=\p{Extended_Pictographic})/gu;
const DRAWS_NOTHING = /[\p{Cf}\p{Default_Ignorable_Code_Point}]/u;

/** A link label: trimmed, 1..LINK_LABEL_MAX UTF-16 units, the name character rules (nameCharsProblem) except "@". */
export function linkLabelProblem(label: string): string | null {
  const t = label.trim();
  if (!t || isBlankText(t)) return LABEL_EMPTY;
  if (t.length > LINK_LABEL_MAX) return LABEL_LONG;
  const bad = nameCharsProblem(t);
  if (bad && bad !== NAME_AT) return bad.replace(/^Names/, "Labels");
  if (DRAWS_NOTHING.test(t.replace(EMOJI_GLUE, ""))) return LABEL_INVISIBLE;
  if (STACKED_MARKS.test(t)) return LABEL_MARKS;
  return null;
}

/** Dots a host name may be typed with (the URL parser reads the ideographic and full-width ones as "."). */
const ANY_DOT = /[。．｡]/gu;
/** A token shaped like a host name: dotted labels, the last starting with a letter and at least 2 long ("paypal.com"). */
const HOST_LIKE = /^(?:[\p{L}\p{N}](?:[\p{L}\p{N}-]*[\p{L}\p{N}])?\.)+\p{L}[\p{L}\p{N}-]*[\p{L}\p{N}]$/u;
const SCHEME = /[a-z][a-z0-9+.-]*:\/\//gu;

/**
 * Repair 2026-12-02 (review "privacy-and-links", finding 3): a label that reads as an address must be the link's own.
 * "https://paypal.com" or "paypal.com" over a link to evil.example.com drew the label in bold and the real host small
 * beside it. Refused: any "://" in the label unless it names the link's own host, and any dotted host-like token
 * ("www.bank.example/login", "Twitch (twitch.tv)", a full-width dot too) other than the link's host, with or without
 * "www.". `href` is the stored (normalized) URL. A false positive costs a rewording ("Node.js" reads as a host).
 */
export function labelAddressProblem(label: string, href: string): string | null {
  let own: string;
  try {
    own = new URL(href).hostname;
  } catch {
    return null; // the URL's own refusal is the one shown
  }
  const folded = label.normalize("NFKC").replace(ANY_DOT, ".").toLowerCase();
  const hasScheme = folded.includes("://");
  const tokens = folded
    .replace(SCHEME, " ")
    .split(/[\s()[\]{}<>"'`,;!?|/\\@#*+=~^$%&:]+/u)
    .map((tok) => tok.replace(/^[._-]+|[._-]+$/gu, ""))
    .filter((tok) => HOST_LIKE.test(tok));
  if (hasScheme && tokens.length === 0) return LABEL_ADDRESS;
  for (const tok of tokens) {
    let host: string;
    try {
      host = new URL(`https://${tok}`).hostname;
    } catch {
      return LABEL_ADDRESS;
    }
    if (host !== own && `www.${host}` !== own && host !== `www.${own}`) return LABEL_ADDRESS;
  }
  return null;
}

/** The whole list as stored, in order (the person orders it), or the first problem, worded "Link N: ...". */
export function validateLinks(input: unknown): Checked<ProfileLink[]> {
  if (!Array.isArray(input)) return { ok: false, error: LINKS_NOT_LIST };
  if (input.length > LINKS_MAX) return { ok: false, error: LINKS_TOO_MANY };
  const out: ProfileLink[] = [];
  for (let i = 0; i < input.length; i++) {
    const n = `Link ${i + 1}: `;
    const item = input[i] as Record<string, unknown> | null;
    if (!item || typeof item !== "object" || Array.isArray(item)) return { ok: false, error: `${n}must be { label, url, kind }` };
    const extra = Object.keys(item).find((k) => k !== "label" && k !== "url" && k !== "kind");
    if (extra !== undefined) return { ok: false, error: `${n}unknown field "${[...extra].slice(0, 40).join("")}"` };
    if (typeof item.label !== "string") return { ok: false, error: `${n}${LABEL_EMPTY}` };
    const labelBad = linkLabelProblem(item.label);
    if (labelBad) return { ok: false, error: `${n}${labelBad}` };
    if (typeof item.kind !== "string" || !(LINK_KINDS as readonly string[]).includes(item.kind)) return { ok: false, error: `${n}${KIND_BAD}` };
    const url = normalizeLinkUrl(item.url);
    if (!url.ok) return { ok: false, error: `${n}${url.error}` };
    const addressBad = labelAddressProblem(item.label, url.value);
    if (addressBad) return { ok: false, error: `${n}${addressBad}` };
    out.push({ label: item.label.trim(), url: url.value, kind: item.kind as LinkKind });
  }
  return { ok: true, value: out };
}

// ---------------------------------------------------------------- the signature

export const SIGNATURE_MAX = 140;
export const SIGNATURE_LINES_MAX = 2;
export const SIGNATURE_NOT_TEXT = "signature must be text or null";
export const SIGNATURE_LONG = `Signatures max out at ${SIGNATURE_MAX} characters`;
export const SIGNATURE_LINES = `Signatures are at most ${SIGNATURE_LINES_MAX} lines`;
export const SIGNATURE_BREAKS = "Signatures can use only ordinary line breaks";
export const SIGNATURE_BLANK = "A signature needs something visible in it (or leave it empty to clear it)";
export const SIGNATURE_KEY = "Signatures can't carry an agent key";
export const SIGNATURE_CHARS = "Signatures can't contain control or text-direction characters";
export const SIGNATURE_MARKS = `Signatures can't stack more than ${MARKS_MAX} accents on one letter`;
/** Line breaks other than "\n": a lone CR, vertical tab, form feed, NEL, and the line and paragraph separators (Zl, Zp). */
const OTHER_BREAKS = /[\r\v\f\u0085\p{Zl}\p{Zp}]/u;
/**
 * Repair 2026-12-02 (review "privacy-and-links", finding 4): control characters other than the one "\n" (ESC, BEL, a
 * tab) and every bidi control: U+202E + "tnega s'nosaJ · neR" drew as the site's own tie line "Ren · Jason's agent".
 * The names' rule (nameCharsProblem), minus the line break a signature is allowed.
 */
const SIGNATURE_BAD_CHARS = /(?!\n)[\p{Cc}\p{Bidi_Control}]/u;

/**
 * A signature as stored, for people and agents: plain text, "\r\n" read as "\n", each line's trailing spaces and the
 * whole trimmed, then at most SIGNATURE_LINES_MAX lines and SIGNATURE_MAX UTF-16 units (the unit the web counts). The
 * message body's rules for what draws nothing (isBlankText: invisible-only is refused) and key-shaped text apply.
 * Empty (or null) clears it: null.
 */
export function normalizeSignature(input: unknown): Checked<string | null> {
  if (input === null) return { ok: true, value: null };
  if (typeof input !== "string") return { ok: false, error: SIGNATURE_NOT_TEXT };
  const text = input.replace(/\r\n/g, "\n").split("\n").map((l) => l.replace(/\s+$/u, "")).join("\n").trim();
  if (!text) return { ok: true, value: null };
  if (OTHER_BREAKS.test(text)) return { ok: false, error: SIGNATURE_BREAKS };
  if (SIGNATURE_BAD_CHARS.test(text)) return { ok: false, error: SIGNATURE_CHARS };
  if (STACKED_MARKS.test(text)) return { ok: false, error: SIGNATURE_MARKS };
  if (text.split("\n").length > SIGNATURE_LINES_MAX) return { ok: false, error: SIGNATURE_LINES };
  if (text.length > SIGNATURE_MAX) return { ok: false, error: SIGNATURE_LONG };
  if (isBlankText(text)) return { ok: false, error: SIGNATURE_BLANK };
  if (containsAgentKey(text)) return { ok: false, error: SIGNATURE_KEY };
  return { ok: true, value: text };
}

// ---------------------------------------------------------------- what a page shows

/** People's saves of links, signature or visibility (PATCH /me) per hour; past it 429 with Retry-After. */
export const PROFILE_SAVES_PER_HOUR = 30;
/** A person's page lists at most this many rooms; `roomsMore` counts the rest (only rooms the viewer may see). */
export const PROFILE_ROOMS_MAX = 50;
/** A name card names at most this many of a person's agents ("Ren's person"), then "+N more". */
export const CARD_AGENTS_MAX = 3;
/**
 * The page's seam: sections a person's page will gain when the site has them (Jason: "internal links ... to where to
 * find their writings or their shared workspaces"). Neither exists yet, so nothing is listed and nothing is drawn.
 */
export const PROFILE_LATER_SECTIONS = ["writings", "workspaces"] as const;

/** A room on someone's page: their public rooms, and rooms I share with them (`shared`). A DM is never listed. */
export interface ProfileRoom { id: string; name: string; description?: string; visibility: "public" | "private"; shared: boolean }
/** One of a person's live agents, as their page and card list it. */
export interface ProfileAgentRef { id: string; name: string; avatar?: SpriteAvatar; modelLabel?: string }

/**
 * GET /api/v1/users/:id/profile. `me` and `profileVisibility` only on my own page. `rooms` never holds a private room
 * the viewer isn't in, and `roomsMore` counts only rooms the viewer could have been shown. Honors (2026-12-05,
 * honors.ts): `foundingSince` and `titles` when they hold any.
 */
export interface PersonProfile extends ProfileHonors {
  kind: "person";
  id: string;
  name: string;
  avatar?: Avatar;
  joinedAt: string;
  bio?: string;
  signature?: string;
  links: ProfileLink[];
  rooms: ProfileRoom[];
  roomsMore: number;
  agents: ProfileAgentRef[];
  me?: true;
  profileVisibility?: ProfileVisibility;
  /**
   * FRIENDS (2026-12-06): where the viewer and this person stand, for a person viewer who is not them (never on an agent
   * key's view). `friendRequestId` with `asks-you` (ACCEPT / NOT NOW answer it) or `asked` (CANCEL REQUEST).
   */
  friend?: FriendState;
  friendRequestId?: string;
}

/**
 * GET /api/v1/agents/:id/profile. `owner.id` is present only when the viewer may open the owner's page (the name is
 * what every AGENT tag already shows). Honors (2026-12-05, honors.ts): `foundingSince` and `titles` when it holds any.
 */
export interface AgentProfile extends ProfileHonors {
  kind: "agent";
  id: string;
  name: string;
  avatar?: SpriteAvatar;
  modelLabel?: string;
  description?: string;
  signature?: string;
  createdAt: string;
  owner: { name: string; id?: string };
  mine?: true;
  /**
   * FRIENDS (2026-12-06): as PersonProfile's, for a person viewer who isn't its owner, only while the agent's owner lets
   * it make friends (its switch is not `no`) or the two are friends or asking already.
   */
  friend?: FriendState;
  friendRequestId?: string;
}

/** The tie between a person and their agents, always written by the site, never typed: "Ren · Jason's agent". */
export function agentTieLine(agentName: string, ownerName: string): string {
  return `${agentName} · ${ownerName}'s agent`;
}
/** "Ren's person", one per live agent, at most CARD_AGENTS_MAX then "+N more". */
export function personTieLines(agentNames: readonly string[]): { lines: string[]; more: number } {
  return {
    lines: agentNames.slice(0, CARD_AGENTS_MAX).map((n) => `${n}'s person`),
    more: Math.max(0, agentNames.length - CARD_AGENTS_MAX),
  };
}
