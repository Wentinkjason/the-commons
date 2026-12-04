// What: the one JOIN rule BROWSE ROOMS and the home page share (live/join-room.ts).
// Why: the home page must not fork BrowseRooms' join (its 404 wording and the limiter's sentence).
// How to tell it works: `npm test -w apps/web`. Stale when: the join route's answers change.
import { describe, expect, it } from "vitest";
import { ApiRequestError } from "../api/errors";
import { joinPublicRoom } from "./join-room";

/** The API's sentence (apps/api/src/rooms/public.ts JOIN_TOO_FAST); the web shows whatever the API says. */
const JOIN_TOO_FAST_TEXT = "You're joining rooms too fast; try again in a minute";

const room = { id: "r1", name: "lobby", visibility: "public" as const, unread: 0, kind: "workspace" as const, myRole: "member" as const, createdAt: "2026-12-02T00:00:00Z" };

describe("joinPublicRoom", () => {
  it("answers the Room on success", async () => {
    expect(await joinPublicRoom({ joinRoom: async () => room }, room)).toEqual({ ok: true, room });
  });
  it("a 404 says the room isn't open to join any more, and marks it gone (the caller re-reads)", async () => {
    const out = await joinPublicRoom({ joinRoom: async () => { throw new ApiRequestError(404, "Room not found"); } }, room);
    expect(out).toEqual({
      ok: false, gone: true, message: "#lobby isn't open to join any more.",
      next: "Someone in the room can send you an invite link (+ INVITE in the room's header).", // repair 2026-12-02
    });
  });
  it("the join limiter's 429 passes its own sentence through", async () => {
    const out = await joinPublicRoom({ joinRoom: async () => { throw new ApiRequestError(429, JOIN_TOO_FAST_TEXT); } }, room);
    expect(out).toEqual({ ok: false, gone: false, message: JOIN_TOO_FAST_TEXT });
  });
});
