// What: one subscription with no rooms that the room shell (pages/HomePage.tsx) holds for as long as it is mounted, so
// the app's one live socket stays open while you move between the home page and a room.
// Why: the shell re-subscribes its room list on every change of the open room (live/room-list-live.ts), and LiveSocket
// closes the socket when its last handler goes. On a room page RoomView held another handler through that, but the
// home page has no RoomView: going from home to a room (or back) left zero handlers for a moment, so the socket was
// closed and dialled again, and every presence watcher saw me go and come back. The brief (2026-12-02): "The live
// socket must not be opened twice or torn down when moving between home and a room."
// How to tell it works: home/keep-live.test.ts (the shell's re-subscribe with and without it, on a fake WebSocket).
// What makes it stale: LiveSocket no longer closing on its last handler, or the shell no longer re-subscribing.
import type { CommonsApi } from "../api/client";

export function keepLive(api: Pick<CommonsApi, "subscribe">): () => void {
  return api.subscribe([], () => undefined);
}
