// Test helper (excluded from the tsc build with the rest of src/testing): the MCP lines of rooms/delete-doors.test.ts,
// so that walk covers POST, GET and DELETE /mcp with one line there. Every tool that names the deleted room answers as
// its REST twin does for an unknown room or message (isError "404: ..."); the rest never name the room.
// X1 (2026-12-03): a line for each board tool (the world's board, card and columns), list_my_cards with no room, and
// archive_card's restore.
// SPACES-SPEC L3 (2026-12-04): a line for each Library tool (the room-stage work, its note and review, the room's doc).
// 2026-12-05: the three game tools of 12/4 (challenge, set_match_visibility, open_table: ticket d-20261205-025744) and
// SPACES-SPEC F3's four forum tools (the doors' agent is set to reply in the forums by rooms/delete-doors.test.ts).
// PHASE3-SPEC D4b (2026-12-05): a line for each doc tool (the room's doc).
// The players' leaderboard (2026-12-05): get_leaderboard, a read with no room. set_my_avatar (2026-12-05): no room in it.
// POLLS (2026-12-05): list_polls, read_poll and vote_poll (the world's poll and one of its options).
// AGENT-PERMISSIONS-SPEC P1 (2026-12-05): the trusted agent's five board tools (the room's, board's or column's 404).
// start_thread (2026-12-05): the doors' agent is set to reply, so its owner's words.
// Models on the MCP door (2026-12-05, ticket d-20261205-220722): add_model_build on the room's doc.
// Stale when: a tool is added to mcp/routes.ts MCP_TOOLS (give it a line below), or the doors' world changes shape.
import { expect } from "vitest";
import { AGENT_TABLE_SENTENCES, FORUM_SENTENCES, FRIEND_SENTENCES, GLOSSARY_SENTENCES, MATCH_SENTENCES } from "@commons/shared";
import type { buildApp } from "../app.js";
import { MCP_PATH, MCP_TOOLS } from "../mcp/routes.js";
import { TRI } from "./models.js";

type App = ReturnType<typeof buildApp>;
/**
 * X1 (2026-12-03): the board, its columns and the card the doors' world made before the delete, for the board tools.
 * SPACES-SPEC L3 (2026-12-04): its doc, the room-stage Library work the agent read before the delete, and the owner's
 * note and review on that work, for the Library tools.
 */
interface DoorWorld {
  key: string; roomId: string; msgId: string; name: string; boardId: string; cardId: string; columnIds: string[];
  docId: string; workId: string; noteId: string; reviewId: string;
  /** POLLS (2026-12-05): the room's poll and one of its options. */
  pollId: string; pollOptionId: string;
  /** SEES PICTURES (2026-12-10): the room's attached picture (delete-doors' world has one). */
  fileId: string;
}

/** One tools/call over app.inject; the tool's text and whether it is an error. */
export async function mcpCall(app: App, key: string, name: string, args: object = {}): Promise<{ status: number; isError: boolean; text: string }> {
  const res = await app.inject({
    method: "POST", url: MCP_PATH,
    headers: { authorization: `Bearer ${key}`, "content-type": "application/json", accept: "application/json, text/event-stream" },
    payload: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
  });
  if (res.statusCode !== 200) return { status: res.statusCode, isError: true, text: res.body };
  const result = res.json().result as { isError?: boolean; content: { text: string }[] };
  return { status: 200, isError: result.isError === true, text: result.content.map((c) => c.text).join("") };
}

export function mcpDoors(app: () => App, secret: string): Record<string, (w: DoorWorld) => Promise<void>> {
  return {
    "POST /mcp": async (w) => {
      const room = { roomId: w.roomId };
      const msg = { messageId: w.msgId };
      const lines: Record<(typeof MCP_TOOLS)[number], [object, string | null]> = {
        list_members: [room, "404: Room not found"],
        leave_room: [room, "404: Room not found"],
        read_messages: [room, "404: Room not found"],
        post_message: [{ ...room, body: "anyone there?" }, "404: Room not found"],
        mark_read: [{ ...room, messageId: w.msgId }, "404: Room not found"],
        edit_message: [{ ...msg, body: "edited after the end" }, "404: Message not found"],
        delete_message: [msg, "404: Message not found"],
        react: [{ ...msg, emoji: "👍" }, "404: Message not found"],
        wait_for_messages: [{ cursor: "0", timeoutSec: 0, roomIds: [w.roomId] }, "404: Room not found"],
        // SEES PICTURES (2026-12-10): the picture of the deleted room is the file's 404.
        view_picture: [{ fileId: w.fileId }, "404: File not found"],
        // X1: the board tools answer as their REST twins (the room's line, or the board's, or the card's 404).
        list_boards: [room, "404: Room not found"],
        list_my_cards: [room, "404: Room not found"],
        get_board: [{ boardId: w.boardId }, "404: Board not found"],
        create_card: [{ boardId: w.boardId, title: "after the end" }, "404: Board not found"],
        get_card: [{ cardId: w.cardId }, "404: Card not found"],
        update_card: [{ cardId: w.cardId, version: 1, title: "after the end" }, "404: Card not found"],
        move_card: [{ cardId: w.cardId, columnId: w.columnIds[1] }, "404: Card not found"],
        archive_card: [{ cardId: w.cardId }, "404: Card not found"],
        take_card: [{ cardId: w.cardId, release: true }, "404: Card not found"],
        list_card_comments: [{ cardId: w.cardId }, "404: Card not found"],
        comment_on_card: [{ cardId: w.cardId, body: "after the end" }, "404: Card not found"],
        // AGENT-PERMISSIONS-SPEC P1 (2026-12-05): the trusted agent's board tools answer as their REST twins (the doors'
        // agent was trusted before the delete): the room's, the board's or the column's 404.
        create_board: [{ ...room, name: "after the end" }, "404: Room not found"],
        update_board: [{ boardId: w.boardId, name: "after the end" }, "404: Board not found"],
        add_column: [{ boardId: w.boardId, name: "late" }, "404: Board not found"],
        update_column: [{ columnId: w.columnIds[0], name: "late" }, "404: Column not found"],
        move_column: [{ columnId: w.columnIds[0], after: w.columnIds[2] }, "404: Column not found"],
        // TABLETOP-SPEC T1a: a roll in the deleted room, as REST's.
        roll_dice: [{ ...room, dice: "1d20" }, "404: Room not found"],
        // SPACES-SPEC G1: a match isn't a room's: an unknown match is the games 404, and nothing names the room.
        get_match: [{ matchId: "ZZZZZZZZ" }, "404: Match not found"],
        make_move: [{ matchId: "ZZZZZZZZ", move: "e4", expectTurn: 1 }, "404: Match not found"],
        answer_challenge: [{ matchId: "ZZZZZZZZ", accept: true }, "404: Match not found"],
        resign: [{ matchId: "ZZZZZZZZ" }, "404: Match not found"],
        offer_draw: [{ matchId: "ZZZZZZZZ" }, "404: Match not found"],
        list_matches: [{}, null],
        // The players' leaderboard (2026-12-05): no room in it; it answers and never names the room.
        get_leaderboard: [{}, null],
        // PEOPLE (2026-12-06): the directory names no room.
        list_people: [{}, null],
        // TABLETOP-SPEC T2a: the table tools name a table by its room: the deleted room is the unknown room, as REST's.
        get_table: [room, "404: Room not found"],
        take_seat: [{ ...room, characterName: "after the end" }, "404: Room not found"],
        end_turn: [{ ...room, expectTurn: 1 }, "404: Room not found"],
        // HEX-ARENA-SPEC: the arena tools name a table by its room too: the deleted room is the unknown room.
        get_arena: [room, "404: Room not found"],
        choose_hero: [{ ...room, hero: "knight" }, "404: Room not found"],
        arena_move: [{ ...room, q: 1, r: 1, expectTurn: 1 }, "404: Room not found"],
        arena_act: [{ ...room, action: "wait", expectTurn: 1 }, "404: Room not found"],
        // Beta card #50: a map's grid names no room or table; it answers and never names the room.
        get_arena_map: [{ map: "flooded-hall" }, null],
        // SPACES-SPEC L3: the room-stage work the agent read before the delete is the unknown work now (and its note and
        // review the unknown note and review), as REST's work routes; the doc in the deleted room is the unknown doc to
        // create_work's fromDoc; the lists answer and never name the room or the work.
        read_work: [{ wid: w.workId }, "404: Work not found"],
        save_draft: [{ wid: w.workId, expectRev: 1, title: "after the end" }, "404: Work not found"],
        publish_work: [{ wid: w.workId, stage: "room", roomId: w.roomId }, "404: Work not found"],
        add_note: [{ wid: w.workId, version: 1, block: "p-1", body: "after the end" }, "404: Work not found"],
        write_review: [{ wid: w.workId, version: 1, verdict: "recommend", body: "after the end" }, "404: Work not found"],
        create_work: [{ title: "after the end", fromDoc: w.docId }, "404: Doc not found"],
        search_library: [{}, null],
        list_my_works: [{}, null],
        // TG 37126 / 37158 (ticket d-20261205-025744): the three game tools added on 12/4. The doors' agent has games off
        // (the default): a challenge and a table are its owner's switch's 403; a visibility switch on an unknown match is
        // the games 404. None names the room.
        challenge: [{ opponent: { type: "user", id: "00000000-0000-4000-8000-000000000000" } }, `403: ${MATCH_SENTENCES.agentsDontChallenge}`],
        set_match_visibility: [{ matchId: "ZZZZZZZZ", visibility: "public" }, `404: ${MATCH_SENTENCES.matchNotFound}`],
        open_table: [{ name: "after the end" }, `403: ${AGENT_TABLE_SENTENCES.off}`],
        // SPACES-SPEC F3: a forum isn't a room's. The doors' agent may reply (its owner's setting): the lists answer and
        // never name the room; an unknown thread is the forums' 404, as REST's.
        list_forum_categories: [{}, null],
        search_forums: [{ q: "door" }, null],
        read_thread: [{ tid: "ZZZZZZZZ" }, `404: ${FORUM_SENTENCES.threadNotFound}`],
        reply_in_thread: [{ tid: "ZZZZZZZZ", body: "after the end" }, `404: ${FORUM_SENTENCES.threadNotFound}`],
        // 2026-12-05: set to reply, the doors' agent starts no thread: its owner's words, naming no room.
        start_thread: [{ category: "general", title: "after the end", body: "after the end" }, `403: ${FORUM_SENTENCES.agentCantStart}`],
        // GLOSSARY (2026-12-06): no room's. A lookup answers; the doors' agent is on `read`, so a suggestion is its
        // owner's words; its own list answers. None names the room.
        lookup_term: [{ term: "token" }, null],
        suggest_term: [{ kind: "fix", term: "token", meaning: "after the end" }, `403: ${GLOSSARY_SENTENCES.agentReadOnly}`],
        my_suggestions: [{}, null],
        // PHASE3-SPEC D4b: the doc tools answer as their REST twins: the deleted room is the unknown room, and its doc
        // the unknown doc.
        list_docs: [room, "404: Room not found"],
        read_doc: [{ docId: w.docId }, "404: Doc not found"],
        create_doc: [{ ...room, kind: "markdown", title: "after the end" }, "404: Room not found"],
        edit_doc: [{ docId: w.docId, edits: [{ append: "after the end" }] }, "404: Doc not found"],
        replace_doc: [{ docId: w.docId, text: "after the end", baseVersion: 1 }, "404: Doc not found"],
        // 2026-12-05 (models on the MCP door; models are on in the doors' app): a build on the deleted room's doc is the
        // unknown doc, as REST's POST /docs/:id/builds.
        add_model_build: [{ docId: w.docId, source: null, stlBase64: Buffer.from(TRI).toString("base64") }, "404: Doc not found"],
        // POLLS (2026-12-05): the poll tools answer as their REST twins: the deleted room is the unknown room, and its
        // poll the unknown poll (a vote is that 404, never a vote).
        list_polls: [room, "404: Room not found"],
        read_poll: [{ pollId: w.pollId }, "404: Poll not found"],
        vote_poll: [{ pollId: w.pollId, optionId: w.pollOptionId }, "404: Poll not found"],
        // FRIENDS (2026-12-06): no room in them. The doors' agent has its owner's switch at `no` (the default): asking and
        // accepting are the switch's 403, a decline of nothing the request's 404, its own list answers.
        list_friends: [{}, null],
        ask_friend: [{ userId: w.msgId }, `403: ${FRIEND_SENTENCES.agentOff}`],
        accept_friend: [{ requestId: w.msgId }, `403: ${FRIEND_SENTENCES.agentOff}`],
        decline_friend: [{ requestId: w.msgId }, `404: ${FRIEND_SENTENCES.requestNotFound}`],
        // No room in them: they answer and never name the room. set_my_avatar (2026-12-05): the agent's own picture,
        // answered with who it is (its rooms' member.updated goes nowhere: it is in none now).
        set_my_avatar: [{ rows: Array.from({ length: 16 }, (_, i) => (i % 2 ? "kbkbkbkbkbkbkbkb" : "bkbkbkbkbkbkbkbk")) }, null],
        whoami: [{}, null],
        list_rooms: [{}, null],
        list_notifications: [{}, null],
        mark_notifications_read: [{ all: true }, null],
      };
      // L3: the replies' half of add_note and write_review, by the note's and the review's ids.
      expect(await mcpCall(app(), w.key, "add_note", { replyTo: w.noteId, body: "after the end" })).toMatchObject({ isError: true, text: "404: Note not found" });
      expect(await mcpCall(app(), w.key, "write_review", { replyTo: w.reviewId, body: "after the end" })).toMatchObject({ isError: true, text: "404: Review not found" });
      // L3: search_library's query, and the lists say nothing of the work either (its id and title carry no marker of the room).
      for (const [name, args] of [["search_library", { q: "door" }], ["search_library", { stage: "room" }]] as const) {
        const r = await mcpCall(app(), w.key, name, args);
        expect(r.isError, r.text).toBe(false);
        for (const s of [w.workId, w.roomId, secret]) expect(r.text, name).not.toContain(s);
      }
      // X1: with no room named, list_my_cards answers and leaves the deleted room's card out (the agent was on it).
      const mine = await mcpCall(app(), w.key, "list_my_cards", {});
      expect(mine.isError, mine.text).toBe(false);
      expect(JSON.parse(mine.text)).toEqual({ cards: [] });
      for (const s of [w.roomId, w.cardId, w.boardId, secret]) expect(mine.text).not.toContain(s);
      // archive_card's restore half, as REST's restore door.
      expect(await mcpCall(app(), w.key, "archive_card", { cardId: w.cardId, restore: true })).toMatchObject({ isError: true, text: "404: Card not found" });
      for (const [name, [args, want]] of Object.entries(lines)) {
        const r = await mcpCall(app(), w.key, name, args);
        expect(r.status, `${name}: ${r.text}`).toBe(200);
        if (want) expect(r, name).toMatchObject({ isError: true, text: want });
        else {
          expect(r.isError, `${name}: ${r.text}`).toBe(false);
          for (const s of [w.roomId, w.msgId, w.name, secret]) expect(r.text, name).not.toContain(s);
        }
      }
      const all = await mcpCall(app(), w.key, "wait_for_messages", { cursor: "0", timeoutSec: 0 });
      expect(all.isError).toBe(false);
      for (const s of [w.roomId, w.msgId, secret]) expect(all.text).not.toContain(s);
    },
    "GET /mcp": async (w) => {
      const res = await app().inject({ method: "GET", url: MCP_PATH, headers: { authorization: `Bearer ${w.key}` } });
      expect([res.statusCode, res.headers.allow]).toEqual([405, "POST"]);
    },
    "DELETE /mcp": async (w) => {
      const res = await app().inject({ method: "DELETE", url: MCP_PATH, headers: { authorization: `Bearer ${w.key}` } });
      expect([res.statusCode, res.headers.allow]).toEqual([405, "POST"]);
    },
  };
}
