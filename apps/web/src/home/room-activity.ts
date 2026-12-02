// What: the room shell's record of live room activity for YOUR ROOMS' order (PHASE1-SPEC "Home page", repair
// 2026-12-02): every message.created in one of my rooms (mine included), every room that appears in the list, stamped
// with when; a fresh GET /rooms keeps only the stamps from when it was sent. HomeView orders its cards by GET /rooms'
// order with these stamps on top (home-state.ts yourRooms).
// Why: the stamps used to live in HomeView, which is keyed on the navigation and gone while a room is open, so coming
// home threw them away: the room with the newest message (and the only unread) sat last, and my own post never moved a
// room. The shell (pages/HomePage.tsx) outlives home <-> room, so it holds them.
// How to tell it works: pages/HomePage.test.ts ("YOUR ROOMS order survives a visit to a room"), home/home-state.test.ts
// (the rules), e2e/home.mjs (a message while a room is open, then HOME: that room's card is first).
// What makes it stale: GET /rooms gaining a last-message time (then order by it and drop the stamps), or the room list's
// live wiring moving out of the shell.
import type { RoomSummary } from "@commons/shared";
import { useCallback, useEffect, useRef, useState } from "react";
import { stampNewRooms, stampRoom, stampsSince } from "./home-state";

export interface RoomActivity {
  /** Room id -> when it last moved (newest first wins); hand to HomeView. */
  stamps: ReadonlyMap<string, number>;
  /** A message.created in this room (stable: safe inside the socket handler). */
  message: (roomId: string) => void;
  /** The time a fresh GET /rooms is sent; pass it to `reloaded` when it answers. */
  sent: () => number;
  /** A fresh GET /rooms sent at `since` answered (call before setting the list). */
  reloaded: (since: number) => void;
}

export function useRoomActivity(rooms: readonly RoomSummary[] | undefined): RoomActivity {
  const [stamps, setStamps] = useState<ReadonlyMap<string, number>>(() => new Map());
  // A clock that never repeats or goes back, so two messages in one millisecond still order.
  const last = useRef(0);
  const now = useRef(() => (last.current = Math.max(Date.now(), last.current + 1))).current;
  const prev = useRef<readonly RoomSummary[]>();
  useEffect(() => {
    if (!rooms) return;
    const before = prev.current;
    prev.current = rooms;
    setStamps((s) => stampNewRooms(before, rooms, s, now()));
  }, [rooms, now]);
  const message = useCallback((roomId: string) => setStamps((s) => stampRoom(s, roomId, now())), [now]);
  const sent = useCallback(() => now(), [now]);
  const reloaded = useCallback((since: number) => setStamps((s) => stampsSince(s, since)), []);
  return { stamps, message, sent, reloaded };
}
