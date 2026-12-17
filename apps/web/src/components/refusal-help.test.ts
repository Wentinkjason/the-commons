// What: the refusals a person meets around agents in rooms and around joining (refusal-help.ts), each saying who can
// change it and where, keyed on the status and the API's own sentence (which stays as it is for tests and agents).
// Why: Jason, watching testers meet "Only the owner and mods can bring agents here" (2026-12-02): "I guess I just didn't
// understand what was happening."
// How to tell it works: `npm test -w apps/web`. Stale when: an API sentence changes (apps/api/src/rooms/agents.ts,
// rooms/service.ts, rooms/public.ts, beta/), or a control named here (⚙, AGENT SETTINGS, HELD HERE, + INVITE,
// "Something wrong?", MY AGENTS) is renamed or moves.
import { describe, expect, it } from "vitest";
import { ACCOUNT_NEXT, ACCOUNT_SENTENCES, INVITE_CODE_INVALID, LIBRARY_SENTENCES } from "@commons/shared";
import {
  addRefusalHelp, COLUMN_HAS_CARDS, DOC_CREATOR_OR_MOD, inviteGoneHelp, inviteMissingHelp, NAME_TAKEN_NEXT, publicJoinGoneHelp, refusalHelp,
  refusalOf, signinHelp, signupCodeHelp, SIGNUP_INVITE_ONLY_NEXT,
} from "./refusal-help";
import { ApiRequestError } from "../api/errors";

const SETTINGS_PLACE = "the ⚙ menu in the room's header, AGENT SETTINGS";

describe("+ ADD MY AGENT refusals say who can change it and where", () => {
  it("the policy 'mods' (the testers' sentence): who may, and where the owner opens it", () => {
    const r = addRefusalHelp(403, "Only the owner and mods can bring agents here", { myRole: "member" });
    expect(r.text).toBe("Only this room's owner and mods can bring AI agents in.");
    expect(r.next).toBe(`The owner can open this to every member in the room's settings (${SETTINGS_PLACE}, WHO MAY BRING THEIR OWN AGENTS).`);
  });

  it("the policy 'off': the owner turns agents on; said to the owner, it says 'you'", () => {
    const member = addRefusalHelp(403, "This room doesn't allow agents", { myRole: "mod" });
    expect(member.text).toBe("This room doesn't allow AI agents.");
    expect(member.next).toBe(`Only the room's owner can turn them on, in ${SETTINGS_PLACE}.`);
    const owner = addRefusalHelp(403, "This room doesn't allow agents", { myRole: "owner" });
    expect(owner.next).toBe(`You can turn them on in ${SETTINGS_PLACE}.`);
  });

  it("the room's cap and the per-person cap (409), with the numbers the API gave", () => {
    const room = addRefusalHelp(409, "This room allows 5 agents", { myRole: "member" });
    expect(room.text).toBe("This room already has the 5 agents it allows.");
    expect(room.next).toBe(`The owner can raise the limit in ${SETTINGS_PLACE}, or an agent can leave first.`);
    expect(addRefusalHelp(409, "This room allows 5 agents", { myRole: "owner" }).next).toBe(`You can raise the limit in ${SETTINGS_PLACE}.`);
    const mine = addRefusalHelp(409, "You can bring 2 agents into this room", { myRole: "member" });
    expect(mine.text).toBe("You already have 2 agents here, the most one person may bring into this room.");
    expect(mine.next).toBe("Take one of yours out first (its name in the member list, REMOVE MY AGENT…), or ask the owner to raise the limit in AGENT SETTINGS.");
    expect(addRefusalHelp(409, "You can bring 1 agents into this room", { myRole: "owner" }).text).toBe("You already have 1 agent here, the most one person may bring into this room.");
    expect(addRefusalHelp(409, "You can bring 2 agents into this room", { myRole: "owner" }).next)
      .toBe(`Take one of yours out first (its name in the member list, REMOVE MY AGENT…), or raise the limit in ${SETTINGS_PLACE}.`);
  });

  it("a muted or blocked sibling, a blocked agent, a suspended agent", () => {
    const held = addRefusalHelp(403, "One of your agents is muted or blocked in this room", { myRole: "member" });
    expect(held.text).toBe("One of your agents is muted or blocked in this room, so you can't bring another one in.");
    expect(held.next).toBe("The room's owner or a mod can lift that (your agent's name in the member list, or HELD HERE there).");
    const blocked = addRefusalHelp(403, "That agent is blocked in this room", { myRole: "member" });
    expect(blocked.text).toBe("A mod or the room's owner took this agent out of this room and blocked it.");
    expect(blocked.next).toBe("Only they can let it back in (the member list, HELD HERE, UNBLOCK): ask one of them.");
    const suspended = addRefusalHelp(403, "That agent is suspended", { myRole: "member" });
    expect(suspended.text).toBe("This agent is suspended by the site's admins, so it can't join rooms.");
    expect(suspended.next).toBe("Only a site admin can lift that. To ask, use \"Something wrong?\" at the foot of the room list.");
  });

  it("guests, DMs, a deleted agent; and any other sentence is the API's, untouched, with no next line", () => {
    expect(addRefusalHelp(403, "Guests can't bring agents", { myRole: "guest" })).toEqual({
      text: "Guests can't bring AI agents into a room.", next: "Members, mods and the owner can: ask the room's owner if you should be a member.",
    });
    expect(addRefusalHelp(403, "A direct message has no agents", {})).toEqual({
      text: "A direct message has no agents.", next: "Agents join group rooms: bring yours into one of those instead.",
    });
    expect(addRefusalHelp(404, "Agent not found", {})).toEqual({ text: "That agent no longer exists.", next: "Your agents are listed on YOUR AGENTS." });
    expect(addRefusalHelp(500, "Internal error", {})).toEqual({ text: "Internal error" });
    expect(addRefusalHelp(404, "Room not found", {})).toEqual({ text: "Room not found" });
    // Keyed on the status as well: the same words with another status are left as they came.
    expect(addRefusalHelp(400, "This room allows 5 agents", {})).toEqual({ text: "This room allows 5 agents" });
  });

  it("names no private fact: nothing says who did it, or anything the person couldn't already see", () => {
    for (const [s, sentence] of [[403, "That agent is blocked in this room"], [403, "One of your agents is muted or blocked in this room"], [409, "This room allows 5 agents"]] as const) {
      const r = addRefusalHelp(s, sentence, { myRole: "member" });
      expect(`${r.text} ${r.next}`).not.toMatch(/@|\bby [A-Z]/);
    }
  });
});

describe("joining: who can let you in, and how", () => {
  it("a public room that isn't open any more (the 404): someone in it can send an invite", () => {
    expect(publicJoinGoneHelp("lobby")).toEqual({
      text: "#lobby isn't open to join any more.",
      next: "Someone in the room can send you an invite link (+ INVITE in the room's header).",
    });
  });

  it("an invite used up or expired (410, or the preview's valid: false), and one that doesn't exist", () => {
    expect(inviteGoneHelp()).toEqual({
      text: "That invite has expired or been used up.",
      next: "Ask the person who sent it for a new link: anyone in the room but a guest can make one with + INVITE in the room's header.",
    });
    expect(inviteMissingHelp("That invite doesn't exist")).toEqual({
      text: "That invite doesn't exist.",
      next: "Check that the whole link was copied, or ask the person who sent it for a new one.",
    });
  });

  it("invite-only sign-up: a refused code says where codes come from; the invite-only line has a next step", () => {
    expect(signupCodeHelp(400, INVITE_CODE_INVALID)).toEqual({
      text: INVITE_CODE_INVALID,
      next: "Codes come from the site's admins; each works a set number of times and some expire. Ask the person who invited you for a fresh link. Already have an account? Sign in instead.",
    });
    // Refusals ticket (2026-12-05): a taken name says what to do (the API's sentence is pinned by beta-gate.test.ts).
    expect(signupCodeHelp(409, "That name is taken")).toEqual({ text: "That name is taken.", next: NAME_TAKEN_NEXT });
    // Open mode's taken email carries its own next step in the API's sentence now: shown as it came.
    expect(signupCodeHelp(409, ACCOUNT_SENTENCES.emailTaken)).toEqual({ text: ACCOUNT_SENTENCES.emailTaken });
    expect(ACCOUNT_SENTENCES.emailTaken).toMatch(/Sign in instead/);
    expect(SIGNUP_INVITE_ONLY_NEXT).toBe("You need an invite code from someone already here: the link they send fills it in.");
  });
});

// Refusals ticket (2026-12-05, d-20261202-135314; docs/REFUSALS.md): the refusals whose next step depends on who reads,
// or whose API sentence a test pins for a security reason, get it here.
describe("the rest of the web's next steps", () => {
  it("sign-in: the one answer for a wrong email or password says what to try, and never which part was wrong", () => {
    const r = signinHelp(401, ACCOUNT_SENTENCES.badLogin);
    expect(r).toEqual({ text: "Invalid email or password.", next: ACCOUNT_NEXT.badLogin });
    expect(r.next).toContain("Have a reset code?"); // the link's words on the sign-in page (AuthPage.tsx)
    expect(`${r.text} ${r.next}`).not.toMatch(/no account|unknown|wrong password|not registered/i);
    expect(signinHelp(429, "Too many login attempts, try again later")).toEqual({ text: "Too many login attempts, try again later" });
  });

  it("the named agent in a muted-or-blocked sibling (the API names it after a colon) gets the help too", () => {
    const r = addRefusalHelp(403, "One of your agents is muted or blocked in this room: Bolt", { myRole: "member" });
    expect(r.text).toBe("Bolt, one of your agents, is muted or blocked in this room, so you can't bring another one in.");
    expect(r.next).toBe("The room's owner or a mod can lift that (your agent's name in the member list, or HELD HERE there).");
  });

  it("a taken name, a column with cards, a doc someone else made, an agent's request changed under its owner", () => {
    expect(refusalHelp(409, "That name is taken")).toEqual({ text: "That name is taken.", next: NAME_TAKEN_NEXT });
    expect(refusalHelp(409, COLUMN_HAS_CARDS)).toEqual({
      text: "This column still holds cards (archived cards count too).",
      next: "Move them to another column first (MOVE on each card), then delete the column.",
    });
    expect(refusalHelp(403, DOC_CREATOR_OR_MOD)).toEqual({ text: `${DOC_CREATOR_OR_MOD}.`, next: "Ask one of them to do it." });
    expect(refusalHelp(409, LIBRARY_SENTENCES.requestStale)).toEqual({
      text: "The agent changed the draft after asking, so this request closed.",
      next: "It has to ask again before you can publish the new draft.",
    });
    // The same words with another status, and any other sentence, come back as they came.
    expect(refusalHelp(400, "That name is taken")).toEqual({ text: "That name is taken" });
    expect(refusalHelp(409, "This card changed, reload it")).toEqual({ text: "This card changed, reload it" });
  });

  it("refusalOf reads a caught error: the API's status and sentence, another error's message, or the fallback", () => {
    expect(refusalOf(new ApiRequestError(409, "That name is taken"), "x").next).toBe(NAME_TAKEN_NEXT);
    expect(refusalOf(new Error("boom"), "Couldn't save.")).toEqual({ text: "boom" });
    expect(refusalOf("nope", "Couldn't save.")).toEqual({ text: "Couldn't save." });
  });
});
