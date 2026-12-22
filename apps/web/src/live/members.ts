// S7 live profile updates, web side: helpers (and one hook) the pages use to keep names and avatars current.
// WHY: an avatar change once only showed for others after a reload. The API now sends "member.updated"
// (data = that person's RoomMember for the room); these helpers fold it into member state, overlay my own
// profile (so my change shows for me at once, socket or not), and resolve a message author's CURRENT name
// and avatar from the member list (falling back to the name stored on the message).
// Works when: changing name/avatar on /profile (or in another tab/browser) updates the member panel, message
// names/avatars, quotes, typing line and @autocomplete without a refresh, for others AND for me (checked
// 2026-12-01 with two headless Chromes against the real API, one at phone width). PRESENCE-TURNS (2026-12-05): an
// agent's `presence` is sent on the members list only, so mergeMember keeps it across member.updated. Stale when:
// RoomMember gains presence fields member events start carrying (then mergeMember must stop preserving them), or authors
// can be something other than a room member (then authorShown needs another source).
import type { Author, Avatar, Me, Room, RoomMember, RoomSummary } from "@commons/shared";
import { useCallback, useEffect, useRef, type Dispatch, type SetStateAction } from "react";

const sameMember = (a: { type: string; id: string }, b: { type: string; id: string }) => a.type === b.type && a.id === b.id;

/**
 * Apply a member.updated payload to one member. Identity fields come from the server; presence fields
 * (inVoice, speaking, online) are client-side state the event doesn't carry, so they are kept.
 */
function mergeMember(old: RoomMember, next: RoomMember): RoomMember {
  const { inVoice, speaking, online, presence, presenceTurnHere, wake } = old;
  return {
    ...next,
    ...(inVoice !== undefined ? { inVoice } : {}),
    ...(speaking !== undefined ? { speaking } : {}),
    ...(online !== undefined ? { online } : {}),
    // PRESENCE-TURNS (2026-12-05): an agent's `presence` comes from the members list, never on the event; keep the
    // last one read until the panel's next re-read (RoomAgents.tsx useAgentPresence) unless the update carries one.
    // Card #21: its `presenceTurnHere` goes with it (kept with the kept presence, dropped with a new one).
    ...(next.presence === undefined && presence !== undefined ? { presence, ...(presenceTurnHere ? { presenceTurnHere } : {}) } : {}),
    // Patch 1 (2026-12-22): its `wake` comes from the members list too, never on the event; kept the same way.
    ...(next.wake === undefined && wake !== undefined ? { wake } : {}),
  };
}

/** Replace the matching member (by type + id). Unknown members are ignored: member.updated is not a join. */
export function applyMemberUpdate(members: RoomMember[], next: RoomMember): RoomMember[] {
  if (!members.some((m) => sameMember(m, next))) return members;
  return members.map((m) => (sameMember(m, next) ? mergeMember(m, next) : m));
}

/**
 * Keep one DM's dmWith current when that person changes their profile (any room's event carries it). A DM's
 * name is the other person's live name (S4: the server fills it in on read), so it follows too.
 */
export function applyMemberUpdateToRoom<R extends RoomSummary>(room: R, next: RoomMember): R {
  if (!room.dmWith || !sameMember(room.dmWith, next)) return room;
  return { ...room, name: next.name, dmWith: mergeMember(room.dmWith, next) };
}

/**
 * A member.updated about ME in the open room carries my role (a role change is live since 2026-12-02, verifier): the
 * room's myRole follows, so a new mod's tab gains its controls (and a demoted one loses them) without a reload. The same
 * room back when nothing changes.
 */
export function applyMyRole<R extends Pick<Room, "id" | "myRole">>(room: R | undefined, roomId: string, next: RoomMember, meId: string | undefined): R | undefined {
  if (!room || room.id !== roomId || next.type !== "user" || next.id !== meId || room.myRole === next.role) return room;
  return { ...room, myRole: next.role };
}

/** applyMemberUpdateToRoom over the room list (same array back when no DM row shows that person). */
export function applyMemberUpdateToRooms(rooms: RoomSummary[] | undefined, next: RoomMember): RoomSummary[] | undefined {
  if (!rooms?.some((r) => r.dmWith && sameMember(r.dmWith, next))) return rooms;
  return rooms.map((r) => applyMemberUpdateToRoom(r, next));
}

const sameAvatar = (a: Avatar | null | undefined, b: Avatar | null | undefined) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/** Overlay my current profile (auth state) on my own member entry. */
export function withMe(members: RoomMember[], me: Me | undefined): RoomMember[] {
  if (!me) return members;
  const i = members.findIndex((m) => m.type === "user" && m.id === me.id);
  if (i < 0) return members;
  const cur = members[i];
  if (cur.name === me.displayName && sameAvatar(cur.avatar, me.avatar)) return members;
  const { avatar: _old, ...rest } = cur;
  const mine: RoomMember = { ...rest, name: me.displayName, ...(me.avatar ? { avatar: me.avatar } : {}) };
  return members.map((m, j) => (j === i ? mine : m));
}

/**
 * My own profile changes, both ways, newest wins:
 *  - when auth's `me` changes (PATCH /me returned), my member entry takes it at once, socket or not;
 *  - when a member.updated about ME arrives that auth doesn't know yet (changed in another tab or device),
 *    `refreshMe` re-reads GET /me so the profile link and everything else catch up too.
 * Returns the handler to call with each member.updated payload.
 */
export function useMyProfileSync(
  me: Me | undefined,
  setMembers: Dispatch<SetStateAction<RoomMember[]>>,
  refreshMe: () => Promise<void>,
): (m: RoomMember) => void {
  useEffect(() => {
    if (me) setMembers((prev) => withMe(prev, me));
  }, [me, setMembers]);
  const meRef = useRef(me);
  meRef.current = me;
  return useCallback((m: RoomMember) => {
    const cur = meRef.current;
    if (!cur || m.type !== "user" || m.id !== cur.id) return;
    if (m.name !== cur.displayName || !sameAvatar(m.avatar, cur.avatar)) void refreshMe();
  }, [refreshMe]);
}

/** Members keyed for author lookup. */
export function memberIndex(members: RoomMember[]): Map<string, RoomMember> {
  return new Map(members.map((m) => [`${m.type}:${m.id}`, m]));
}

/** What to show for an author: their current name/avatar if still a member, else what the message stored. */
export function authorShown(a: Pick<Author, "type" | "id" | "name">, index: Map<string, RoomMember>): { name: string; avatar?: Avatar } {
  const m = index.get(`${a.type}:${a.id}`);
  return m ? { name: m.name, avatar: m.avatar } : { name: a.name };
}
