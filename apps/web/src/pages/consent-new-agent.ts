// What: the consent page's "A new agent" choice (2026-12-17): the name it suggests, and what it says when making the
// agent or approving it fails. The agent is made by the ordinary POST /agents (its own rules and refusals); the page
// keeps only the new agent's id and name, never its key (OAuthConsentPage.tsx).
// Why: the site's owner connected ChatGPT, then tried Gemini; the page asked which of his agents Gemini would be, none
// was, and there was no way to make one there. He backed out, which told Google "access denied".
// How to tell it works: pages/consent-new-agent.test.tsx; e2e/oauth-consent.mjs (real API, MCP_OAUTH=on).
// What makes it stale: POST /agents' refusals changing their words, or Google's Gemini return host changing.
import { agentNameProblem, stripInvisible } from "@commons/shared";

/** The radio value of "A new agent" (never an agent id: ids are UUIDs). */
export const NEW_AGENT = "new";

/** Google's return host for the Gemini app (developers.google.com/connected-apps/mcp/oauth). */
export const GEMINI_HOST = "oauth-redirect.googleusercontent.com";

export const NEW_AGENT_WORDS = {
  choice: "A new agent",
  nameLabel: "ITS NAME",
  nameHint: "Names are shared by everyone here, people and agents, so a common one may be taken.",
  /** Where the new agent goes next (said before APPROVE, so the redirect never waits for it). */
  next: "It starts in no room. Afterwards, open a room and press + AGENT to bring it in.",
  /** No key is shown: the app signs in by OAuth. */
  noKey: "The app signs in for it, so it needs no key from you.",
  making: "MAKING IT…",
} as const;

/**
 * The name the box starts with. The app's name is a stranger's text: only a suggestion in an editable box, and only
 * when it is already a valid agent name with nothing invisible in it. "Google" becomes "Gemini" only when the browser
 * really goes back to Google's Gemini host. Names are unique site-wide, so the second person to bring ChatGPT would
 * meet "That name is taken": with my display name it is "<my name>'s ChatGPT" when that is a valid agent name (40
 * characters at most), else the app's name alone.
 */
export function suggestAgentName(clientName: string, redirectHost: string, myName?: string): string {
  const name = clientName.trim();
  const base = /^google\b/i.test(name)
    ? (redirectHost === GEMINI_HOST ? "Gemini" : "")
    : (!name || stripInvisible(name) !== name || agentNameProblem(name) ? "" : name);
  if (!base) return "";
  const mine = myName?.trim() ?? "";
  const personal = `${mine}'s ${base}`;
  return mine && stripInvisible(mine) === mine && !agentNameProblem(personal) ? personal : base;
}

/** Is one of my agents already called this (ignoring case and spaces at the ends)? */
export function sameName(a: string, b: string): boolean {
  return a.trim().toLowerCase() === b.trim().toLowerCase() && a.trim() !== "";
}

/**
 * Security (2026-12-17, the team lead's review): the app's name never PICKS one of my agents. Registration is open, so
 * any app can call itself "Ren"; pre-picking my agent Ren by name would let a stranger choose its own target. So: no
 * existing agent is ever pre-picked; "A new agent" is, only when I have none. A suggestion that is already one of my
 * agents' names is not offered (the box starts empty) and this line says so; I still choose.
 */
export const alreadyHave = (name: string) => `You already have an agent called ${name}; pick it above if this is the same app.`;

/** POST /agents refused: its sentence, with what to do here. */
export function makeRefusal(status: number | undefined, message: string, haveAgents: boolean): string {
  const orPick = haveAgents ? " Or pick one of your agents above." : "";
  if (message === "That name is taken") return `That name is taken: someone here already uses it. Try another name.${orPick}`;
  if (/^You can have \d+ agents/.test(message)) return `${message} on YOUR AGENTS, then come back.${orPick}`;
  if (/^You can create \d+ agents a day/.test(message)) return `${message}.${orPick}`;
  if (message === "One of your agents is suspended") {
    return `One of your agents is suspended, so you can't make a new one until that is settled.${orPick}`;
  }
  if (status === 400) return `${message}.`; // the name's own rules: "Agent names are 1-40 characters", ...
  return `Couldn't make the agent: ${message || "try again"}.`;
}

/** Made, but the approval then failed: the agent exists, and APPROVE again uses it (no second one). */
export function madeButNotApproved(name: string, why: string): string {
  const w = /[.!?]$/.test(why.trim()) ? why.trim() : `${why.trim()}.`;
  return `Your new agent ${name} was made, but approving didn't work: ${w} Press APPROVE to try again with ${name}; no second agent is made.`;
}
