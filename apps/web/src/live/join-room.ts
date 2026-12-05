// What: JOIN on a public room, as one function BROWSE ROOMS and the home page both call (PHASE1-SPEC "Public rooms",
// "Home page"): the API's Room on success; on a 404 "isn't open to join any more" (it went private or was deleted since
// the list was read: the caller re-reads); anything else the API's own sentence (the join limiter's "You're joining
// rooms too fast; try again in a minute" among them).
// Why: the home page's WHAT'S HOT and NEW ROOMS offer JOIN too; one copy of the rule keeps the two from drifting.
// How to tell it works: live/join-room.test.ts. Stale when: the join route's answers change (apps/api/src/rooms/public.ts).
// Repair (2026-12-02, testers): the 404 also says what to do next (someone in the room can send an invite link:
// components/refusal-help.ts publicJoinGoneHelp), as `next`; the limiter's 429 already says it ("try again in a minute").
import type { PublicRoom, Room } from "@commons/shared";
import type { CommonsApi } from "../api/client";
import { publicJoinGoneHelp } from "../components/refusal-help";
import { modRefusalHelp } from "../components/mod-rules";

export type JoinOutcome = { ok: true; room: Room } | { ok: false; gone: boolean; message: string; next?: string };

export async function joinPublicRoom(api: Pick<CommonsApi, "joinRoom">, r: Pick<PublicRoom, "id" | "name">): Promise<JoinOutcome> {
  try {
    return { ok: true, room: await api.joinRoom(r.id) };
  } catch (err) {
    const gone = (err as { status?: number }).status === 404;
    if (gone) {
      const help = publicJoinGoneHelp(r.name);
      return { ok: false, gone, message: help.text, next: help.next };
    }
    // MOD-CONTROLS-SPEC (2026-12-04): a suspended or banned person's JOIN: the API's words, and the next line.
    if ((err as { status?: number }).status === 403 && err instanceof Error) {
      const help = modRefusalHelp(403, err.message);
      return { ok: false, gone, message: help.text, ...(help.next ? { next: help.next } : {}) };
    }
    return { ok: false, gone, message: err instanceof Error ? err.message : "Couldn't join the room." };
  }
}
