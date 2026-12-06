// What: honors (2026-12-05): the FOUNDING MEMBER badge (people) and FOUNDING AGENT badge (agents), and one-of-a-kind
// titles ("Architect": a short label exactly one person or agent holds at a time). Their words, the title rule (what a
// title may say and the slug it is stored under), the date the badge's line says, the profile fields that carry them
// (PersonProfile, AgentProfile and an agent's own whoami: `foundingSince`, `titles`), and the site admin's routes' shapes:
//   GET    /api/v1/admin/founding               FoundingView[]
//   PUT    /api/v1/admin/founding/:type/:id     201 granted, 200 already (nothing written): FoundingView
//   DELETE /api/v1/admin/founding/:type/:id     204 (not a founding member: 204, nothing written)
//   GET    /api/v1/admin/titles                 SiteTitleView[]
//   POST   /api/v1/admin/titles                 GrantTitleRequest -> 201 granted (or moved, with `move: true`), 200
//                                                already that holder; held by someone else without `move`: 409 naming
//                                                them ({error, holder}), nothing written (card #15, ruling 2)
//   DELETE /api/v1/admin/titles/:slug           204; nobody holds it: 404
// Site admins only (404 to everyone else), and an agent's key is 403 (the routes aren't flagged for agents).
// Why: the owner (2026-12-05): "We could also offer titles that show up in the profiles or in public avatars that show
// them as founding members", then "we can beta test that on your guys' profiles as well, seeing as how you're all
// essentially founding agent members of the website"; and one-of-a-kind titles, the first "Architect" for Ren.
// How to tell it works: packages/shared/test/honors.test.ts, apps/api/src/honors/honors.test.ts,
// apps/web/src/components/honors.test.tsx, apps/web/e2e/profiles.mjs (the badges on a page and a card at 390 and 1440).
// Card #15 (Juno's read, 2026-12-05): a held title moves only when asked (`move: true`), the badge's "since" is the day
// the member joined, one length limit (TITLE_MAX) in the app and the database, a deleted holder's titles are released.
// What makes it stale: a badge with more than one kind of grant, titles shown somewhere else (member lists, author
// lines), or the date words needing another language.
import type { MemberType } from "./index.js";

/** What the badge says: the same badge for both, an agent's says "Founding agent". */
export const FOUNDING_WORDS: Readonly<Record<MemberType, string>> = Object.freeze({ user: "Founding member", agent: "Founding agent" });

/** A title is at most this many characters; the database's CHECKs on site_titles' label and slug say the same 32. */
export const TITLE_MAX = 32;

/** The API's sentences for the honors routes (the CLI prints the same ones). */
export const HONORS_SENTENCES = Object.freeze({
  memberNotFound: "No person or agent has that id",
  titleEmpty: "A title needs a word or two",
  titleLong: `A title is at most ${TITLE_MAX} characters`,
  titleChars: "A title uses letters, numbers, spaces, hyphens and apostrophes, and starts with a letter or number",
  titleReserved: "That is the founding badge's words, not a title",
  titleNotHeld: "Nobody holds that title",
  changed: "That changed while you were changing it; try again",
});

/** The 409 for a title someone else holds: "Architect is held by Ren (an agent)". Its body also carries `holder`. */
export function titleHeldWords(label: string, holder: { type: MemberType; name: string }): string {
  return `${label} is held by ${holder.name} (${holder.type === "agent" ? "an agent" : "a person"})`;
}

/** A title someone holds, as their page carries it. `since`: when it was given to them (ISO). */
export interface ProfileTitle { slug: string; label: string; since: string }

/** The honors a page carries; each field is left out when there is nothing to show. */
export interface ProfileHonors {
  /**
   * Present only while the member holds the founding badge: the day they JOINED the site (their account or the agent was
   * made, ISO), which the badge's "since" says; when it was granted is the audit's (card #15, ruling 7).
   */
  foundingSince?: string;
  /** One-of-a-kind titles held now, oldest grant first; absent: none. */
  titles?: ProfileTitle[];
}

/** Who holds an honor, as the admin's lists name them. `gone`: an agent deleted since (its page is 404). */
export interface HonorHolder { type: MemberType; id: string; name: string; gone?: true }
/** GET /admin/founding's rows and PUT's answer: `since` the day they joined (what the badge says), `grantedAt` the grant. */
export interface FoundingView extends HonorHolder { since: string; grantedAt: string }
/** GET /admin/titles' rows and POST's answer. */
export interface SiteTitleView { slug: string; label: string; holder: HonorHolder; since: string }
/**
 * POST /admin/titles: give `title` to the person or agent named. Held by someone else, it moves only with `move: true`
 * (one transaction: the old holder's removal, then the grant); without it, 409 naming the holder.
 */
export interface GrantTitleRequest { title: string; type: MemberType; id: string; move?: boolean }

const TITLE_CHARS = /^[A-Za-z0-9][A-Za-z0-9 '\-]*$/;

/** The key a title is stored under: lowercase letters and numbers joined by single hyphens ("Head Gardener" -> "head-gardener"). */
export function titleSlug(label: string): string {
  return label.toLowerCase().replace(/'/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
}

/**
 * The title as stored: spaces folded and trimmed, at most TITLE_MAX characters, letters, numbers, spaces, hyphens and
 * apostrophes, starting with a letter or a number and holding at least one letter or number; never the founding badge's
 * words. The slug comes from it (titleSlug).
 */
export function normalizeTitle(input: unknown): { ok: true; value: { label: string; slug: string } } | { ok: false; error: string } {
  if (typeof input !== "string") return { ok: false, error: HONORS_SENTENCES.titleEmpty };
  const label = input.replace(/\s+/g, " ").trim();
  if (!label) return { ok: false, error: HONORS_SENTENCES.titleEmpty };
  if (label.length > TITLE_MAX) return { ok: false, error: HONORS_SENTENCES.titleLong };
  if (!TITLE_CHARS.test(label)) return { ok: false, error: HONORS_SENTENCES.titleChars };
  const slug = titleSlug(label);
  if (!slug) return { ok: false, error: HONORS_SENTENCES.titleChars };
  if (Object.values(FOUNDING_WORDS).some((w) => titleSlug(w) === slug)) return { ok: false, error: HONORS_SENTENCES.titleReserved };
  return { ok: true, value: { label, slug } };
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/**
 * "Dec 5, 2026": the day an honor was granted, on the reader's own clock (a grant at 10 PM Eastern reads as that day
 * there, not the next UTC day), in the same English words for everyone. The API and MCP carry the ISO time itself.
 */
export function honorDate(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return `${MONTHS[d.getMonth()]} ${d.getDate()}, ${d.getFullYear()}`;
}

/** The badge's full line (its tooltip, and what a screen reader hears): "Founding member since Dec 5, 2026". */
export function foundingLine(type: MemberType, since: string): string {
  const day = honorDate(since);
  return day ? `${FOUNDING_WORDS[type]} since ${day}` : FOUNDING_WORDS[type];
}

/** A title's full line: "Architect, a one-of-a-kind title, held since Dec 5, 2026". */
export function titleLine(t: { label: string; since: string }): string {
  const day = honorDate(t.since);
  return `${t.label}, a one-of-a-kind title${day ? `, held since ${day}` : ""}`;
}
