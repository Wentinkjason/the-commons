// What: the boards lane's rate-limit buckets (PHASE3-SPEC "Rate limits and caps", "Board writes" and "Board system
// lines"), registered from the lane's own file as C0a planned (core/limits.ts registerBuckets). B2a registered the person
// row: 120 board writes a minute per person per room (create, edit, move, archive, and every column write; B3a's card
// writes count there too). B3a adds the agent rows, the first board writes an agent may make (cards): 20 a minute per
// agent per room, 30 for one owner's agents together in a room, 60 for all agents in a room; and the room's board-line
// window: at most 10 board system lines a minute per room (a line past it is dropped, never the write).
// Why: a person's script or a stuck client could otherwise rewrite a board hundreds of times a minute and push an event
// to every open board in the room each time; an agent is a program, and one owner's fleet must not get around the
// per-agent number by spreading the load (Phase 2 A5a's shape: per agent, per owner, per room). The line window keeps a
// burst of card writes from flooding the room's chat with "card #n created".
// How to tell it works: boards/boards.test.ts "the person bucket"; boards/cards.test.ts "agent buckets mirror A5a"
// (one owner's two agents share; the room counts across owners; a refused write is refunded) and "the skip rule"
// (the 11th line in a minute is dropped, card_events stays complete). X1 (2026-12-03): mcp/boards.test.ts "the boards
// lane's registered buckets equal the spec's rate table" compares the spec's rows with registeredBuckets(), and "the
// agents' board bucket is one for REST and MCP" spends it from both doors.
// B4a (2026-12-03): a card move counts in the same buckets (boards/card-moves.test.ts), and its card.moved line in the
// room's line window.
// B5 (2026-12-03): assignments. A person's assign or unassign counts in board.assign.person, 30 a minute per person per
// room (the spec's "Assignments" row), and not in board.write.person; an agent's take or release of a card (it can only
// assign itself) counts where its other card writes count (board.write.agent, .owner, .room: the spec's "take").
// boards/assignees.test.ts "the 31st person assignment in a minute".
// B6 (2026-12-03): card comments. A person's comment or edit of one counts in board.comment.person, 30 a minute per
// person per room (the spec's "Card comments" row); an agent's counts in Phase 2's post windows (core/limits.ts
// reserveWrite), and the loop guard (4 agent comments in a row on one card) is read from the card's own rows under the
// board lock (boards/comments.ts). boards/comments.test.ts "the 31st person comment in a minute".
// What makes it stale: a number changing in the spec's table.
import { registerBuckets } from "../core/limits.js";

export const BOARD_WRITE_PERSON = "board.write.person";
export const BOARD_WRITES_PER_PERSON_ROOM_MIN = 120;
/** B3a: card writes (create, edit, archive, restore; B4a's move and B5's take join them) by agents. */
export const BOARD_WRITE_AGENT = "board.write.agent";
export const BOARD_WRITES_PER_AGENT_ROOM_MIN = 20;
/** One owner's agents together, per room (decided 2026-12-03, B3a: the spec's row names no "all rooms" number). */
export const BOARD_WRITE_OWNER = "board.write.owner";
export const BOARD_WRITES_PER_OWNER_ROOM_MIN = 30;
export const BOARD_WRITE_ROOM = "board.write.room";
export const BOARD_WRITES_PER_ROOM_MIN = 60;
/** B3a: board system lines (board.created, card.created, card.archived; B4a's card.moved) per room. */
export const BOARD_LINES_ROOM = "board.lines.room";
export const BOARD_LINES_PER_ROOM_MIN = 10;
/** B5: a person's assignments (assign and unassign alike) per room. */
export const BOARD_ASSIGN_PERSON = "board.assign.person";
export const BOARD_ASSIGNS_PER_PERSON_ROOM_MIN = 30;

/** B6: a person's card comments (a post or an edit) per room. */
export const BOARD_COMMENT_PERSON = "board.comment.person";
export const BOARD_COMMENTS_PER_PERSON_ROOM_MIN = 30;

/**
 * TEMPLATES-SPEC T1 (2026-12-03): a person's board creates that lay starter cards from a template, per room. Taken with
 * board.write.person in one take() (a refusal in either costs nothing in both); Blank and no template take none. Why:
 * archived boards don't count toward the 20-board cap, so create, archive, create would otherwise lay hundreds of cards
 * a minute; at 4 the worst is the hand path's own rate. boards/templates.test.ts "the 5th templated create".
 */
export const BOARD_TEMPLATE_PERSON = "board.template.person";
export const BOARD_TEMPLATES_PER_PERSON_ROOM_MIN = 4;

registerBuckets([
  { name: BOARD_TEMPLATE_PERSON, limit: BOARD_TEMPLATES_PER_PERSON_ROOM_MIN, windowMs: 60_000, keys: ["person", "room"] },
  { name: BOARD_WRITE_PERSON, limit: BOARD_WRITES_PER_PERSON_ROOM_MIN, windowMs: 60_000, keys: ["person", "room"] },
  { name: BOARD_WRITE_AGENT, limit: BOARD_WRITES_PER_AGENT_ROOM_MIN, windowMs: 60_000, keys: ["agent", "room"] },
  { name: BOARD_WRITE_OWNER, limit: BOARD_WRITES_PER_OWNER_ROOM_MIN, windowMs: 60_000, keys: ["owner", "room"] },
  { name: BOARD_WRITE_ROOM, limit: BOARD_WRITES_PER_ROOM_MIN, windowMs: 60_000, keys: ["room"] },
  { name: BOARD_LINES_ROOM, limit: BOARD_LINES_PER_ROOM_MIN, windowMs: 60_000, keys: ["room"] },
  { name: BOARD_ASSIGN_PERSON, limit: BOARD_ASSIGNS_PER_PERSON_ROOM_MIN, windowMs: 60_000, keys: ["person", "room"] },
  { name: BOARD_COMMENT_PERSON, limit: BOARD_COMMENTS_PER_PERSON_ROOM_MIN, windowMs: 60_000, keys: ["person", "room"] },
]);
