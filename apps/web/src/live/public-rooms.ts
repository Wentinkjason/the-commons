// What: the web's rules for public rooms (PHASE1-SPEC S2 "Public rooms", 2026-12-02), with no React and no DOM: what a
// room.updated event does to the room list and the open room, the system line it draws in the feed ("This room is now
// public" / "private", drawn from the event the way join lines are: the API stores no system lines), the header's
// PUBLIC / PRIVATE tag, a BROWSE row's small print, and the words of the owner's MAKE PUBLIC confirm.
// Why: Jason asked for "a toggle to make a room private or public" (2026-12-02); these rules are unit-tested here
// (live/public-rooms.test.ts) so the components only render them.
// How to tell it works: public-rooms.test.ts, and e2e/public-rooms.mjs in a browser (the owner's confirm, BROWSE,
// JOIN, the tag changing live on the other member's screen).
// What makes it stale: the API's warning sentence (PUBLIC_ROOM_WARNING, shared) or RoomUpdatedEvent changing, or Phase 3
// B1's stored system lines (then the feed should read the stored line instead of drawing one).
// UPLOADS-SPEC F1g (2026-12-03): with files on, the notice, the confirm and BROWSE's subtitle say files too (`files`:
// whether this person's files config is on; off, every sentence is as it was).
import {
  FILES_SENTENCES, PUBLIC_ROOM_WARNING,
  type MessageView, type PublicRoom, type Room, type RoomSummary, type RoomUpdatedEvent, type RoomVisibility,
} from "@commons/shared";

/** A room.updated event: the listed row and the open room take the new visibility (others are untouched).
 * What a change needs: the room and its visibility now (a room.updated event's data, or the switch's own answer). */
export type VisibilityChange = Pick<RoomUpdatedEvent, "roomId" | "visibility">;
export function applyRoomUpdated<T extends RoomSummary>(rooms: T[] | undefined, ev: VisibilityChange): T[] | undefined {
  if (!rooms?.some((r) => r.id === ev.roomId && r.visibility !== ev.visibility)) return rooms;
  return rooms.map((r) => (r.id === ev.roomId ? { ...r, visibility: ev.visibility } : r));
}
export function applyRoomUpdatedToRoom<T extends RoomSummary>(room: T | undefined, ev: VisibilityChange): T | undefined {
  return room && room.id === ev.roomId && room.visibility !== ev.visibility ? { ...room, visibility: ev.visibility } : room;
}

/**
 * Repair (2026-12-02, verifier): rooms a re-read list (GET /rooms after a reconnect) shows as public that the list held
 * before had private. A tab whose socket was down missed their room.updated, so it heard nothing; HomePage tells it.
 */
export function wentPublic(before: RoomSummary[] | undefined, after: RoomSummary[]): RoomSummary[] {
  if (!before) return [];
  return after.filter((r) => r.visibility === "public" && before.some((b) => b.id === r.id && b.visibility === "private"));
}

/**
 * The page's notice when rooms of mine went public and no feed line showed it (the room wasn't open, or the tab missed
 * the event): who can now read what. `private` only arises for the open room's missed change.
 */
export function visibilityNotice(names: string[], v: RoomVisibility, files = false): string {
  const rooms = names.map((n) => `#${n}`).join(", ");
  const are = names.length === 1 ? "is" : "are";
  return v === "public"
    ? `${rooms} ${are} now public: anyone signed in can find ${names.length === 1 ? "it" : "them"} under BROWSE ROOMS, join, and read everything already said${files ? " and see every file" : ""}.`
    : `${rooms} ${are} now private: everyone already in stays, and new people need an invite.`;
}

/** The feed's line for a room.updated event (client-only, like join and leave lines). `at` is the event's time. */
export function visibilityLine(roomId: string, ev: RoomUpdatedEvent, at: string): MessageView {
  const kind = ev.visibility === "public" ? "room.public" : "room.private";
  return { id: `sys:${kind}:${at}`, roomId, author: ev.by, body: "", createdAt: at, system: { kind, actor: ev.by } };
}

/** The words of that line, as the dialog box shows them (upper-cased there). */
export function visibilityLineText(kind: "room.public" | "room.private"): string {
  return kind === "room.public" ? "This room is now public" : "This room is now private";
}

/** The room header's tag: PUBLIC or PRIVATE; none on a direct message (always private, nothing to switch). */
export function visibilityTag(room: Pick<Room, "visibility" | "dm">): "PUBLIC" | "PRIVATE" | null {
  if (room.dm) return null;
  return room.visibility === "public" ? "PUBLIC" : "PRIVATE";
}

/** The tag's hover and screen-reader text. */
export function visibilityTagTitle(v: RoomVisibility): string {
  return v === "public"
    ? "Public: anyone signed in can find this room under BROWSE ROOMS and join it"
    : "Private: people join only with an invite";
}

/** What the owner's MAKE PUBLIC confirm says: the API's own sentence, then what it means here. */
export function makePublicWarning(roomName: string, files = false): string[] {
  return [
    `${PUBLIC_ROOM_WARNING}.`,
    `Anyone signed in can find #${roomName} under BROWSE ROOMS and join it without an invite, and they will see every message already in it, not only new ones.`,
    "You can make it private again at any time: everyone already in stays, and nobody new can join.",
    // F1e: making it public sets who can add files to the owner and mods, in the same step.
    ...(files ? [FILES_SENTENCES.publicFilesLine] : []),
  ];
}

/** What MAKE PRIVATE says (no confirm needed: it takes nothing away from anyone in the room). */
export function makePrivateNote(roomName: string): string {
  return `#${roomName} is private now: everyone already in stays, and new people need an invite.`;
}

function ago(iso: string, now: number): string {
  const s = Math.max(0, Math.round((now - Date.parse(iso)) / 1000));
  if (s < 60) return "just now";
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h} h ago`;
  const d = Math.round(h / 24);
  return `${d} day${d === 1 ? "" : "s"} ago`;
}

/** A BROWSE row's small print: "3 people · 1 agent · active 5 min ago". */
export function publicRoomMeta(r: Pick<PublicRoom, "memberCount" | "agentCount" | "lastActivityAt">, now = Date.now()): string {
  const people = `${r.memberCount} ${r.memberCount === 1 ? "person" : "people"}`;
  const agents = r.agentCount ? ` · ${r.agentCount} agent${r.agentCount === 1 ? "" : "s"}` : "";
  return `${people}${agents} · active ${ago(r.lastActivityAt, now)}`;
}

/** BROWSE ROOMS' subtitle. */
export const browseSubtitle = (files = false) =>
  `Public rooms: anyone signed in can join and read everything said in them${files ? " and see every file in them" : ""}.`;

/** Pages of the list joined in order, each room once (a later page never repeats one, but a reload might). */
export function mergePublicPages(prev: PublicRoom[], next: PublicRoom[]): PublicRoom[] {
  const seen = new Set(prev.map((r) => r.id));
  return [...prev, ...next.filter((r) => !seen.has(r.id))];
}
