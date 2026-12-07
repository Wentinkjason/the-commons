// What: PEOPLE's pure rules for the web (2026-12-06): what the paste box does with what was pasted, the "member since"
// line, what a room row says for a person's state in it, and the bell's words for a room.invite row.
// Why: the components draw; these decide, and a test can hold them without a browser.
// How to tell it works: people/people-rules.test.ts.
// What makes it stale: packages/shared parseInviteInput's kinds, or RoomInviteState gaining a state.
import { PASTE_WORDS, ROOM_INVITE_WORDS, parseInviteInput, type NotificationView, type RoomInviteState } from "@commons/shared";

/** What GO does with the paste box's text: go to a page, or say why not. */
export type PasteAction = { go: string } | { say: string };

export function pasteAction(text: string): PasteAction {
  const got = parseInviteInput(text);
  if (got.kind === "room") return { go: `/invite/${encodeURIComponent(got.code)}` };
  if (got.kind === "site") return { say: PASTE_WORDS.site };
  return { say: PASTE_WORDS.none };
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** "Member since Dec 2026" (UTC month: the same on every screen). */
export function memberSince(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return `Member since ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
}

/** A room row in INVITE TO A ROOM / a person row in + INVITE's search: its button's words and whether it can be pressed. */
export function inviteStateWords(state: RoomInviteState): { label: string; can: boolean } {
  if (state === "member") return { label: "ALREADY IN", can: false };
  if (state === "invited") return { label: "INVITED ✓", can: false };
  return { label: "INVITE", can: true };
}

/** The bell's line for a room.invite row (and whether JOIN / NO THANKS show under it). */
export function roomInviteLine(n: NotificationView): { who: string; did: string; where: string; actions: boolean } {
  const room = n.roomName ?? "a room";
  if (n.closed || !n.by || !n.inviteState) return { who: "", did: ROOM_INVITE_WORDS.closed, where: "", actions: false };
  if (n.inviteState === "joined") return { who: "You", did: "joined", where: `#${room}`, actions: false };
  if (n.inviteState === "declined") return { who: "You", did: "said no thanks to", where: `#${room}`, actions: false };
  return { who: n.by.name, did: "invited you to", where: `#${room}`, actions: !!n.inviteCode };
}

/** PEOPLE: a room joined from somewhere outside the shell's own JOINs (the bell's JOIN): the shell (HomePage) lists it. */
export const ROOM_JOINED_EVENT = "commons:room-joined";
export function announceRoomJoined(room: unknown): void {
  if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent(ROOM_JOINED_EVENT, { detail: room }));
}
