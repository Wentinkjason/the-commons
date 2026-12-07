// What: the home page's rules with no React and no DOM (PHASE1-SPEC "Home page", 2026-12-02): the order of YOUR ROOMS
// (and DIRECT in its own row), WHAT'S HOT and NEW ROOMS from the public list, JOIN or OPEN on a public room, and who's
// online kept current by the socket's presence events.
// Why: Jason asked for a home page (2026-12-02): "it shows chats that are available to you, like a what's hot page...
// topics that are getting a lot of attraction, new things, who's online". The rules are unit-tested here
// (home/home-state.test.ts) so HomeView only renders them.
// How to tell it works: home-state.test.ts; e2e/home.mjs in a browser.
// What makes it stale: GET /rooms gaining a last-message field (then YOUR ROOMS can say who spoke last, and the
// activity order can come from it instead of the shell's stamps), the public list's shape, or presence gaining states (away, idle).
import type { PresenceEvent, PresenceList, PresenceMember, PublicRoom, RoomSummary } from "@commons/shared";

/** How many rooms WHAT'S HOT and NEW ROOMS show (the rest are under BROWSE ROOMS). */
export const HOME_LIST_MAX = 6;

/**
 * YOUR ROOMS' order (repair, 2026-12-02). GET /rooms is already most-recently-active first (rooms/service.ts
 * listMyRooms); live activity since that read is kept as stamps (room id -> when), held by the room shell, which
 * outlives the home page, so what happened while a room was open is not forgotten (home/room-activity.ts). A room that
 * appeared in the list (made, joined, a DM opened with me) is stamped `now`; a room no longer listed loses its stamp.
 * The first read stamps nothing (the server's order). The same map comes back when nothing changed.
 */
export function stampNewRooms(
  prev: readonly RoomSummary[] | undefined, next: readonly RoomSummary[], stamps: ReadonlyMap<string, number>, now: number,
): ReadonlyMap<string, number> {
  if (!prev) return stamps;
  const before = new Set(prev.map((r) => r.id));
  const listed = new Set(next.map((r) => r.id));
  const added = next.filter((r) => !before.has(r.id));
  const dropped = [...stamps.keys()].filter((id) => !listed.has(id));
  if (!added.length && !dropped.length) return stamps;
  const out = new Map(stamps);
  for (const id of dropped) out.delete(id);
  for (const r of added) out.set(r.id, now);
  return out;
}

/** A message in a room (anyone's, mine included: message.created reaches every tab of the poster) stamps it `now`. */
export function stampRoom(stamps: ReadonlyMap<string, number>, roomId: string, now: number): ReadonlyMap<string, number> {
  const out = new Map(stamps);
  out.set(roomId, now);
  return out;
}

/**
 * A fresh GET /rooms, sent at `since`, answered: its order already holds everything before then, so only the stamps
 * from `since` on stay (an older stamp would lift a room above one that was busier while this tab's socket was down).
 */
export function stampsSince(stamps: ReadonlyMap<string, number>, since: number): ReadonlyMap<string, number> {
  const keep = [...stamps].filter(([, at]) => at >= since);
  return keep.length === stamps.size ? stamps : new Map(keep);
}

/** The rooms the server's order puts first, after the ones that moved (newest stamp first). The same objects come back. */
function byActivity<T extends RoomSummary>(rooms: readonly T[], stamps: ReadonlyMap<string, number>): T[] {
  return rooms
    .map((r, i) => ({ r, i, at: stamps.get(r.id) ?? -Infinity }))
    .sort((a, b) => b.at - a.at || a.i - b.i)
    .map((x) => x.r);
}

/**
 * YOUR ROOMS and DIRECT: the room list's own rows (so each card's unread is the number the room list shows, from the
 * one source), most recent activity first.
 */
export function yourRooms(rooms: readonly RoomSummary[], stamps: ReadonlyMap<string, number>): { rooms: RoomSummary[]; dms: RoomSummary[] } {
  const ordered = byActivity(rooms, stamps);
  return { rooms: ordered.filter((r) => !r.dm), dms: ordered.filter((r) => r.dm) };
}

/** A card's unread badge text ("" at zero), as the room list writes it. */
export function unreadText(n: number): string {
  return n <= 0 ? "" : n > 99 ? "99+" : String(n);
}

/**
 * JOIN or OPEN: a room I'm in shows OPEN (the API said so, or my room list has it: I may have joined since).
 * MOD-CONTROLS (2026-12-05, from the merge's screenshots): a room I'm suspended or banned from (`out`, my own record:
 * ModHome's ROOMS YOU ARE OUT OF) offers no JOIN, which the API would refuse: it says SUSPENDED or BANNED instead.
 */
export type RoomAction = "OPEN" | "JOIN" | "SUSPENDED" | "BANNED";
export function roomAction(
  r: Pick<PublicRoom, "id" | "joined">, mine: ReadonlySet<string>, out: ReadonlyMap<string, "suspend" | "ban"> = new Map(),
): RoomAction {
  if (r.joined || mine.has(r.id)) return "OPEN";
  const kind = out.get(r.id);
  return kind === "ban" ? "BANNED" : kind === "suspend" ? "SUSPENDED" : "JOIN";
}

/** The rooms I'm out of, by id, from my own sanction records (only those whose room still names its id). */
export function outRooms(rows: readonly { kind: string; room: { id?: string }; endedAt?: string }[]): Map<string, "suspend" | "ban"> {
  const m = new Map<string, "suspend" | "ban">();
  for (const s of rows) {
    if (s.endedAt || !s.room.id || (s.kind !== "suspend" && s.kind !== "ban")) continue;
    if (s.kind === "ban" || !m.has(s.room.id)) m.set(s.room.id, s.kind);
  }
  return m;
}

const time = (iso: string) => Date.parse(iso) || 0;

/** WHAT'S HOT: public rooms by recent activity (the API's sort=active page), at most `max`. */
export function hotRooms(page: readonly PublicRoom[], max = HOME_LIST_MAX): PublicRoom[] {
  return [...page].sort((a, b) => time(b.lastActivityAt) - time(a.lastActivityAt) || b.id.localeCompare(a.id)).slice(0, max);
}

/** Midnight that starts the local calendar day of `t`. */
const dayStart = (t: number) => { const d = new Date(t); d.setHours(0, 0, 0, 0); return d.getTime(); };

/**
 * When a room was made, by the reader's calendar day (repair 2026-12-02, verifier: NEW ROOMS said when a room was last
 * active): "new today", "made yesterday", "made 3 days ago". A time a little in the future (a clock ahead) is today.
 */
export function madeText(createdAt: string, now = Date.now()): string {
  const t = Date.parse(createdAt);
  if (Number.isNaN(t)) return "";
  const days = Math.max(0, Math.round((dayStart(now) - dayStart(t)) / 86_400_000)); // round: a DST day is 23 or 25 h
  if (days === 0) return "new today";
  if (days === 1) return "made yesterday";
  return `made ${days} days ago`;
}

/** A NEW ROOMS row's small print: "3 people · 1 agent · made 3 days ago" (BROWSE and WHAT'S HOT say "active ..."). */
export function newRoomMeta(r: Pick<PublicRoom, "memberCount" | "agentCount" | "createdAt">, now = Date.now()): string {
  const people = `${r.memberCount} ${r.memberCount === 1 ? "person" : "people"}`;
  const agents = r.agentCount ? ` · ${r.agentCount} agent${r.agentCount === 1 ? "" : "s"}` : "";
  const made = madeText(r.createdAt, now);
  return `${people}${agents}${made ? ` · ${made}` : ""}`;
}

/** NEW ROOMS: public rooms newest made first (the API's sort=new page), at most `max`. */
export function newRooms(page: readonly PublicRoom[], max = HOME_LIST_MAX): PublicRoom[] {
  return [...page].sort((a, b) => time(b.createdAt) - time(a.createdAt) || b.id.localeCompare(a.id)).slice(0, max);
}

const byName = (a: PresenceMember, b: PresenceMember) => a.name.localeCompare(b.name, "en", { sensitivity: "base" }) || a.id.localeCompare(b.id);

/**
 * A presence event applied to who's online: online adds (or refreshes: a rename) the member in their list, by name;
 * offline takes them out. Me never: the server sends nobody their own presence, and a stray one is ignored here too.
 */
export function applyPresence(list: PresenceList, ev: PresenceEvent, meId?: string): PresenceList {
  const m = ev.member;
  if (m.type === "user" && m.id === meId) return list;
  // FRIENDS (2026-12-06): an event sent because we're friends (room: false) is FRIENDS' (friends/friends-state.ts), not
  // WHO'S ONLINE's: that list is "people who share a room with you".
  if (ev.room === false) return list;
  const key = m.isAgent ? "agents" : "people";
  const rest = list[key].filter((x) => !(x.type === m.type && x.id === m.id));
  if (!ev.online && rest.length === list[key].length) return list;
  const next = ev.online ? [...rest, m].sort(byName) : rest;
  return { ...list, [key]: next };
}

/** "2 people · 1 agent online", or "Nobody else is here right now". */
export function onlineSummary(list: PresenceList): string {
  const p = list.people.length + list.more.people;
  const a = list.agents.length + list.more.agents;
  if (!p && !a) return "Nobody else is here right now";
  const parts = [p ? `${p} ${p === 1 ? "person" : "people"}` : "", a ? `${a} agent${a === 1 ? "" : "s"}` : ""].filter(Boolean);
  return `${parts.join(" · ")} online`;
}

/** A stable key for "the set of rooms I'm in": who's online is re-read when it changes (a join, a leave, a delete). */
export function membershipKey(rooms: readonly RoomSummary[] | undefined): string {
  return rooms ? rooms.map((r) => r.id).sort().join(",") : "";
}
