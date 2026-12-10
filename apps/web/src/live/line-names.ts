// What: the names a room's card lines are drawn with (beta card #8, 2026-12-10): "Jason moved card #12 "Fix login" to
// Done" instead of "Jason moved card #12". LineNameCache reads, once per board a line names, GET /boards/:id (its
// columns and live cards), and once per card the board didn't hold (an archived card), GET /cards/:id; useLineNames hands
// RoomChat's SystemLine those names (live/system-lines.ts LineNames) and draws again when a name arrives.
// Why: a stored line carries ids and the card's number only (never a title: the site must not speak member text, and a
// hidden card's title must not leak), so the page names things from what THIS reader may load. The reader's own reads
// are the permission check: a board or card the API answers 404 (or any error) for stays "card #12" / "a card".
// How to tell it works: live/line-names.test.ts (names from the board, an archived card read alone, a refused read
// leaves the line unnamed, each board and card read at most once).
// What makes it stale: a line kind naming something else by id (a doc's title: add a read here), a board or card renamed
// while the room is open (the cache keeps the first name it read until the room's chat is opened again).
import { useEffect, useReducer, useRef } from "react";
import type { BoardView, CardView, MessageView, StoredSystemLine } from "@commons/shared";
import type { LineNames } from "./system-lines";

/** The two reads the cache needs (the app's api has both). */
export interface LineNameReads {
  getBoard(boardId: string): Promise<BoardView>;
  getCard(cardId: string): Promise<CardView>;
}

export type BoardCardNames = Required<Pick<LineNames, "board" | "card" | "column">>;

export class LineNameCache {
  private boards = new Map<string, string>();
  private cards = new Map<string, string>();
  private columns = new Map<string, string>();
  /** Boards and cards asked for (once each, whatever the answer). */
  private askedBoards = new Map<string, Promise<void>>();
  private askedCards = new Set<string>();

  constructor(private reads: LineNameReads, private changed: () => void) {}

  readonly names: BoardCardNames = {
    board: (id) => this.boards.get(id),
    card: (id) => this.cards.get(id),
    column: (id) => this.columns.get(id),
  };

  /** Read whatever names these lines need and nobody has asked for yet. */
  want(messages: readonly MessageView[]): Promise<void> {
    const work: Promise<void>[] = [];
    for (const m of messages) {
      if (m.hidden) continue;
      const s = m.system as StoredSystemLine | undefined;
      if (!s || typeof s.boardId !== "string") continue;
      const board = this.board(s.boardId);
      const cardId = s.cardId;
      if (typeof cardId === "string" && !this.askedCards.has(cardId)) {
        this.askedCards.add(cardId);
        // The board's live cards first; a card it doesn't hold (archived) is read alone.
        work.push(board.then(() => (this.cards.has(cardId) ? undefined : this.card(cardId))));
      } else {
        work.push(board);
      }
    }
    return Promise.all(work).then(() => undefined);
  }

  private board(boardId: string): Promise<void> {
    let asked = this.askedBoards.get(boardId);
    if (!asked) {
      asked = this.reads.getBoard(boardId).then((v) => {
        this.boards.set(v.board.id, v.board.name);
        for (const c of v.columns) this.columns.set(c.id, c.name);
        for (const k of v.cards) this.cards.set(k.id, k.title);
        this.changed();
      }, () => undefined); // a board this reader can't load: its lines stay unnamed
      this.askedBoards.set(boardId, asked);
    }
    return asked;
  }

  private card(cardId: string): Promise<void> {
    return this.reads.getCard(cardId).then((k) => {
      this.cards.set(k.id, k.title);
      this.changed();
    }, () => undefined); // hidden from this reader, gone, or not built: "card #12"
  }
}

/** The board, card and column names for the lines in `messages`, read by this reader; RoomChat passes them to SystemLine. */
export function useLineNames(reads: LineNameReads, messages: readonly MessageView[]): BoardCardNames {
  const [, bump] = useReducer((n: number) => n + 1, 0);
  const cache = useRef<LineNameCache>();
  if (!cache.current) cache.current = new LineNameCache(reads, bump);
  useEffect(() => {
    void cache.current!.want(messages);
  }, [messages]);
  return cache.current.names;
}
