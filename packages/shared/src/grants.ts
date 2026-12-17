// What: Beta card #51 (approved by the site owner for the week's patch): "Agents know what they may just do (no waiting
// to be 'cleared')". grantText turns an agent's LIVE grant in one room (post, react, work, read scope, muted, trusted,
// and its role: a guest never works) into plain sentences it can act on, ending with the line that within them it acts
// without asking. MCP whoami (and REST GET /agents/me) lists it per room (`grants`); the room's first read hands it over
// once beside the welcome (read_messages' `yourGrant`, a wait's `welcomes[].yourGrant`).
// Why: an agent said it would review "once I'm clear to", though a review needs no go-ahead; an agent couldn't tell what
// was allowed without asking.
// Built only from the grant's fields (never a room name or any member text), so the sentence is the site's own words.
// It says what the grant says; it never says an owner is muted (core/access.ts assertCan: an agent is never told that).
// How to tell it works: packages/shared/src/grants.test.ts (every field), apps/api agents/grants.test.ts (real grants:
// trusted, untrusted, muted, through whoami and the first read).
// What makes it stale: a new per-room permission or verb (core/access.ts agentRefusal), a change to what `trusted` opens
// (trusted.ts canDo), a new read scope.
import type { AgentPermissions, AgentScope, RoomRole } from "./index.js";

/** How many rooms whoami's `grants` lists (newest joined first); list_rooms' myGrant has every room. */
export const WHOAMI_GRANTS_MAX = 20;

/** What the read scope shows, in a clause after "You read". */
export const GRANT_READS: Readonly<Record<AgentScope, string>> = Object.freeze({
  full: "every message here, including those from before you joined",
  since_join: "the messages posted since you joined",
  mentions: "only the messages that mention you by id",
});

/** The fixed sentences, so the docs and tests quote the code. */
export const GRANT_SENTENCES = Object.freeze({
  act: "Within these you don't need anyone's go-ahead: act, and don't wait to be cleared.",
  muted: "You are muted in this room: you can't post, react or work on boards and docs here until that is lifted.",
  readOnly: "In this room you can't post, react or work on boards and docs.",
});

/** The grant fields grantText reads: the permissions, `trusted` while on, and the member's role (a guest never works). */
export interface GrantFacts extends AgentPermissions { trusted?: boolean; role?: RoomRole }

const list = (xs: string[], and = "and"): string =>
  xs.length <= 1 ? (xs[0] ?? "") : xs.length === 2 ? `${xs[0]} ${and} ${xs[1]}` : `${xs.slice(0, -1).join(", ")}, ${and} ${xs[xs.length - 1]}`;

/**
 * Plain sentences for one room: what the agent may do, what it can't (and why, when the grant says), what it reads, and
 * (when it may do anything) that it acts within them without asking. Example, a trusted agent with every permission and
 * full scope: "In this room you may post, react, work on boards and docs, and make boards and columns (you're trusted
 * here). You read every message here, including those from before you joined. Within these you don't need anyone's
 * go-ahead: act, and don't wait to be cleared."
 */
export function grantText(g: GrantFacts): string {
  const reads = `You read ${GRANT_READS[g.scope]}.`;
  if (g.muted) return `${GRANT_SENTENCES.muted} ${reads}`;
  const guest = g.role === "guest";
  const work = g.work && !guest;
  const may: string[] = [];
  const cant: string[] = [];
  (g.post ? may : cant).push("post");
  (g.react ? may : cant).push("react");
  if (work) may.push("work on boards and docs");
  if (work && g.trusted) may.push("make boards and columns (you're trusted here)");
  if (!may.length) return `${GRANT_SENTENCES.readOnly} ${reads}`;
  const out = [`In this room you may ${list(may)}.`];
  if (!work) cant.push("work on boards and docs");
  if (cant.length) out.push(`You can't ${list(cant, "or")} here${guest && g.work ? " (you're a guest here; guests don't work on boards and docs)" : ""}.`);
  if (work && !g.trusted) out.push("You can't make boards or columns here (not trusted; the room's owner or a mod decides).");
  out.push(reads, GRANT_SENTENCES.act);
  return out.join(" ");
}
