// What: PHASE3-SPEC B2a's boards and columns in the in-browser mock: the same answers, caps, rules and sentences as the
// API (apps/api/src/boards/service.ts), the same position keys (packages/shared position.ts), one rev per change and
// none for a same-value write, and board.created / board.updated / board.reset to the mock's room listeners.
// Why: "mock mode follows the rules": the board page is built and clicked through against the mock as against the API,
// so a rule the mock skipped would show a page that works here and fails there. The spec hides the CHAT | BOARD switch
// in mock mode (api/phase3.ts projectTabsShown); /r/:roomId/board still opens the page here when typed.
// How to tell it works: api/mock-boards.test.ts. What makes it stale: B2a's rules or sentences changing (change both),
// cards (B3a: the mock's BoardView keeps `cards: []` until then).
import {
  BOARD_DESCRIPTION_MAX, BOARD_NAME_MAX, COLUMN_NAME_MAX, MAX_BOARDS_PER_ROOM, MAX_COLUMNS_PER_BOARD, NAME_BAD_CHARS,
  NAME_BLANK_CHARS, containsAgentKey, isBlankText, keyBetween, keysAfter, nameCharsProblem,
  type Author, type BoardColumn, type BoardEvent, type BoardSummary, type BoardView, type RoomRole, type ServerEvent,
} from "@commons/shared";
import { ApiRequestError } from "./errors";
import type { Phase3Api } from "./phase3";

// The API's words (boards/service.ts), kept in step by hand: the mock has no import path into apps/api.
const ROOM_NOT_FOUND = "Room not found";
const BOARD_NOT_FOUND = "Board not found";
const COLUMN_NOT_FOUND = "Column not found";
const DM_NO_BOARDS = "A direct message has no boards";
const CANT_WORK = "You can't change boards or docs in this room";
const TOO_MANY_BOARDS = `A room holds at most ${MAX_BOARDS_PER_ROOM} live boards: archive one first`;
const TOO_MANY_COLUMNS = `A board holds at most ${MAX_COLUMNS_PER_BOARD} columns`;
const BOARD_ARCHIVED = "This board is archived";
const BOARD_RIGHTS = "Only the room owner, a mod or the board's creator can change this board";
const BOARD_NAME_EMPTY = "Board name can't be empty";
const BOARD_NAME_LONG = `Board names max out at ${BOARD_NAME_MAX} characters`;
const BOARD_DESCRIPTION_LONG = `Board descriptions max out at ${BOARD_DESCRIPTION_MAX} characters`;
const COLUMN_NAME_EMPTY = "Column name can't be empty";
const COLUMN_NAME_LONG = `Column names max out at ${COLUMN_NAME_MAX} characters`;
const NOT_A_NEIGHBOUR = "before and after must name other columns on this board, in order";
const SAY_WHERE = "Say where the column goes: before or after another column";
const LAST_COLUMN = "A board keeps at least one column";
const BAD_MOVE_TO = "moveTo must name another column on this board";
const NOTHING = "Nothing to update";

export type MockBoardsApi = Pick<Phase3Api,
  "listBoards" | "createBoard" | "getBoard" | "updateBoard" | "addColumn" | "updateColumn" | "moveColumn" | "deleteColumn">;

export interface MockBoardsDeps {
  wait: (ms?: number) => Promise<void>;
  requireSession: () => void;
  /** The room as I'm in it (404 otherwise): whether it is a DM and my role. */
  room: (roomId: string) => { id: string; dm?: boolean; myRole: RoomRole };
  me: () => Author;
  emit: (event: ServerEvent["event"], roomId: string, data: unknown) => void;
  now?: () => number;
}

interface Board { summary: BoardSummary; description: string | null; columns: BoardColumn[] }

const refuse = (status: number, sentence: string): never => { throw new ApiRequestError(status, sentence); };
const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;

function nameOf(raw: unknown, what: "Board" | "Column", empty: string, long: string, max: number): string {
  if (typeof raw !== "string") return refuse(400, empty);
  const name = raw.trim();
  if (name.includes("\u0000")) refuse(400, "Text can't contain the NUL character (U+0000)");
  if (containsAgentKey(name)) refuse(400, "Text can't carry an agent key");
  if (isBlankText(name)) refuse(400, empty);
  if (name.length > max) refuse(400, long);
  const p = nameCharsProblem(name);
  if (p === NAME_BAD_CHARS || p === NAME_BLANK_CHARS) refuse(400, `${what} ${p[0].toLowerCase()}${p.slice(1)}`);
  return name;
}

function descriptionOf(raw: unknown): string | null {
  if (typeof raw !== "string") return refuse(400, BOARD_DESCRIPTION_LONG);
  const d = raw.trim();
  if (containsAgentKey(d)) refuse(400, "Text can't carry an agent key");
  if (d.length > BOARD_DESCRIPTION_MAX) refuse(400, BOARD_DESCRIPTION_LONG);
  return isBlankText(d) ? null : d;
}

export function mockBoards(deps: MockBoardsDeps): MockBoardsApi {
  const boards: Board[] = [];
  let seq = 0;
  const nextId = (p: string) => `${p}_${Date.now().toString(36)}_${++seq}`;
  const iso = () => new Date(deps.now?.() ?? Date.now()).toISOString();

  const sorted = (cols: BoardColumn[]) => [...cols].sort((a, b) => (a.position < b.position ? -1 : a.position > b.position ? 1 : a.id < b.id ? -1 : 1));
  const summaryOf = (b: Board): BoardSummary => ({ ...clone(b.summary), ...(b.description ? { description: b.description } : {}) });
  const eventOf = (b: Board): BoardEvent => ({ board: summaryOf(b), columns: clone(sorted(b.columns)) });

  /** The board and my room, or the API's 404 (a board of a room I'm not in reads as unknown). */
  function boardFor(boardId: string): { b: Board; role: RoomRole; dm?: boolean } {
    const b = boards.find((x) => x.summary.id === boardId);
    if (!b) return refuse(404, BOARD_NOT_FOUND);
    try {
      const r = deps.room(b.summary.roomId);
      return { b, role: r.myRole, dm: r.dm };
    } catch {
      return refuse(404, BOARD_NOT_FOUND);
    }
  }
  function columnFor(columnId: string): { b: Board; c: BoardColumn; role: RoomRole } {
    const b = boards.find((x) => x.columns.some((c) => c.id === columnId));
    if (!b) return refuse(404, COLUMN_NOT_FOUND);
    let role: RoomRole;
    try { role = deps.room(b.summary.roomId).myRole; } catch { return refuse(404, COLUMN_NOT_FOUND); }
    return { b, c: b.columns.find((c) => c.id === columnId)!, role };
  }
  const mayWork = (role: RoomRole) => { if (role === "guest") refuse(403, CANT_WORK); };
  const writable = (b: Board) => { if (b.summary.archived) refuse(409, BOARD_ARCHIVED); };
  const bump = (b: Board) => { b.summary = { ...b.summary, rev: b.summary.rev + 1 }; };
  const live = (roomId: string) => boards.filter((x) => x.summary.roomId === roomId && !x.summary.archived).length;

  /** The API's slotAmong: between the two columns either side of the place asked for, or a 400. */
  function slot(others: BoardColumn[], before?: string, after?: string): { lo: BoardColumn | null; hi: BoardColumn | null } {
    const at = (id: string) => { const i = others.findIndex((c) => c.id === id); if (i < 0) refuse(400, NOT_A_NEIGHBOUR); return i; };
    if (before === undefined && after === undefined) return { lo: others[others.length - 1] ?? null, hi: null };
    if (before !== undefined && after !== undefined) {
      const a = at(after); const z = at(before);
      if (a >= z) refuse(400, NOT_A_NEIGHBOUR);
      return { lo: others[a], hi: others[a + 1] };
    }
    if (before !== undefined) { const z = at(before); return { lo: others[z - 1] ?? null, hi: others[z] }; }
    const a = at(after!);
    return { lo: others[a], hi: others[a + 1] ?? null };
  }
  const keyFor = (s: { lo: BoardColumn | null; hi: BoardColumn | null }) => keyBetween(s.lo?.position ?? null, s.hi?.position ?? null);

  return {
    async listBoards(roomId, opts = {}) {
      await deps.wait(40); deps.requireSession();
      try { deps.room(roomId); } catch { refuse(404, ROOM_NOT_FOUND); }
      return boards.filter((x) => x.summary.roomId === roomId && (opts.archived || !x.summary.archived)).map(summaryOf);
    },

    async createBoard(roomId, req) {
      await deps.wait(); deps.requireSession();
      let r: { dm?: boolean; myRole: RoomRole };
      try { r = deps.room(roomId); } catch { return refuse(404, ROOM_NOT_FOUND); }
      if (r.dm) refuse(403, DM_NO_BOARDS);
      mayWork(r.myRole);
      const name = nameOf(req.name, "Board", BOARD_NAME_EMPTY, BOARD_NAME_LONG, BOARD_NAME_MAX);
      const description = req.description === undefined ? null : descriptionOf(req.description);
      if (live(roomId) >= MAX_BOARDS_PER_ROOM) refuse(409, TOO_MANY_BOARDS);
      const id = nextId("b");
      const keys = keysAfter(null, 3);
      const b: Board = {
        summary: { id, roomId, name, rev: 1, createdBy: deps.me(), createdAt: iso() },
        description,
        columns: [["To do", false], ["Doing", false], ["Done", true]].map(([n, done], i) => ({
          id: nextId("c"), boardId: id, name: n as string, position: keys[i], done: done as boolean,
        })),
      };
      boards.push(b);
      deps.emit("board.created", roomId, eventOf(b));
      return { ...eventOf(b), cards: [] } satisfies BoardView;
    },

    async getBoard(boardId) {
      await deps.wait(40); deps.requireSession();
      const { b } = boardFor(boardId);
      return { ...eventOf(b), cards: [] };
    },

    async updateBoard(boardId, patch) {
      await deps.wait(); deps.requireSession();
      const { b, role } = boardFor(boardId);
      mayWork(role);
      const me = deps.me();
      if (role !== "owner" && role !== "mod" && !(b.summary.createdBy.id === me.id && b.summary.createdBy.type === me.type)) refuse(403, BOARD_RIGHTS);
      if (Object.keys(patch).length === 0) refuse(400, NOTHING);
      const name = patch.name === undefined ? undefined : nameOf(patch.name, "Board", BOARD_NAME_EMPTY, BOARD_NAME_LONG, BOARD_NAME_MAX);
      const description = patch.description === undefined ? undefined : descriptionOf(patch.description);
      if (b.summary.archived && patch.archived !== false) refuse(409, BOARD_ARCHIVED);
      const renamed = name !== undefined && name !== b.summary.name;
      const described = description !== undefined && description !== b.description;
      const archiving = patch.archived === true && !b.summary.archived;
      const restoring = patch.archived === false && !!b.summary.archived;
      if (!renamed && !described && !archiving && !restoring) return summaryOf(b);
      if (restoring && live(b.summary.roomId) >= MAX_BOARDS_PER_ROOM) refuse(409, TOO_MANY_BOARDS);
      if (renamed) b.summary.name = name!;
      if (described) b.description = description!;
      if (archiving) b.summary.archived = true;
      if (restoring) delete b.summary.archived;
      bump(b);
      deps.emit("board.updated", b.summary.roomId, eventOf(b));
      return summaryOf(b);
    },

    async addColumn(boardId, req) {
      await deps.wait(); deps.requireSession();
      const { b, role } = boardFor(boardId);
      mayWork(role);
      const name = nameOf(req.name, "Column", COLUMN_NAME_EMPTY, COLUMN_NAME_LONG, COLUMN_NAME_MAX);
      writable(b);
      if (b.columns.length >= MAX_COLUMNS_PER_BOARD) refuse(409, TOO_MANY_COLUMNS);
      const c: BoardColumn = { id: nextId("c"), boardId, name, done: req.done === true, position: keyFor(slot(sorted(b.columns), req.before, req.after)) };
      b.columns.push(c);
      bump(b);
      deps.emit("board.updated", b.summary.roomId, eventOf(b));
      return clone(c);
    },

    async updateColumn(columnId, patch) {
      await deps.wait(); deps.requireSession();
      const { b, c, role } = columnFor(columnId);
      mayWork(role);
      if (Object.keys(patch).length === 0) refuse(400, NOTHING);
      const name = patch.name === undefined ? undefined : nameOf(patch.name, "Column", COLUMN_NAME_EMPTY, COLUMN_NAME_LONG, COLUMN_NAME_MAX);
      writable(b);
      const renamed = name !== undefined && name !== c.name;
      const flipped = patch.done !== undefined && patch.done !== c.done;
      if (!renamed && !flipped) return clone(c);
      if (renamed) c.name = name!;
      if (flipped) c.done = patch.done!;
      bump(b);
      deps.emit("board.updated", b.summary.roomId, eventOf(b));
      return clone(c);
    },

    async moveColumn(columnId, req) {
      await deps.wait(); deps.requireSession();
      const { b, c, role } = columnFor(columnId);
      mayWork(role);
      if (req.before === undefined && req.after === undefined) refuse(400, SAY_WHERE);
      if (req.before === columnId || req.after === columnId) refuse(400, NOT_A_NEIGHBOUR);
      writable(b);
      const all = sorted(b.columns);
      const i = all.findIndex((x) => x.id === columnId);
      const s = slot(all.filter((x) => x.id !== columnId), req.before, req.after);
      if ((s.lo?.id ?? null) === (all[i - 1]?.id ?? null) && (s.hi?.id ?? null) === (all[i + 1]?.id ?? null)) return clone(all);
      c.position = keyFor(s);
      bump(b);
      deps.emit("board.updated", b.summary.roomId, eventOf(b));
      return clone(sorted(b.columns));
    },

    async deleteColumn(columnId, moveTo) {
      await deps.wait(); deps.requireSession();
      const { b, role } = columnFor(columnId);
      mayWork(role);
      if (moveTo !== undefined && (moveTo === columnId || !b.columns.some((x) => x.id === moveTo))) refuse(400, BAD_MOVE_TO);
      writable(b);
      if (b.columns.length === 1) refuse(409, LAST_COLUMN);
      // No cards in the mock until B3a, so a column never holds any: the API's 409 for one that does can't arise here.
      b.columns = b.columns.filter((x) => x.id !== columnId);
      bump(b);
      deps.emit("board.updated", b.summary.roomId, eventOf(b));
    },
  };
}
