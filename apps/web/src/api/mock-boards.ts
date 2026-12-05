// What: PHASE3-SPEC B2a's boards and columns in the in-browser mock: the same answers, caps, rules and sentences as the
// API (apps/api/src/boards/service.ts), the same position keys (packages/shared position.ts), one rev per change and
// none for a same-value write, and board.created / board.updated / board.reset to the mock's room listeners.
// Why: "mock mode follows the rules": the board page is built and clicked through against the mock as against the API,
// so a rule the mock skipped would show a page that works here and fails there. The spec hides the CHAT | BOARD switch
// in mock mode (api/phase3.ts projectTabsShown); /r/:roomId/board still opens the page here when typed.
// B3b (2026-12-03): B3a's cards too (apps/api/src/boards/cards.ts): numbers per board from the board's next number and
// never reused, the board's rev on each card, the version check and its sentence, same values spending nothing, archive
// and restore (at the end of the column), the caps, the column delete that carries cards (board.reset), the activity
// and the history (owner and mods), and card.created / card.updated (no body) to the room. The mock's one viewer is a
// person, who sees every card.
// B4b (2026-12-03): B4a's move too (apps/api/src/boards/cards.ts moveCard): the same place for the same intent (before
// `before` if it is a live card of that column, else after `after`, else the end), nothing written when the live order
// stays as it is, the same refusals in the same order, and the column's keys rewritten (keysSpread) with board.reset
// when a new key would pass POSITION_KEY_MAX or the neighbours' keys can't take one between them.
// Review fix (2026-12-03), as the API's boards/card-keys.ts: one allocator here too (place()) for every write of a
// card's key: create, restore, move and the column delete that carries cards. An archived card holds no place: the
// order is told on live cards only, a restore lands after the last LIVE card, a rewrite gives fresh keys to live cards
// only, and a create or a restore that rewrote its column sends board.reset after its own event, as a move does.
// B5 (2026-12-03), as the API's boards/assignees.ts: assign and unassign a current member of the room (the same 404
// "No such member" for a stranger, a bad type and an unknown id; a guest's 403; the archived 409s; 10 assignees a
// card; a repeat writes nothing), one rev and one activity row a change, card.updated to the room, and my cards (live,
// on a live board, in a room I am in, newest change first). The mock's one viewer is a person, so the agent-only
// refusals never arise here; it writes no notification and posts no room line (no mock board write posts a line).
// B6 (2026-12-03), as the API's boards/comments.ts answers a person: a card's comments newest first on seq with
// `before` and `limit`; a post (the text rule and its sentences, `mentions` by id: its shape, at most 20, never
// myself, current members only; a guest only the card's assignees and creator; the archived 409s), an edit (mine only,
// never a removed one, the same text writes nothing, the replaced text kept), a delete (mine, or anyone's for the
// owner and mods; a tombstone; a repeat writes nothing) and the history (owner and mods). A post and a delete spend one
// rev, which the card takes with its new commentCount: comment.created | edited | deleted and card.updated go to the
// room. Kept from a person's comment: its mentions; a guest's are not kept (they only notify, and the mock writes no
// notification). Never arising here, because the mock's one viewer is a person who sees every card: the hidden-card
// 404s, "That member can't see this card", the loop guard and an agent's windows. The mock has no rate limit anywhere.
// B6 followers (2026-12-03: a comment also tells the card's maker and earlier commenters) change nothing here: every
// comment in the mock is the viewer's own, the author is never told of their own, and the mock writes no notification.
// The composer's new words (who a comment reaches, "<name> will be told when you press COMMENT.", the refusal for an
// empty box) are the page's and show in mock mode the same (e2e/card-comments.mjs checks them there).
// TEMPLATES-SPEC T1 (2026-12-03): createBoard takes `template`, a site template's key (packages/shared templates.ts):
// its columns and starter cards #1..#n at rev 1 made by me, next number n + 1, the API's "Unknown template" sentence
// after the name and before the cap, and board.created then board.reset (never card.created per starter card).
// How to tell it works: api/mock-boards.test.ts. What makes it stale: B2a's, B3a's, B4a's, B5's or B6's rules or
// sentences changing (change both).
import {
  BOARD_DESCRIPTION_MAX, BOARD_NAME_MAX, CARD_BODY_MAX, CARD_TITLE_MAX, COLUMN_NAME_MAX, COMMENT_BODY_MAX,
  MAX_AGENT_CARDS_PER_BOARD, MAX_ASSIGNEES, MAX_BOARDS_PER_ROOM, MAX_CARDS_PER_BOARD, MAX_COLUMNS_PER_BOARD, MAX_COMMENT_MENTIONS,
  NAME_BAD_CHARS, NAME_BLANK_CHARS, BLANK_TEMPLATE, UNKNOWN_TEMPLATE, siteTemplate,
  containsAgentKey, isBlankText, keyBetween, keysAfter, keysSpread, keysWithin, nameCharsProblem,
  type Author, type BoardColumn, type BoardEvent, type BoardSummary, type BoardView, type CardEventKind, type CardEventView,
  type CardSummary, type CardView, type CommentView, type MentionRef, type RevisionView, type RoomMember, type RoomRole,
  type ServerEvent,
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
const TOO_MANY_COLUMNS = `A board holds at most ${MAX_COLUMNS_PER_BOARD} columns. Delete one to add another.`;
const BOARD_ARCHIVED = "This board is archived";
const BOARD_RIGHTS = "Only the room owner, a mod or the board's creator can change this board";
const BOARD_NAME_EMPTY = "Board name can't be empty";
const BOARD_NAME_LONG = `Board names max out at ${BOARD_NAME_MAX} characters`;
const BOARD_DESCRIPTION_LONG = `Board descriptions max out at ${BOARD_DESCRIPTION_MAX} characters`;
const COLUMN_NAME_EMPTY = "Column name can't be empty";
const COLUMN_NAME_LONG = `Column names max out at ${COLUMN_NAME_MAX} characters`;
const NOT_A_NEIGHBOUR = "before and after must name other columns on this board, in order";
const SAY_WHERE = "Say where the column goes: before or after another column";
const LAST_COLUMN = "A board keeps at least one column. Add another before deleting this one.";
const BAD_MOVE_TO = "moveTo must name another column on this board";
const NOTHING = "Nothing to update";
const COLUMN_HAS_CARDS = "This column holds cards: say where they go (moveTo)";
// B3a's words (boards/cards.ts).
const CARD_NOT_FOUND = "Card not found";
const CARD_CHANGED = "This card changed, reload it";
const CARD_ARCHIVED = "This card is archived";
const TOO_MANY_CARDS = `A board holds at most ${MAX_CARDS_PER_BOARD} live cards: archive some first`;
const AGENTS_SHARE_FULL = "Agents have filled their share of this board. Archive one of the agents' cards first.";
const CARD_TITLE_EMPTY = "Card title can't be empty";
const CARD_TITLE_LONG = `Card titles max out at ${CARD_TITLE_MAX} characters`;
const CARD_BODY_LONG = `Card text maxes out at ${CARD_BODY_MAX.toLocaleString("en-US")} characters`;
const NOT_THIS_BOARD = "columnId must name a column on this board";
const CARD_NOTHING = "Nothing to update (title, body)";
const HISTORY_MODS_ONLY = "Only the room owner or a mod can read a card's history";
// B4a's words (boards/cards.ts).
const BAD_HINT = "before and after must be card ids";
// B5's words (boards/assignees.ts).
const NO_SUCH_MEMBER = "No such member";
const TOO_MANY_ASSIGNEES = `A card holds at most ${MAX_ASSIGNEES} assignees`;
const MY_CARDS_MAX = 200;
// B6's words (boards/comments.ts; the mention ones are chat's, chat/service.ts).
const COMMENT_NOT_FOUND = "Comment not found";
const COMMENT_EMPTY = "Comment is empty";
const COMMENT_EMPTY_EDIT = "Comment is empty (delete it instead)";
const COMMENT_LONG = `Comments max out at ${COMMENT_BODY_MAX} characters`;
const CANT_MENTION_SELF = "You can't mention yourself";
const GUESTS_MENTION = "Guests can mention only this card's assignees and creator";
const ONLY_YOUR_COMMENTS = "You can only edit your own comments";
const COMMENT_DELETED = "That comment was deleted";
const DELETE_RIGHTS = "Only the author, the room owner or a mod can delete this";
const COMMENT_HISTORY_MODS_ONLY = "Only the room owner or a mod can read a comment's history";
const MENTION_SHAPE = 'mentions: a list of {type: "user" or "agent", id: a member id}';
const TOO_MANY_MENTIONS = `mentions: at most ${MAX_COMMENT_MENTIONS}`;
const notInRoom = (id: string) => `Not in this room: ${id}`;

export type MockBoardsApi = Pick<Phase3Api,
  "listBoards" | "createBoard" | "getBoard" | "updateBoard" | "addColumn" | "updateColumn" | "moveColumn" | "deleteColumn"
  | "createCard" | "getCard" | "updateCard" | "moveCard" | "archiveCard" | "restoreCard" | "listArchivedCards" | "cardActivity"
  | "cardHistory" | "assignCard" | "unassignCard" | "myCards"
  | "listCardComments" | "postCardComment" | "editCardComment" | "deleteCardComment" | "cardCommentHistory">;

export interface MockBoardsDeps {
  wait: (ms?: number) => Promise<void>;
  requireSession: () => void;
  /** The room as I'm in it (404 otherwise): whether it is a DM and my role. */
  room: (roomId: string) => { id: string; dm?: boolean; myRole: RoomRole };
  me: () => Author;
  /** B5: the room's current members (who can be assigned). Absent: only me. */
  members?: (roomId: string) => readonly RoomMember[];
  emit: (event: ServerEvent["event"], roomId: string, data: unknown) => void;
  now?: () => number;
}

/** B6: a comment as the mock keeps it: its view (a removed one is the tombstone) and the texts edits and a delete replaced. */
interface Comment { view: CommentView; revisions: RevisionView[] }
/** A card as the mock keeps it: its summary (archived marked), body, the texts edits replaced, its activity, its comments. */
interface Card { summary: CardSummary; body: string; revisions: RevisionView[]; events: CardEventView[]; comments: Comment[] }
interface Board { summary: BoardSummary; description: string | null; columns: BoardColumn[]; cards: Card[]; nextNumber: number }

const refuse = (status: number, sentence: string): never => { throw new ApiRequestError(status, sentence); };
const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;

function nameOf(raw: unknown, what: "Board" | "Column", empty: string, long: string, max: number): string {
  if (typeof raw !== "string") return refuse(400, empty);
  const name = raw.trim();
  if (name.includes("\u0000")) refuse(400, "Text can't contain the NUL character (U+0000)");
  if (containsAgentKey(name)) refuse(400, "Text can't carry an agent key. Take it out and try again.");
  if (isBlankText(name)) refuse(400, empty);
  if (name.length > max) refuse(400, long);
  const p = nameCharsProblem(name);
  if (p === NAME_BAD_CHARS || p === NAME_BLANK_CHARS) refuse(400, `${what} ${p[0].toLowerCase()}${p.slice(1)}`);
  return name;
}

function cardTitle(raw: unknown): string {
  if (typeof raw !== "string") return refuse(400, CARD_TITLE_EMPTY);
  const title = raw.trim();
  if (title.includes("\u0000")) refuse(400, "Text can't contain the NUL character (U+0000)");
  if (containsAgentKey(title)) refuse(400, "Text can't carry an agent key. Take it out and try again.");
  if (isBlankText(title)) refuse(400, CARD_TITLE_EMPTY);
  if (title.length > CARD_TITLE_MAX) refuse(400, CARD_TITLE_LONG);
  const p = nameCharsProblem(title);
  if (p === NAME_BAD_CHARS || p === NAME_BLANK_CHARS) refuse(400, p.replace(/^Names/, "Card titles"));
  return title;
}

function cardBody(raw: unknown): string {
  if (typeof raw !== "string") return refuse(400, CARD_BODY_LONG);
  if (raw.includes("\u0000")) refuse(400, "Text can't contain the NUL character (U+0000)");
  if (containsAgentKey(raw)) refuse(400, "Text can't carry an agent key. Take it out and try again.");
  if (raw.length > CARD_BODY_MAX) refuse(400, CARD_BODY_LONG);
  return raw;
}

/** B6: the API's commentBody: the message rule in a comment's words. */
function commentBody(raw: unknown, empty: string): string {
  if (typeof raw !== "string") return refuse(400, empty);
  const body = raw.trim();
  if (isBlankText(body)) refuse(400, empty);
  if (body.length > COMMENT_BODY_MAX) refuse(400, COMMENT_LONG);
  if (body.includes("\u0000")) refuse(400, "Text can't contain the NUL character (U+0000)");
  if (containsAgentKey(body)) refuse(400, "Text can't carry an agent key. Take it out and try again.");
  return body;
}

/** B6: the API's mentionRefs: a list of at most 20 {type, id}, each exactly those two keys; duplicates folded. */
function mentionRefs(input: unknown): MentionRef[] {
  if (input === undefined) return [];
  if (!Array.isArray(input)) return refuse(400, MENTION_SHAPE);
  if (input.length > MAX_COMMENT_MENTIONS) refuse(400, TOO_MANY_MENTIONS);
  const out = new Map<string, MentionRef>();
  input.forEach((item: unknown, i) => {
    if (!item || typeof item !== "object" || Array.isArray(item)) refuse(400, MENTION_SHAPE);
    const extra = Object.keys(item as object).filter((k) => k !== "type" && k !== "id");
    if (extra.length) refuse(400, `Unknown field: ${extra.map((k) => `mentions[${i}].${k}`).join(", ")}`);
    const { type, id } = item as Record<string, unknown>;
    if ((type !== "user" && type !== "agent") || typeof id !== "string" || !id.trim()) refuse(400, MENTION_SHAPE);
    out.set(`${type as string}:${id as string}`, { type: type as MentionRef["type"], id: id as string });
  });
  return [...out.values()];
}

function descriptionOf(raw: unknown): string | null {
  if (typeof raw !== "string") return refuse(400, BOARD_DESCRIPTION_LONG);
  const d = raw.trim();
  if (containsAgentKey(d)) refuse(400, "Text can't carry an agent key. Take it out and try again.");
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

  // ---- B3b: cards
  const liveCards = (b: Board) => b.cards.filter((k) => !k.summary.archived);
  const byPlace = (a: Card, z: Card) => (a.summary.position < z.summary.position ? -1 : a.summary.position > z.summary.position ? 1 : a.summary.id < z.summary.id ? -1 : 1);
  const summaryOfCard = (k: Card): CardSummary => clone(k.summary);
  const viewOfCard = (k: Card): CardView => ({ ...summaryOfCard(k), body: k.body });
  const boardView = (b: Board): BoardView => ({ ...eventOf(b), cards: liveCards(b).sort(byPlace).map(summaryOfCard) });
  /** A column's live cards in board order, without `except` (the API's liveCardsOf, boards/card-keys.ts). */
  const liveIn = (b: Board, columnId: string, except?: Card) =>
    liveCards(b).filter((x) => x !== except && x.summary.columnId === columnId).sort(byPlace);
  /**
   * The API's one allocator (boards/card-keys.ts placeCards), for every write of a card's key here: keys for `count`
   * cards going in a row in front of the live card at `slot` of the column's other live cards (no slot: the end).
   * Archived cards hold no place: they are not looked at and never rewritten. When the place can't take the keys
   * (keysWithin: too long, or neighbours that are equal, too long or not ours) the column's other live cards get fresh
   * keys from keysSpread and the board's rev, and `rewrote` is true: the caller sends board.reset. Call it after the
   * board's rev was bumped; the caller sets the placed cards' own keys.
   */
  function place(b: Board, columnId: string, opts: { except?: Card; slot?: number; count?: number } = {}): { keys: string[]; rewrote: boolean } {
    const count = opts.count ?? 1;
    const others = liveIn(b, columnId, opts.except);
    const at = Math.min(opts.slot ?? others.length, others.length);
    const fit = keysWithin(others[at - 1]?.summary.position ?? null, others[at]?.summary.position ?? null, count);
    if (fit) return { keys: fit, rewrote: false };
    const fresh = keysSpread(others.length + count);
    others.forEach((x, i) => { x.summary = { ...x.summary, position: fresh[i < at ? i : i + count], rev: b.summary.rev }; });
    return { keys: fresh.slice(at, at + count), rewrote: true };
  }
  function cardFor(cardId: string): { b: Board; k: Card; role: RoomRole } {
    const b = boards.find((x) => x.cards.some((k) => k.summary.id === cardId));
    if (!b) return refuse(404, CARD_NOT_FOUND);
    let role: RoomRole;
    try { role = deps.room(b.summary.roomId).myRole; } catch { return refuse(404, CARD_NOT_FOUND); }
    return { b, k: b.cards.find((k) => k.summary.id === cardId)!, role };
  }
  /** One card write: the board's rev rises and the card takes it, with one activity row (ids and enum words only). */
  function cardWrite(b: Board, k: Card, kind: CardEventKind, data: CardEventView["data"], change: Partial<CardSummary> = {}) {
    bump(b);
    const at = iso();
    k.summary = { ...k.summary, ...change, rev: b.summary.rev, updatedAt: at };
    k.events.push({ id: ++seq, boardId: b.summary.id, cardId: k.summary.id, actor: deps.me(), kind, data, at });
  }
  /** The API's caps: 500 live cards a board, and agent-made ones may not pass 125 live (a restore counts as a create). */
  function roomForOneMore(b: Board, byAgent: boolean) {
    if (liveCards(b).length >= MAX_CARDS_PER_BOARD) refuse(409, TOO_MANY_CARDS);
    if (byAgent && liveCards(b).filter((k) => k.summary.createdBy.isAgent).length >= MAX_AGENT_CARDS_PER_BOARD) refuse(409, AGENTS_SHARE_FULL);
  }
  const page = <T>(rows: T[], limit = 50) => ({ rows: rows.slice(0, limit), hasMore: rows.length > limit });
  // ---- B5: assignees
  const sameMember = (a: { type: string; id: string }, type: string, id: string) => a.type === type && a.id === id;
  /** The (type, id) a call names, as a current member of the room; anything else is the API's one 404. */
  function memberOf(roomId: string, type: string, id: string): Author {
    const me = deps.me();
    const all: readonly (RoomMember | Author)[] = deps.members?.(roomId) ?? [me];
    const m = type === "user" || type === "agent" ? all.find((x) => sameMember(x, type, id)) : undefined;
    if (!m) return refuse(404, NO_SUCH_MEMBER);
    return {
      type: m.type, id: m.id, name: m.name, isAgent: m.isAgent,
      ...(m.ownerName ? { ownerName: m.ownerName } : {}), ...(m.ownerId ? { ownerId: m.ownerId } : {}),
    };
  }

  // ---- B6: comments
  let commentSeq = 0;
  /** The comment, its card and board and my role, or the API's 404 (a comment in a room I'm not in reads as unknown). */
  function commentFor(commentId: string): { b: Board; k: Card; c: Comment; role: RoomRole } {
    for (const b of boards) {
      for (const k of b.cards) {
        const c = k.comments.find((x) => x.view.id === commentId);
        if (!c) continue;
        try { return { b, k, c, role: deps.room(b.summary.roomId).myRole }; } catch { return refuse(404, COMMENT_NOT_FOUND); }
      }
    }
    return refuse(404, COMMENT_NOT_FOUND);
  }
  /** A post or a delete: one rev, which the card takes with its new count of comments that were not removed. */
  function countComments(b: Board, k: Card) {
    bump(b);
    const n = k.comments.filter((c) => !c.view.deleted).length;
    const { commentCount: _old, ...rest } = k.summary;
    k.summary = { ...rest, rev: b.summary.rev, ...(n ? { commentCount: n } : {}) };
  }
  const isMine = (c: Comment) => { const me = deps.me(); return c.view.author.type === me.type && c.view.author.id === me.id; };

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
      // TEMPLATES-SPEC T1: the same site templates (packages/shared templates.ts), the same sentence, checked after the
      // name and before the cap; no template is Blank.
      const template = req.template === undefined ? siteTemplate(BLANK_TEMPLATE)! : siteTemplate(req.template);
      if (!template) return refuse(400, UNKNOWN_TEMPLATE);
      if (live(roomId) >= MAX_BOARDS_PER_ROOM) refuse(409, TOO_MANY_BOARDS);
      const id = nextId("b");
      const keys = keysAfter(null, template.columns.length);
      const me = deps.me();
      const at = iso();
      const b: Board = {
        summary: { id, roomId, name, rev: 1, createdBy: me, createdAt: at },
        description,
        columns: template.columns.map((c, i) => ({ id: nextId("c"), boardId: id, name: c.name, position: keys[i], done: c.done === true })),
        cards: [],
        nextNumber: template.cards.length + 1,
      };
      // Starter cards #1..#n in template order at rev 1, each column's keys from keysAfter(null, k) as the API's.
      const positions = template.cards.map(() => "");
      template.columns.forEach((_, i) => {
        const mine = template.cards.flatMap((k, j) => (k.column === i ? [j] : []));
        keysAfter(null, mine.length).forEach((key, j) => { positions[mine[j]] = key; });
      });
      template.cards.forEach((k, i) => {
        const cardId = nextId("k");
        const columnId = b.columns[k.column].id;
        b.cards.push({
          summary: {
            id: cardId, boardId: id, roomId, columnId, number: i + 1, title: k.title, position: positions[i],
            version: 1, rev: 1, assignees: [], createdBy: me, createdAt: at, updatedAt: at,
          },
          body: k.body ?? "", revisions: [], comments: [],
          events: [{ id: ++seq, boardId: id, cardId, actor: me, kind: "card.created", data: { columnId }, at }],
        });
      });
      boards.push(b);
      deps.emit("board.created", roomId, eventOf(b));
      // board.created carries no cards: open boards read the starter cards again on board.reset (no card.created each).
      if (b.cards.length) deps.emit("board.reset", roomId, { boardId: id, rev: 1 });
      return boardView(b);
    },

    async getBoard(boardId) {
      await deps.wait(40); deps.requireSession();
      const { b } = boardFor(boardId);
      return boardView(b);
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
      // B3b: every card in the column, archived ones too; without moveTo that is the API's 409, with it the live ones
      // go to the end of that column's live cards in their order (keys from place()) and the archived ones change
      // column and keep their key (they hold no place), each with the board's new rev (version untouched), then
      // board.reset.
      const held = b.cards.filter((k) => k.summary.columnId === columnId).sort(byPlace);
      if (held.length && moveTo === undefined) refuse(409, COLUMN_HAS_CARDS);
      bump(b);
      if (held.length) {
        const carried = held.filter((k) => !k.summary.archived);
        const keys = carried.length ? place(b, moveTo!, { count: carried.length }).keys : [];
        held.forEach((k) => {
          const at = carried.indexOf(k);
          k.summary = { ...k.summary, columnId: moveTo!, ...(at >= 0 ? { position: keys[at] } : {}), rev: b.summary.rev, updatedAt: iso() };
          k.events.push({ id: ++seq, boardId: b.summary.id, cardId: k.summary.id, actor: deps.me(), kind: "card.moved", data: { fromColumnId: columnId, toColumnId: moveTo! }, at: iso() });
        });
      }
      b.columns = b.columns.filter((x) => x.id !== columnId);
      deps.emit("board.updated", b.summary.roomId, eventOf(b));
      if (held.length) deps.emit("board.reset", b.summary.roomId, { boardId: b.summary.id, rev: b.summary.rev });
    },

    // ---- B3b: cards, as B3a answers them
    async createCard(boardId, req) {
      await deps.wait(); deps.requireSession();
      const { b, role } = boardFor(boardId);
      mayWork(role);
      const title = cardTitle(req.title);
      const body = req.body === undefined ? "" : cardBody(req.body);
      writable(b);
      const column = req.columnId === undefined ? sorted(b.columns)[0] : b.columns.find((c) => c.id === req.columnId);
      if (!column) return refuse(400, NOT_THIS_BOARD);
      const me = deps.me();
      roomForOneMore(b, me.isAgent);
      bump(b);
      const placed = place(b, column.id); // the end of the column's live cards
      const at = iso();
      const id = nextId("k");
      const k: Card = {
        summary: {
          id, boardId, roomId: b.summary.roomId, columnId: column.id, number: b.nextNumber++, title, position: placed.keys[0],
          version: 1, rev: b.summary.rev, assignees: [], createdBy: me, createdAt: at, updatedAt: at,
        },
        body, revisions: [], events: [], comments: [],
      };
      k.events.push({ id: ++seq, boardId, cardId: id, actor: me, kind: "card.created", data: { columnId: column.id }, at });
      b.cards.push(k);
      deps.emit("card.created", b.summary.roomId, summaryOfCard(k));
      if (placed.rewrote) deps.emit("board.reset", b.summary.roomId, { boardId: b.summary.id, rev: b.summary.rev });
      return viewOfCard(k);
    },

    async getCard(cardId) {
      await deps.wait(40); deps.requireSession();
      return viewOfCard(cardFor(cardId).k);
    },

    async updateCard(cardId, req) {
      await deps.wait(); deps.requireSession();
      const { b, k, role } = cardFor(cardId);
      mayWork(role);
      const title = req.title === undefined ? undefined : cardTitle(req.title);
      const body = req.body === undefined ? undefined : cardBody(req.body);
      if (title === undefined && body === undefined) refuse(400, CARD_NOTHING);
      writable(b);
      if (k.summary.archived) refuse(409, CARD_ARCHIVED);
      if (req.version !== k.summary.version) refuse(409, CARD_CHANGED);
      const retitled = title !== undefined && title !== k.summary.title;
      const rewritten = body !== undefined && body !== k.body;
      if (!retitled && !rewritten) return viewOfCard(k);
      const at = iso();
      if (retitled) k.revisions.push({ id: ++seq, field: "title", oldText: k.summary.title, cause: "edit", by: deps.me(), at });
      if (rewritten) k.revisions.push({ id: ++seq, field: "body", oldText: k.body, cause: "edit", by: deps.me(), at });
      if (rewritten) k.body = body!;
      cardWrite(b, k, "card.edited", { title: retitled, body: rewritten }, { ...(retitled ? { title: title! } : {}), version: k.summary.version + 1 });
      deps.emit("card.updated", b.summary.roomId, summaryOfCard(k));
      return viewOfCard(k);
    },

    // ---- B4b: the move, as B4a answers it
    async moveCard(cardId, req) {
      await deps.wait(); deps.requireSession();
      // The mock's ids are not uuids: a name here is any non-empty string.
      const named = (v: unknown) => typeof v === "string" && v.trim() !== "";
      if (!named(req.columnId)) refuse(400, NOT_THIS_BOARD);
      for (const hint of [req.before, req.after]) if (hint !== undefined && !named(hint)) refuse(400, BAD_HINT);
      const { b, k, role } = cardFor(cardId);
      mayWork(role);
      writable(b);
      if (k.summary.archived) refuse(409, CARD_ARCHIVED);
      if (!b.columns.some((c) => c.id === req.columnId)) refuse(400, NOT_THIS_BOARD);
      // The target column's live cards without the mover (archived cards hold no place); a hint counts only when it
      // names one of them.
      const others = liveIn(b, req.columnId, k);
      const at = (id?: string) => (id === undefined ? -1 : others.findIndex((x) => x.summary.id === id));
      const bi = at(req.before);
      const ai = at(req.after);
      const slot = bi >= 0 ? bi : ai >= 0 ? ai + 1 : others.length;
      if (req.columnId === k.summary.columnId && slot === others.filter((x) => byPlace(x, k) < 0).length) return viewOfCard(k);
      const from = k.summary.columnId;
      cardWrite(b, k, "card.moved", { fromColumnId: from, toColumnId: req.columnId }, { columnId: req.columnId });
      // Two equal keys, a key this code never made or one that would be too long: place() gives the column fresh ones.
      const placed = place(b, req.columnId, { except: k, slot });
      k.summary = { ...k.summary, position: placed.keys[0] };
      deps.emit("card.updated", b.summary.roomId, summaryOfCard(k));
      if (placed.rewrote) deps.emit("board.reset", b.summary.roomId, { boardId: b.summary.id, rev: b.summary.rev });
      return viewOfCard(k);
    },

    async archiveCard(cardId) {
      await deps.wait(); deps.requireSession();
      const { b, k, role } = cardFor(cardId);
      mayWork(role);
      writable(b);
      if (k.summary.archived) return viewOfCard(k);
      cardWrite(b, k, "card.archived", {}, { archived: true });
      deps.emit("card.updated", b.summary.roomId, summaryOfCard(k));
      return viewOfCard(k);
    },

    async restoreCard(cardId) {
      await deps.wait(); deps.requireSession();
      const { b, k, role } = cardFor(cardId);
      mayWork(role);
      writable(b);
      if (!k.summary.archived) return viewOfCard(k);
      roomForOneMore(b, k.summary.createdBy.isAgent);
      cardWrite(b, k, "card.restored", {});
      // The end of its column's live cards, whatever key it had while archived.
      const placed = place(b, k.summary.columnId, { except: k });
      k.summary = { ...k.summary, position: placed.keys[0] };
      delete k.summary.archived;
      deps.emit("card.updated", b.summary.roomId, summaryOfCard(k));
      if (placed.rewrote) deps.emit("board.reset", b.summary.roomId, { boardId: b.summary.id, rev: b.summary.rev });
      return viewOfCard(k);
    },

    async listArchivedCards(boardId, opts = {}) {
      await deps.wait(40); deps.requireSession();
      const { b } = boardFor(boardId);
      const before = opts.before === undefined ? Infinity : Number(opts.before);
      const rows = b.cards.filter((k) => k.summary.archived && k.summary.number < before).sort((x, y) => y.summary.number - x.summary.number);
      const p = page(rows, opts.limit);
      return { cards: p.rows.map(summaryOfCard), hasMore: p.hasMore };
    },

    async cardActivity(cardId, opts = {}) {
      await deps.wait(40); deps.requireSession();
      const { k } = cardFor(cardId);
      const before = opts.before === undefined ? Infinity : Number(opts.before);
      const p = page([...k.events].filter((e) => e.id < before).reverse(), opts.limit);
      return { events: clone(p.rows), hasMore: p.hasMore };
    },

    async cardHistory(cardId) {
      await deps.wait(40); deps.requireSession();
      const { k, role } = cardFor(cardId);
      if (role !== "owner" && role !== "mod") refuse(403, HISTORY_MODS_ONLY);
      return { targetType: "card", targetId: k.summary.id, revisions: clone(k.revisions) };
    },

    // ---- B5: assignees, as boards/assignees.ts answers a person
    async assignCard(cardId, type, memberId) {
      await deps.wait(); deps.requireSession();
      const { b, k, role } = cardFor(cardId); // the card's 404 first
      const target = memberOf(b.summary.roomId, type, memberId); // then the member's
      mayWork(role);
      writable(b);
      if (k.summary.archived) refuse(409, CARD_ARCHIVED);
      if (k.summary.assignees.some((a) => sameMember(a, type, memberId))) return viewOfCard(k); // a repeat: nothing written
      if (k.summary.assignees.length >= MAX_ASSIGNEES) refuse(409, TOO_MANY_ASSIGNEES);
      cardWrite(b, k, "card.assigned", { memberType: type, memberId }, { assignees: [...k.summary.assignees, target] });
      deps.emit("card.updated", b.summary.roomId, summaryOfCard(k));
      return viewOfCard(k);
    },

    async unassignCard(cardId, type, memberId) {
      await deps.wait(); deps.requireSession();
      const { b, k, role } = cardFor(cardId);
      // A current member, or someone still on the card: anyone else is unknown.
      const on = k.summary.assignees.some((a) => sameMember(a, type, memberId));
      if (!on) memberOf(b.summary.roomId, type, memberId);
      mayWork(role);
      writable(b);
      if (k.summary.archived) refuse(409, CARD_ARCHIVED);
      if (!on) return viewOfCard(k);
      cardWrite(b, k, "card.unassigned", { memberType: type, memberId }, { assignees: k.summary.assignees.filter((a) => !sameMember(a, type, memberId)) });
      deps.emit("card.updated", b.summary.roomId, summaryOfCard(k));
      return viewOfCard(k);
    },

    // ---- B6: comments, as boards/comments.ts answers a person
    async listCardComments(cardId, opts = {}) {
      await deps.wait(40); deps.requireSession();
      const { k } = cardFor(cardId);
      const before = opts.before === undefined ? Infinity : Number(opts.before);
      const p = page(k.comments.filter((c) => c.view.seq < before).sort((x, y) => y.view.seq - x.view.seq), opts.limit);
      return { comments: p.rows.map((c) => clone(c.view)), hasMore: p.hasMore };
    },

    async postCardComment(cardId, req) {
      await deps.wait(); deps.requireSession();
      const { b, k, role } = cardFor(cardId); // the card's 404 first; every role may comment, a guest too
      const body = commentBody(req.body, COMMENT_EMPTY);
      const refs = mentionRefs(req.mentions);
      const me = deps.me();
      if (refs.some((r) => sameMember(r, me.type, me.id))) refuse(400, CANT_MENTION_SELF);
      writable(b);
      if (k.summary.archived) refuse(409, CARD_ARCHIVED);
      const all: readonly (RoomMember | Author)[] = deps.members?.(b.summary.roomId) ?? [me];
      const missing = refs.find((r) => !all.some((m) => sameMember(m, r.type, r.id)));
      if (missing) refuse(400, notInRoom(missing.id));
      const guest = role === "guest";
      const guestMay = [...k.summary.assignees, k.summary.createdBy];
      if (guest && refs.some((r) => !guestMay.some((m) => sameMember(m, r.type, r.id)))) refuse(400, GUESTS_MENTION);
      const c: Comment = {
        view: {
          id: nextId("cm"), cardId: k.summary.id, roomId: b.summary.roomId, seq: ++commentSeq, author: me, body,
          // A guest's mentions only notify and are not kept, so no read shows them (the API's rule).
          ...(refs.length && !guest ? { mentions: refs } : {}),
          createdAt: iso(),
        },
        revisions: [],
      };
      k.comments.push(c);
      countComments(b, k);
      deps.emit("comment.created", b.summary.roomId, clone(c.view));
      deps.emit("card.updated", b.summary.roomId, summaryOfCard(k));
      return clone(c.view);
    },

    async editCardComment(commentId, text) {
      await deps.wait(); deps.requireSession();
      const { b, k, c } = commentFor(commentId);
      if (!isMine(c)) refuse(403, ONLY_YOUR_COMMENTS);
      if (c.view.deleted) refuse(409, COMMENT_DELETED);
      const body = commentBody(text, COMMENT_EMPTY_EDIT);
      if (body === c.view.body) return clone(c.view);
      writable(b);
      if (k.summary.archived) refuse(409, CARD_ARCHIVED);
      const at = iso();
      c.revisions.push({ id: ++seq, field: "body", oldText: c.view.body, cause: "edit", by: deps.me(), at });
      c.view = { ...c.view, body, editedAt: at };
      deps.emit("comment.edited", b.summary.roomId, clone(c.view));
      return clone(c.view);
    },

    async deleteCardComment(commentId) {
      await deps.wait(); deps.requireSession();
      const { b, k, c, role } = commentFor(commentId);
      if (!isMine(c) && role !== "owner" && role !== "mod") refuse(403, DELETE_RIGHTS);
      if (c.view.deleted) return; // a repeat: nothing written
      c.revisions.push({ id: ++seq, field: "body", oldText: c.view.body, cause: "delete", by: deps.me(), at: iso() });
      const { id, cardId, roomId, seq: at, author, createdAt } = c.view;
      c.view = { id, cardId, roomId, seq: at, author, body: "", createdAt, deleted: true };
      countComments(b, k);
      deps.emit("comment.deleted", b.summary.roomId, clone(c.view));
      deps.emit("card.updated", b.summary.roomId, summaryOfCard(k));
    },

    async cardCommentHistory(commentId) {
      await deps.wait(40); deps.requireSession();
      const { c, role } = commentFor(commentId);
      if (role !== "owner" && role !== "mod") refuse(403, COMMENT_HISTORY_MODS_ONLY);
      return { targetType: "comment", targetId: c.view.id, revisions: clone(c.revisions) };
    },

    async myCards(roomId) {
      await deps.wait(40); deps.requireSession();
      if (roomId !== undefined) { try { deps.room(roomId); } catch { refuse(404, ROOM_NOT_FOUND); } }
      const me = deps.me();
      const inMyRooms = (b: Board) => { try { deps.room(b.summary.roomId); return true; } catch { return false; } };
      return boards
        .filter((b) => !b.summary.archived && (roomId === undefined || b.summary.roomId === roomId) && inMyRooms(b))
        .flatMap((b) => liveCards(b))
        .filter((k) => k.summary.assignees.some((a) => sameMember(a, me.type, me.id)))
        .sort((x, y) => (x.summary.updatedAt > y.summary.updatedAt ? -1 : x.summary.updatedAt < y.summary.updatedAt ? 1 : x.summary.id > y.summary.id ? -1 : 1))
        .slice(0, MY_CARDS_MAX)
        .map(summaryOfCard);
    },
  };
}
