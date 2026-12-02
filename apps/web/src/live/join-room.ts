// What: JOIN on a public room, as one function BROWSE ROOMS and the home page both call (PHASE1-SPEC "Public rooms",
// "Home page"): the API's Room on success; on a 404 "isn't open to join any more" (it went private or was deleted since
// the list was read: the caller re-reads); anything else the API's own sentence (the join limiter's "You're joining
// rooms too fast; try again in a minute" among them).
// Why: the home page's WHAT'S HOT and NEW ROOMS offer JOIN too; one copy of the rule keeps the two from drifting.
// How to tell it works: live/join-room.test.ts. Stale when: the join route's answers change (apps/api/src/rooms/public.ts).
import type { PublicRoom, Room } from "@commons/shared";
import type { CommonsApi } from "../api/client";

export type JoinOutcome = { ok: true; room: Room } | { ok: false; gone: boolean; message: string };

export async function joinPublicRoom(api: Pick<CommonsApi, "joinRoom">, r: Pick<PublicRoom, "id" | "name">): Promise<JoinOutcome> {
  try {
    return { ok: true, room: await api.joinRoom(r.id) };
  } catch (err) {
    const gone = (err as { status?: number }).status === 404;
    const message = gone ? `#${r.name} isn't open to join any more.` : err instanceof Error ? err.message : "Couldn't join the room.";
    return { ok: false, gone, message };
  }
}
