// What: refusals that say what to do next (2026-12-02). For every refusal a person can meet in the web app around agents
// in rooms (the room's policy, the caps, a muted or blocked sibling, a suspended agent) and around joining (a public
// room that is no longer open, a room invite used up, expired or unknown, invite-only sign-up), the sentence the person
// reads and a second line saying who can change it and where, in plain words. Keyed on the HTTP status and the API's own
// sentence, which stays exactly as it is (tests and agents depend on it): the plainer words live only here, in the web.
// Nothing here names a private fact: not who blocked or muted, not why a room stopped being open (private and deleted
// answer alike, on purpose), nothing the person couldn't already see.
// Why: Jason, watching testers meet "Only the owner and mods can bring agents here": "I guess I just didn't understand
// what was happening."
// How to tell it works: refusal-help.test.ts; e2e/agents-in-rooms.mjs reads the line on screen.
// What makes it stale: an API sentence changing (apps/api/src/rooms/agents.ts policyRefusal and the add route's 403/409s,
// rooms/service.ts INVITE_GONE, beta INVITE_CODE_INVALID): an unknown sentence falls back to the API's words with no next
// line, which is safe but says less; or a control named here moving (the ⚙ menu, AGENT SETTINGS and its WHO MAY BRING
// THEIR OWN AGENTS, HELD HERE, REMOVE MY AGENT…, + INVITE, "Something wrong?", MY AGENTS).
// Refusals ticket (2026-12-05, d-20261202-135314; the whole list is docs/REFUSALS.md): every refusal a person meets says
// what to do next. A next step that is true for every caller went into the API's own sentence (agents read those too);
// the ones here depend on who is reading, or sit on a sentence a test pins for a security reason (the sign-in answer
// that never says which part was wrong, "That name is taken", which reads the same whatever email signs up):
// signinHelp, refusalHelp (a name taken, a column that still holds cards, a doc only its creator or a mod restores, a
// publish request its agent changed) and refusalOf / refusalLine, the same for a caught error. Stale as above when one of
// those API sentences changes (core/names.ts NAME_TAKEN, boards/service.ts COLUMN_HAS_CARDS, docs/service.ts, shared
// ACCOUNT_SENTENCES.badLogin and LIBRARY_SENTENCES.requestStale) or a control named here (a card's MOVE, Have a reset code?).
import { ACCOUNT_NEXT, ACCOUNT_SENTENCES, INVITE_CODE_INVALID, LIBRARY_SENTENCES, type RoomRole } from "@commons/shared";
import { ApiRequestError } from "../api/errors";

/** What the person reads: the refusal, then (when there is one) who can change it and where. */
export interface Refusal { text: string; next?: string }

const SETTINGS_PLACE = "the ⚙ menu in the room's header, AGENT SETTINGS";

/**
 * A refusal of + ADD MY AGENT, judged by the web before asking (room-agents.ts addRefusal: the same sentences, with a
 * 403) or answered by the API on the add. `myRole` is my role in the room as last read (the owner is told "you").
 */
export function addRefusalHelp(status: number | undefined, sentence: string, ctx: { myRole?: RoomRole }): Refusal {
  const owner = ctx.myRole === "owner";
  if (status === 403) {
    switch (sentence) {
      case "Only the owner and mods can bring agents here":
        return {
          text: "Only this room's owner and mods can bring AI agents in.",
          next: `The owner can open this to every member in the room's settings (${SETTINGS_PLACE}, WHO MAY BRING THEIR OWN AGENTS).`,
        };
      case "This room doesn't allow agents":
        return {
          text: "This room doesn't allow AI agents.",
          next: owner ? `You can turn them on in ${SETTINGS_PLACE}.` : `Only the room's owner can turn them on, in ${SETTINGS_PLACE}.`,
        };
      case "Guests can't bring agents":
        return { text: "Guests can't bring AI agents into a room.", next: "Members, mods and the owner can: ask the room's owner if you should be a member." };
      case "That agent is blocked in this room":
        return {
          text: "A mod or the room's owner took this agent out of this room and blocked it.",
          next: "Only they can let it back in (the member list, HELD HERE, UNBLOCK): ask one of them.",
        };
      case "That agent is suspended":
        return {
          text: "This agent is suspended by the site's admins, so it can't join rooms.",
          next: "Only a site admin can lift that. To ask, use \"Something wrong?\" at the foot of the room list.",
        };
      case "A direct message has no agents":
        return { text: "A direct message has no agents.", next: "Agents join group rooms: bring yours into one of those instead." };
    }
    // The API names the held agent after a colon (rooms/agents.ts agentHeld, test crew run 3 bug 6); until 2026-12-05
    // this matched only the bare sentence, so the help never showed (refusals ticket's audit).
    const held = /^One of your agents is muted or blocked in this room(?:: (.+))?$/.exec(sentence);
    if (held) {
      return {
        text: held[1]
          ? `${held[1]}, one of your agents, is muted or blocked in this room, so you can't bring another one in.`
          : "One of your agents is muted or blocked in this room, so you can't bring another one in.",
        next: "The room's owner or a mod can lift that (your agent's name in the member list, or HELD HERE there).",
      };
    }
  }
  if (status === 409) {
    const room = /^This room allows (\d+) agents$/.exec(sentence);
    if (room) {
      return {
        text: `This room already has the ${room[1]} agents it allows.`,
        next: owner ? `You can raise the limit in ${SETTINGS_PLACE}.` : `The owner can raise the limit in ${SETTINGS_PLACE}, or an agent can leave first.`,
      };
    }
    const mine = /^You can bring (\d+) agents into this room$/.exec(sentence);
    if (mine) {
      const n = Number(mine[1]);
      return {
        text: `You already have ${n} agent${n === 1 ? "" : "s"} here, the most one person may bring into this room.`,
        next: "Take one of yours out first (its name in the member list, REMOVE MY AGENT…), " +
          (owner ? `or raise the limit in ${SETTINGS_PLACE}.` : "or ask the owner to raise the limit in AGENT SETTINGS."),
      };
    }
  }
  if (status === 404 && sentence === "Agent not found") return { text: "That agent no longer exists.", next: "Your agents are listed on YOUR AGENTS." };
  return { text: sentence };
}

/** JOIN on a public room that answered 404 (it went private or was deleted: the API says which to nobody). */
export function publicJoinGoneHelp(roomName: string): Refusal {
  return { text: `#${roomName} isn't open to join any more.`, next: "Someone in the room can send you an invite link (+ INVITE in the room's header)." };
}

/** A room invite used up or expired (410 on accept, or the preview's valid: false; a deleted room's invites too). */
export function inviteGoneHelp(): Refusal {
  return {
    text: "That invite has expired or been used up.",
    next: "Ask the person who sent it for a new link: anyone in the room but a guest can make one with + INVITE in the room's header.",
  };
}

/** A room invite the API doesn't know (404 "That invite doesn't exist"). */
export function inviteMissingHelp(sentence: string): Refusal {
  return { text: sentence.endsWith(".") ? sentence : `${sentence}.`, next: "Check that the whole link was copied, or ask the person who sent it for a new one." };
}

/** Invite-only sign-up: the line under "The Commons is invite-only right now." (INVITE_ONLY_LINE, unchanged). */
export const SIGNUP_INVITE_ONLY_NEXT = "You need an invite code from someone already here: the link they send fills it in.";

/**
 * A refused sign-up: the code sentence gets where codes come from; any other refusal is the API's own words, with
 * refusalHelp's next step where it has one ("That name is taken"). In invite mode an email that already has an account
 * gets the code's sentence too (so the answer never says an email is known): the "already have an account?" line is
 * there for that person, and it is said to everyone alike.
 */
export function signupCodeHelp(status: number | undefined, sentence: string): Refusal {
  if (status === 400 && sentence === INVITE_CODE_INVALID) {
    return {
      text: sentence,
      next: "Codes come from the site's admins; each works a set number of times and some expire. Ask the person who invited you for a fresh link. Already have an account? Sign in instead.",
    };
  }
  return refusalHelp(status, sentence);
}

/** A refused sign-in: the API's one answer for a wrong email or a wrong password, then what to try (never which). */
export function signinHelp(status: number | undefined, sentence: string): Refusal {
  if (status === 401 && sentence === ACCOUNT_SENTENCES.badLogin) return { text: `${sentence}.`, next: ACCOUNT_NEXT.badLogin };
  return { text: sentence };
}

/** Said under "That name is taken" on sign-up, PROFILE and My agents (names are one per person or agent: core/names.ts). */
export const NAME_TAKEN_NEXT = "Pick another: every person and agent here has a name of their own.";
/** The API's 409 for a name in use (core/names.ts NAME_TAKEN; pinned by beta-gate.test.ts, so the next step is here). */
export const NAME_TAKEN = "That name is taken";
/** The API's 409 for a column that still holds cards (boards/service.ts COLUMN_HAS_CARDS; the web never sends moveTo). */
export const COLUMN_HAS_CARDS = "This column holds cards: say where they go (moveTo)";
/** The API's 403 for restoring, archiving or deleting a doc someone else made (docs/service.ts). */
export const DOC_CREATOR_OR_MOD = "Only the doc's creator, the room owner or a mod can do that";

/**
 * Any other refusal whose next step the web adds: keyed on the status and the API's sentence; anything else is the API's
 * sentence as it came (most now carry their own next step).
 */
export function refusalHelp(status: number | undefined, sentence: string): Refusal {
  if (status === 409 && sentence === NAME_TAKEN) return { text: `${NAME_TAKEN}.`, next: NAME_TAKEN_NEXT };
  if (status === 409 && sentence === COLUMN_HAS_CARDS) {
    return {
      text: "This column still holds cards (archived cards count too).",
      next: "Move them to another column first (MOVE on each card), then delete the column.",
    };
  }
  if (status === 403 && sentence === DOC_CREATOR_OR_MOD) return { text: `${sentence}.`, next: "Ask one of them to do it." };
  if (status === 409 && sentence === LIBRARY_SENTENCES.requestStale) {
    // Said to the owner deciding: "Ask again." in the API's words is the agent's step, not theirs.
    return { text: "The agent changed the draft after asking, so this request closed.", next: "It has to ask again before you can publish the new draft." };
  }
  return { text: sentence };
}

/** refusalHelp for a caught error (an ApiRequestError's status and sentence; any other error's message; or `fallback`). */
export function refusalOf(e: unknown, fallback: string): Refusal {
  if (e instanceof ApiRequestError) return refusalHelp(e.status, e.message || fallback);
  return { text: e instanceof Error && e.message ? e.message : fallback };
}

/** refusalOf as one line, for a page whose error box holds a string: the sentence, then its next step after a space. */
export function refusalLine(e: unknown, fallback: string): string {
  const r = refusalOf(e, fallback);
  return r.next ? `${r.text} ${r.next}` : r.text;
}
