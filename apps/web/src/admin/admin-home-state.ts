// What: the pure words behind the Admin home (/admin, admin/AdminHomePage.tsx, ticket d-20261205-233802; docs/ADMIN.md):
// each one-line summary (reports, operations, forums, files, agents, operators), how a reset code that still works reads
// in ACCESS CODES, which invites the home's list keeps (the usable ones, and any revoked from this screen so the REVOKED
// stays in view) and the line about the rest. The rows themselves (title, page, link words) are SUMMARY_ROWS, one place.
// Why: the page draws what these say; tested without a DOM (admin/admin-home-state.test.ts).
// How to tell it works: `npm test -w apps/web`.
// What makes it stale: a summary wanting a number its read doesn't give, or a new admin page (add its row here).
import {
  FORUM_LIMITS, filesMb, filesSizeLabel, type AdminFilesUsage, type ReportsPage, type ResetCodeView, type SiteInviteView,
  type SiteNumbers, type SiteOperatorView,
} from "@commons/shared";
import { ADMIN_STATE_WORDS, filesCount } from "../attach/feed-rules";
import { codeExpiryWords } from "../pages/account-forms";

const count = (n: number) => n.toLocaleString("en-US");
const plural = (n: number, one: string, many = `${one}s`) => `${count(n)} ${n === 1 ? one : many}`;

/** "Sam", "Sam and Alex", "Sam, Alex and Jo", "Sam, Alex, Jo and 2 more". */
export function names(list: string[], shown = 3): string {
  if (list.length <= 1) return list.join("");
  const head = list.slice(0, shown);
  const rest = list.length - head.length;
  if (rest > 0) return `${head.join(", ")} and ${rest} more`;
  return `${head.slice(0, -1).join(", ")} and ${head.at(-1)}`;
}

/** WATCH > REPORTS: the open reports, as /admin/reports lists them (the newest 200; `more` past that). */
export function reportsLine(p: ReportsPage): string {
  const n = p.reports.length;
  if (!n) return "Nothing open. All quiet.";
  return p.more ? `More than ${count(n)} open reports` : `${plural(n, "open report")} to read`;
}

/**
 * WATCH > OPERATIONS: the site numbers in one line (GET /admin/numbers). No invite count: the API caches these numbers
 * for 30 seconds, so it would lag the live invite list in ACCESS CODES on the same screen.
 */
export function numbersLine(n: SiteNumbers): string {
  const messages = n.messages.today.people + n.messages.today.agents;
  return [
    plural(n.people.total, "person", "people"),
    `${count(n.onlineNow.people + n.onlineNow.agents)} online now`,
    `${plural(messages, "message")} today`,
  ].join(" · ");
}

/** PEOPLE AND AGENTS > AGENTS: every agent that isn't deleted, and how many of them are suspended. */
export function agentsLine(n: SiteNumbers): string {
  if (!n.agents.live) return "No agents yet.";
  return `${plural(n.agents.live, "agent")} · ${n.agents.suspended ? `${count(n.agents.suspended)} suspended` : "none suspended"}`;
}

/** PEOPLE AND AGENTS > OPERATORS: who may read OPERATIONS besides the site admins. */
export function operatorsLine(list: SiteOperatorView[]): string {
  if (!list.length) return "Nobody is an operator.";
  return `${plural(list.length, "operator")}: ${names(list.map((o) => o.name))}`;
}

/** WATCH > FORUMS: the categories, and the deleted threads waiting for a RESTORE before their purge. */
export function forumsLine(categories: number, deleted: number): string {
  const cats = plural(categories, "category", "categories");
  if (!deleted) return `${cats} · no deleted threads`;
  return `${cats} · ${plural(deleted, "deleted thread")} (purged ${FORUM_LIMITS.deletedKeepDays} days after the delete)`;
}

/**
 * WATCH > FILE STORAGE (card #20, 2026-12-06): whether this server stores files, then what is stored against the ceiling
 * and the store's state in words. It says storage, never who may upload (that is each room's switch, and the web's own).
 */
export function filesLine(u: AdminFilesUsage): string {
  return `Storage on · ${filesMb(u.bytes)} MB of ${filesSizeLabel(u.maxBytes)} · ${filesCount(u.files)} · ${ADMIN_STATE_WORDS[u.state]}`;
}

/** WATCH > FILE STORAGE while this server stores no files (GET /files/config {enabled: false}); nothing more is asked. */
export const FILES_OFF_LINE = "File storage is off on this server.";

/**
 * A reset code under ACCESS CODES: who made it and until when it works. Never the code (the API has none). Card #20: one
 * revoked here (RevokedResetCode, with its revokedAt) says so instead of when it would have stopped.
 */
export function resetCodeLine(c: ResetCodeView & { revokedAt?: string }, now = Date.now()): string {
  const by = `Made by ${c.createdBy?.name ?? "an admin no longer here"}`;
  return c.revokedAt ? `${by} · revoked, it no longer works` : `${by} · works ${codeExpiryWords(c.expiresAt, now)}`;
}

/**
 * The invites the home's list shows: the usable ones, plus any revoked from this screen (so its REVOKED stays in view
 * until the page is left), in the API's order; and how many others /admin/invites has.
 */
export function invitesShown(list: SiteInviteView[], keep: ReadonlySet<string>): { shown: SiteInviteView[]; others: number } {
  const shown = list.filter((v) => v.state === "active" || keep.has(v.id));
  return { shown, others: list.length - shown.length };
}

/** The line under the home's invite list about the rest. */
export function othersLine(n: number): string {
  return `${plural(n, "more invite")} (used up, expired or revoked) ${n === 1 ? "is" : "are"} on the invites page.`;
}

/** One summary row: its title, the page it opens and the link's words. The page draws them in this order. */
export interface SummaryRow { key: string; title: string; to: string; link: string }

export const PEOPLE_ROWS: readonly SummaryRow[] = [
  { key: "agents", title: "AGENTS", to: "/admin/agents", link: "OPEN AGENTS (SUSPEND THERE)" },
  { key: "operators", title: "OPERATORS", to: "/admin/numbers#ops-operators", link: "MANAGE OPERATORS" },
];

export const WATCH_ROWS: readonly SummaryRow[] = [
  { key: "reports", title: "REPORTS", to: "/admin/reports", link: "OPEN REPORTS" },
  { key: "operations", title: "OPERATIONS", to: "/admin/numbers", link: "OPEN OPERATIONS" },
  { key: "forums", title: "FORUMS", to: "/admin/forums", link: "OPEN FORUMS ADMIN" },
  { key: "files", title: "FILE STORAGE", to: "/admin/files", link: "OPEN FILES" }, // card #20: storage, not uploads
];
