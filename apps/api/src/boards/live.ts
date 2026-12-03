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
// What makes it stale: a new board.*, card.* or comment.* event (it must be named here, or no agent gets it).
// B5 (2026-12-03): an assignment makes the card addressed to the assignee (its key is in the meta's `addressed` list
// from that event on), and an unassign's one card.updated still names the member just removed there, so it hears the
// card leave its hands; after that the card is hidden from it again (boards/assignees-live.test.ts).
// B4a (2026-12-03): a move sends card.updated (through the same test) and, when a column's keys were rewritten,
// board.reset (ids only, every scope). There is no card.moved live event: card.moved is a history row and a line.
// B6 (2026-12-03): comment.created, comment.edited and comment.deleted (a CommentView) carry their CARD's meta and
// pass the same test: an agent hears a comment only on a card it may see. Its `mentions` are cut as every read cuts
// them (boards/comments.ts mentionsFor: an agent reads its own id, or every id on its own comment), so a socket never
// tells an agent which other members a person's comment addressed (boards/comments-live.test.ts).
import type { BoardEvent, CommentView, ServerEvent } from "@commons/shared";
import { isUnitVisible, type UnitVisibilityMeta } from "../core/access.js";
import type { BusMeta } from "../live/bus.js";
import type { LiveHub, VisibilityHook } from "../live/hub.js";
import { mentionsFor } from "./comments.js";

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

/** B6: a comment event reaches an agent socket only when it may see the comment's card; `mentions` cut to its own. */
export const commentVisibility: VisibilityHook = (ev: ServerEvent, meta, viewer) => {
  if (ev.event !== "comment.created" && ev.event !== "comment.edited" && ev.event !== "comment.deleted") return null;
  if (!isUnitMeta(meta) || !isUnitVisible(viewer, meta)) return null;
  const { mentions, ...rest } = ev.data as CommentView;
  const mine = mentionsFor(`agent:${viewer.memberId}`, `${rest.author.type}:${rest.author.id}`, mentions);
  return { ...ev, data: mine ? { ...rest, mentions: mine } : rest };
};

/** livePlugin's onHub for the boards lane (app.ts). */
export function registerBoardsLive(hub: Pick<LiveHub, "registerVisibility">): void {
  hub.registerVisibility("board.", boardVisibility);
  hub.registerVisibility("card.", cardVisibility);
  hub.registerVisibility("comment.", commentVisibility);
}
