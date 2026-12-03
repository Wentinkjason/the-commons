// What: what an agent's socket gets of the boards' room events (PHASE3-SPEC "Live events": board.created and
// board.updated go to the room and to agents under every scope, the description only to `full`; board.reset to all;
// B3a: card.created and card.updated to an agent only when core/access.ts isUnitVisible says its grant shows the card,
// read from the UnitVisibilityMeta published beside the event). Registered on the hub through
// registerVisibility("board.", ...) and registerVisibility("card.", ...) (C0b's seam) by livePlugin's onHub (app.ts).
// Why: the hub shows an agent no Phase 3 event without a hook (default deny), and an agent needs board and column names
// under any scope to move a card it holds (B4a), while the description is the one board text its scope may close. A
// card's title is member text: an agent whose scope hides the card must never hear it, so a card event with no unit
// meta beside it (or with any other meta) reaches no agent at all. People's sockets are not touched: they get every room
// event.
// How to tell it works: boards/boards-live.test.ts (three agents, one per scope; the description only under full; no
// frame with `meta`); boards/cards-live.test.ts (card events per scope, an assignment opening one, a re-added agent).
// What makes it stale: a new board.* or card.* event (a board one must be named here, or no agent gets it; a card one
// passes the same isUnitVisible test), B5's assignees (addressed in meta), B6's comment.* hook.
// B4a (2026-12-03): a move sends card.updated (through the same test) and, when a column's keys were rewritten,
// board.reset (ids only, every scope). There is no card.moved live event: card.moved is a history row and a line.
import type { BoardEvent, ServerEvent } from "@commons/shared";
import { isUnitVisible, type UnitVisibilityMeta } from "../core/access.js";
import type { BusMeta } from "../live/bus.js";
import type { LiveHub, VisibilityHook } from "../live/hub.js";

export const boardVisibility: VisibilityHook = (ev: ServerEvent, _meta, viewer) => {
  if (ev.event === "board.reset") return ev; // {boardId, rev}: ids only, for every scope
  if (ev.event !== "board.created" && ev.event !== "board.updated") return null;
  if (viewer.permissions.scope === "full") return ev;
  const data = ev.data as BoardEvent;
  const { description: _hidden, ...board } = data.board;
  return { ...ev, data: { ...data, board } satisfies BoardEvent };
};

/** A unit's meta (cards, docs): the three fields isUnitVisible reads, of the right shapes. A message's meta is not one. */
export function isUnitMeta(meta: BusMeta | undefined): meta is UnitVisibilityMeta {
  if (!meta || typeof meta !== "object") return false;
  const m = meta as Partial<UnitVisibilityMeta>;
  return typeof m.creatorKey === "string" && Array.isArray(m.addressed) && (typeof m.createdAt === "string" || m.createdAt instanceof Date);
}

/** B3a: card.created and card.updated reach an agent socket only when it may see the card; nothing else of "card.". */
export const cardVisibility: VisibilityHook = (ev: ServerEvent, meta, viewer) => {
  if (ev.event !== "card.created" && ev.event !== "card.updated") return null;
  return isUnitMeta(meta) && isUnitVisible(viewer, meta) ? ev : null;
};

/** livePlugin's onHub for the boards lane (app.ts). */
export function registerBoardsLive(hub: Pick<LiveHub, "registerVisibility">): void {
  hub.registerVisibility("board.", boardVisibility);
  hub.registerVisibility("card.", cardVisibility);
}
