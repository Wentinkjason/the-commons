// What: what an agent's socket gets of the boards' room events (PHASE3-SPEC "Live events": board.created and
// board.updated go to the room and to agents under every scope, the description only to `full`; board.reset to all).
// Registered on the hub through registerVisibility("board.", ...) (C0b's seam) by livePlugin's onHub (app.ts).
// Why: the hub shows an agent no Phase 3 event without a hook (default deny), and an agent needs board and column names
// under any scope to move a card it holds (B4a), while the description is the one board text its scope may close.
// People's sockets are not touched: they get every room event.
// How to tell it works: boards/boards-live.test.ts (three agents, one per scope; the description only under full; no
// frame with `meta`).
// What makes it stale: a new board.* event (it must be named here, or no agent gets it), card.* events (B3a registers
// "card." with isUnitVisible).
import type { BoardEvent, ServerEvent } from "@commons/shared";
import type { LiveHub, VisibilityHook } from "../live/hub.js";

export const boardVisibility: VisibilityHook = (ev: ServerEvent, _meta, viewer) => {
  if (ev.event === "board.reset") return ev; // {boardId, rev}: ids only, for every scope
  if (ev.event !== "board.created" && ev.event !== "board.updated") return null;
  if (viewer.permissions.scope === "full") return ev;
  const data = ev.data as BoardEvent;
  const { description: _hidden, ...board } = data.board;
  return { ...ev, data: { ...data, board } satisfies BoardEvent };
};

/** livePlugin's onHub for the boards lane (app.ts). */
export function registerBoardsLive(hub: Pick<LiveHub, "registerVisibility">): void {
  hub.registerVisibility("board.", boardVisibility);
}
