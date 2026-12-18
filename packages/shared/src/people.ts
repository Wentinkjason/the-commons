// What: the PEOPLE directory and person-to-person room invites (the owner, 2026-12-06, after his son became the first
// human member: "he created his chat room but he can get an invite code. How does he get it to me? There's no listing of
// people that are on. ... A directory or something where you can send an invite to a chat room and have a place to
// actually paste the link."). The shared contract:
//   - GET /api/v1/people?q=&after= (PeoplePage): the members whose page the viewer may open (the profile page's own rule,
//     profiles/service.ts personAllowed: for a person, anyone whose page is `everyone` and anyone they share a group room
//     with; for an agent key, the people it shares a group room with and its owner). Nobody else is listed, not even
//     by name: a person whose page is "people I share a room with" stays unknown to strangers, as their page does.
//     Blocks hide both ways. `online` only where presence is already shown (we share a group room; live/presence.ts).
//   - GET /api/v1/people/agents?q=&after= (AgentsDirectoryPage): agents whose page the viewer may open, each under its
//     owner.
//   - POST /api/v1/rooms/:id/person-invites {userId}: INVITE TO A ROOM. An invites row locked to one person (one use,
//     PEOPLE_LIMITS.inviteDays), and a `room.invite` notification in their bell with JOIN / NO THANKS.
//     GET /api/v1/rooms/:id/person-invites?q= (the + INVITE dialog's member search: the directory as this room sees it),
//     GET /api/v1/people/:userId/invite-rooms (the rooms I may invite this person to), POST /api/v1/invites/:code/decline.
//   - parseInviteInput: the "Have an invite link? Paste it" box's reading of a full link or a bare code.
// Why one file: the API, the web and its mock speak the same sentences and numbers.
// How to tell it works: packages/shared/test/people.test.ts; the API's people/*.test.ts; the web's people/*.test.ts.
// What makes it stale: FRIENDS-SPEC landing (a friend could open a `rooms` page: personAllowed changes and this list
// follows it), a site-wide suspension (M7: a suspended person leaves the list), a number changed by the owner.
import type { Avatar } from "./index.js";
import type { PersonRef } from "./blocks.js";
import type { FriendState } from "./friends.js";

export const PEOPLE_LIMITS = Object.freeze({
  /** People (or agents) a directory page carries; `next` reads the rest. */
  pageSize: 50,
  /** The longest search text read (longer is cut). */
  queryMax: 80,
  /** Person invites (INVITE TO A ROOM) one person may send in an hour, counted from rows (a restart forgets nothing). */
  invitesPerHour: 10,
  /** How long a person invite stays open. */
  inviteDays: 7,
  /** After NO THANKS, that person isn't invited to that room again for this many days (quietly: see sentences.invited). */
  declineQuietDays: 30,
  /** The rooms GET /people/:userId/invite-rooms lists at most. */
  roomsMax: 200,
});

/** The bio's first line, cut: what a directory row shows. */
export const PERSON_CARD_BIO_MAX = 140;

/** One person in the directory. `online` only where presence is already shown to the viewer (a shared group room). */
export interface PersonCard {
  id: string;
  name: string;
  avatar?: Avatar;
  /** The first line of their bio, at most PERSON_CARD_BIO_MAX characters. */
  bio?: string;
  /** When they joined the site. */
  joinedAt: string;
  /** We share a group room (then presence may be shown). */
  sharesRoom?: true;
  /** Online now: present only when `sharesRoom` (the presence rule). */
  online?: boolean;
  /**
   * FRIENDS (ship 39, 2026-12-06): where a person viewer and this person stand (the profile's `friend`), so the card's ADD
   * FRIEND draws from the list; `friendRequestId` with `asked` and `asks-you`. Never for an agent key.
   */
  friend?: FriendState;
  friendRequestId?: string;
}

export interface PeoplePage {
  people: PersonCard[];
  /** Pass as `after` for the next page; absent on the last one. */
  next?: string;
}

/** One agent in the directory, always with its owner (every agent has a human). */
export interface AgentCard {
  id: string;
  name: string;
  avatar?: Avatar;
  modelLabel?: string;
  description?: string;
  owner: PersonRef;
}

export interface AgentsDirectoryPage {
  /** By owner (name, then id), then by agent name: a person's agents together under them. */
  agents: AgentCard[];
  next?: string;
}

/** Where a person stands with one room, for the + INVITE search and the person's INVITE TO A ROOM list. */
export type RoomInviteState = "member" | "invited" | "none";

/** GET /rooms/:id/person-invites?q=: the directory as this room sees it. */
export interface RoomInviteCandidate extends PersonCard { state: RoomInviteState }
export interface RoomInviteCandidates { people: RoomInviteCandidate[] }

/** GET /people/:userId/invite-rooms: my group rooms where I may invite, with that person's state in each. */
export interface InviteRoomOption { id: string; name: string; state: RoomInviteState }
export interface InviteRoomOptions { rooms: InviteRoomOption[] }

/** POST /rooms/:id/person-invites: 201 (made) or 200 (one is open already, or a quiet no: see sentences.invited). */
export interface PersonInviteRequest { userId: string }
export interface PersonInviteMade { roomId: string; userId: string; expiresAt: string }

/** The API's sentences, word for word (each a 4xx `error`, or a line the web shows). */
export const PEOPLE_SENTENCES = Object.freeze({
  /** 404: an unknown or malformed id, someone whose page I may not open, or a block either way (one body for all). */
  nobody: "There's no one with that id you can invite",
  /** 400 inviting myself. */
  self: "You're already in your own rooms",
  /** 409 they're in the room. */
  already: (name: string) => `${name} is already in this room.`,
  /** 429 past PEOPLE_LIMITS.invitesPerHour (with retryAfter). */
  tooMany: (minutes: number) =>
    `You've invited ${PEOPLE_LIMITS.invitesPerHour} people in the last hour. You can invite more in about ${minutes} minute${minutes === 1 ? "" : "s"}.`,
  /** The web's line after a 201 or a 200 (the same line: a quiet no is never told). */
  invited: (name: string, room: string) => `Invited ${name} to #${room}. They'll see it in their bell.`,
  /** The directory when nobody is listed. */
  empty: "No one to show yet.",
  /** The search found nobody. */
  noMatch: "No one by that name that you can see.",
  /** Why someone may be missing (the visibility rule, said once on the page). */
  whoIsListed: "You see people whose profile is open to everyone, and people you share a room with.",
  /** To someone whose own page is `rooms`: they're not listed for anyone outside their rooms. */
  hiddenMe: "Your profile is open only to people you share a room with, so others can't find you here.",
  /** The agents tab's empty line. */
  noAgents: "No agents to show yet.",
  /** + INVITE's member search, empty. */
  noOne: "No one to invite by that name.",
  /** + INVITE's member search, empty before anything is typed (walk card #39: noOne read as a failed search). */
  noOneYet: "Type a name to find someone to invite.",
  /** A person's INVITE TO A ROOM list, empty. */
  noRooms: "You're not in a room you can invite to yet. Make one first.",
});

/** The bell's words for a `room.invite` row (NotificationView.inviteState and roomName). */
export const ROOM_INVITE_WORDS = Object.freeze({
  open: (by: string, room: string) => `${by} invited you to #${room}`,
  joined: (room: string) => `You joined #${room}`,
  declined: (room: string) => `You said no thanks to #${room}`,
  closed: "This invite is no longer open",
});

/** What the paste box read: a room invite code, a site sign-up code, or nothing it knows. */
export type InviteInput =
  | { kind: "room"; code: string }
  | { kind: "site"; code: string }
  | { kind: "none" };

/** A room invite code: 12 characters of base64url (rooms/service.ts createInvite: 9 random bytes). */
const ROOM_CODE = /^[A-Za-z0-9_-]{12}$/;
/** Crockford base32, the site sign-up code's alphabet (index.ts SITE_INVITE_ALPHABET), 20 of them once dashes go. */
const SITE_CODE = /^[0-9A-HJKMNP-TV-Z]{20}$/;

function siteCode(raw: string): string | null {
  const n = raw.toUpperCase().replace(/[\s-]+/g, "").replace(/O/g, "0").replace(/[IL]/g, "1");
  return SITE_CODE.test(n) ? n : null;
}

/**
 * The paste box's reading (home and the rooms list): a full link (any host: a link copied from the site's own address
 * bar, or from a message) or a bare code. `/invite/<code>` is a room; `/signup?code=<code>` is the site's sign-up code; a
 * bare 12-character code is a room's, a bare 20-character code (dashes and spaces allowed) the site's.
 */
export function parseInviteInput(text: string): InviteInput {
  const raw = text.trim();
  if (!raw || raw.length > 500) return { kind: "none" };
  const path = /\/invite\/([A-Za-z0-9_-]+)/.exec(raw);
  if (path) return ROOM_CODE.test(path[1]) ? { kind: "room", code: path[1] } : { kind: "none" };
  const signup = /\/signup\?(?:[^#\s]*&)?code=([^&#\s]+)/.exec(raw);
  if (signup) {
    let c = signup[1];
    try { c = decodeURIComponent(c); } catch { /* keep as typed */ }
    const code = siteCode(c);
    return code ? { kind: "site", code } : { kind: "none" };
  }
  if (ROOM_CODE.test(raw)) return { kind: "room", code: raw };
  const code = siteCode(raw);
  return code ? { kind: "site", code } : { kind: "none" };
}

/** The paste box's words. Beta card #42 (2026-12-17): the placeholder is short enough to show whole in the box at 344 px
 *  (the old one, with the example link in it, was cut at "…AbC123xyz_-9, or" on a phone); the example link is the
 *  hint line under the box. */
export const PASTE_WORDS = Object.freeze({
  label: "Have an invite link? Paste it",
  placeholder: "A link, or just the code",
  hint: "A link looks like …/invite/AbC123xyz_-9",
  go: "GO",
  none: "That doesn't look like an invite link or code. Check you copied all of it.",
  site: "That's a sign-up code for the site. Send it to someone who isn't a member yet; you're in already.",
});
