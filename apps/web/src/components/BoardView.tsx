// What: a room's board (PHASE3-SPEC B2b), at /r/:roomId/board/:boardId (and /r/:roomId/board, which opens the room's
// oldest live board or offers to make one). The room header with the CHAT | BOARD switch, a picker of the room's live
// boards, + NEW BOARD, and the open board: its name and description, its columns in order, and for anyone who may work
// (not a guest) ADD COLUMN, RENAME, mark DONE, move left or right, and delete; the owner, a mod or the board's creator
// also renames, describes, archives and restores the board. Cards come with B3b ("No cards yet").
// Why: the first thing the owner clicks in a shared workspace; it must stay right while other people change it, so it
// takes board events from the room's socket subscription (board.created, board.updated, board.reset arrive as room
// events, not op frames: see the spec's B2b correction), re-reads the board on every reconnect, when the room's
// subscription is acknowledged (events before that could be missed), on board.reset, and after each of my own writes,
// and keeps whichever is newer by the board's rev (live/board-state.ts). Every name is rendered as text, never HTML.
// B3b (2026-12-03): the cards. Each column lists its live cards in order (`#n title`, a link to the card's address) and,
// for anyone who may work, + CARD (a title, added at the end of that column). /r/:roomId/card/:cardId opens the card in
// a dialog over its board (components/CardDialog.tsx; the board is found from the card when the address names only the
// card). card.created and card.updated come with the room's subscription like the board's events and follow the same
// rule per card: the higher rev wins (live/board-state.ts), so a slow read never takes back a newer card.
// B4b (2026-12-03): MOVE on every card for anyone who may work (components/CardMoveMenu.tsx): the board's other columns,
// and UP, DOWN, TOP, BOTTOM inside the card's column. My move's answer goes on the board like an event and the board is
// read again after it; another person's move arrives as card.updated (and board.reset when the API rewrote a column's
// keys). A refusal shows the API's sentence above the board. No drag.
// Review fix (2026-12-03): a create or a restore can make the API rewrite a column's keys too (board.reset follows its
// card event). The reset is judged against the last read applied, not the board's rev (live/board-state.ts says why),
// so the board held here is a ShownBoard and a new board's answer goes in through applyBoardRead.
// How to tell it works: live/board-state.test.ts (the rules), e2e/card-moves.mjs (moves), e2e/boards.mjs (two people in one room: one makes a board
// and adds and renames a column, the other sees both without a reload; phone width; nothing scrolls sideways),
// e2e/cards.mjs (a card made by one person shows for the other without a reload; the dialog by its address; the stale
// edit's reload message; phone width).
// B5 (2026-12-03): a card on the board says who it is assigned to in one short line under it ("Assigned to Avery and
// Blake": live/assignees.ts), the card dialog gets the room's members for its ASSIGN control, and MY CARDS in the board
// bar opens the list of this room's cards assigned to me (components/MyCards.tsx, GET /cards/mine). An assignment by
// someone else arrives as card.updated like any other card change.
// B6 (2026-12-03): a card on the board says how many comments it holds, in words ("3 comments": live/comments.ts;
// the number is CardSummary.commentCount and follows card.updated like every other card change), and the card dialog
// gets who I am, my role and whether the board is archived for its COMMENTS section (components/CardComments.tsx).
// Reactions (2026-12-03): when I move a card into a done column with MOVE, the thumbs-up robot plays once in the
// corner (art/reaction-rules.ts decides, art/ReactionLayer.tsx plays it); never for a live event or a create.
// TEMPLATES-SPEC T1 (2026-12-03): + NEW BOARD opens NewBoardForm (below): "Board name" and "Start from", a native select
// of the site templates with a preview of each; a template board's answer carries its starter cards and goes in as a
// read, as before. e2e/templates.mjs.
// Agent review (2026-12-04): a column's done switch read just "Done" (it looked like a button that finishes something,
// and Jason's "new board" ended with every column done); it says "Make done column" / "Done column ✓" now
// (components/column-done.ts says why).
// Kanban words (owner's call 2026-12-09): where people read it, a board is a "Kanban board", so they know what it is
// and how it works: + NEW KANBAN BOARD, KANBAN BOARD over the board's name, the empty states and the how-to line. The
// picker label, the room tab and every code, API and agent name stay "board".
// Beta card #38 (2026-12-10, a fresh-user walk: "board cards can't be dragged; column tools crowd the cards"):
// 1. Drag. For anyone who may work, a card is draggable (native HTML5 drag, no library): over a column a line shows
//    where it will land (the gap nearest the pointer), and the drop sends the MOVE menu's own intent
//    (components/card-drag.ts dropRequest: a column and the card to land before, none for the end), through the same
//    moveCard as the menu, so the reaction rule is asked the same question. A drop that changes nothing sends nothing.
//    Only a card from this board is a drop (its own drag type), never a file or a link. MOVE stays on every card: a
//    phone's touch drag is unreliable, and it is the keyboard's and the screen reader's way.
// 2. The column's tools (RENAME, MOVE LEFT/RIGHT, the done switch, DELETE) moved from two rows over the cards into
//    one ⋮ menu in the column's head (components/ColumnMenu.tsx), so the cards get the column.
// How to tell it works (#38): components/card-drag.test.ts, components/column-menu.test.tsx,
// components/board-drag.test.tsx, e2e/board-drag.mjs.
// What makes it stale: the description's agent rule changing, DOCS joining the switch, the move intent's shape (the
// menu and the drag both send it).
import { useCallback, useEffect, useRef, useState, type DragEvent as ReactDragEvent, type FormEvent, type MouseEvent as ReactMouseEvent } from "react";
import { Link, useNavigate } from "react-router-dom";
import {
  BLANK_TEMPLATE, BOARD_DESCRIPTION_MAX, BOARD_NAME_MAX, CARD_TITLE_MAX, COLUMN_NAME_MAX, pickableTemplates, siteTemplate,
  templateOptionLabel, templatePreview,
  type BoardColumn, type BoardSummary, type BoardView as Board, type CardSummary, type MoveCardRequest, type Room, type RoomMember,
} from "@commons/shared";
import { api } from "../api/client";
import {
  applyBoardEvent, applyBoardList, applyBoardRead, applyBoardSummary, applyCardAnswer, canChangeBoard, canWork, cardsIn, pickBoard,
  type ShownBoard,
} from "../live/board-state";
import { assignedLine } from "../live/assignees";
import { commentCountWords } from "../live/comments";
import { reactionForCardChange } from "../art/reaction-rules";
import { playReaction } from "../art/reactions";
import { CardDialog } from "./CardDialog";
import { CardMoveMenu } from "./CardMoveMenu";
import { CARD_DRAG_TYPE, dropRequest, dropSlot } from "./card-drag"; // Beta card #38: drag sends the menu's intents
import { ColumnMenu } from "./ColumnMenu"; // Beta card #38: the column's tools behind one ⋮
import { MyCards } from "./MyCards";
import { nameAfterPick, nameAfterTyping, type NameState } from "./new-board-form";
import { NotificationBell } from "./NotificationBell";
import { refusalOf, type Refusal } from "./refusal-help"; // a column that still holds cards says how to empty it
import { RefusalText } from "./RefusalText";
import { RoomTabs } from "./RoomTabs";
import "./Board.css";
import { MenuButton } from "./Spine"; // SPACES-SPEC S1: the ☰ carries a dot when another space has unread
import { PopOutButton } from "./FloatingChat"; // floating chat (2026-12-04): pop this room's chat out over its board or docs

export interface BoardViewProps {
  room: Room;
  /** The board in the address; absent on /r/:roomId/board. */
  boardId?: string;
  /** B3b: the card in the address (/r/:roomId/card/:cardId), opened in a dialog over its board. */
  cardId?: string;
  members: RoomMember[];
  meId: string;
  onOpenRooms: () => void;
  onOpenMembers: () => void;
}

/** The API's sentence (both implementations put it in the error's message), or a plain fallback. */
const said = (e: unknown) => (e instanceof Error && e.message ? e.message : "That didn't work. Try again.");

export function BoardView({ room, boardId, cardId, members, meId, onOpenRooms, onOpenMembers }: BoardViewProps) {
  const nav = useNavigate();
  const [boards, setBoards] = useState<BoardSummary[]>();
  const [board, setBoard] = useState<ShownBoard>();
  const [loadError, setLoadError] = useState<string>();
  const [error, setError] = useState<Refusal>(); // refusals ticket (2026-12-05): a sentence and, for some, a next step
  const [busy, setBusy] = useState(false);
  const [creating, setCreating] = useState(false);
  const [mineOpen, setMineOpen] = useState(false); // B5: the MY CARDS panel
  const work = canWork(room);
  // B3b: a card's address names no board; the card says which (until it has answered, no board is picked for it).
  const [cardBoard, setCardBoard] = useState<{ cardId: string; boardId?: string }>();
  useEffect(() => {
    if (!cardId || boardId) return;
    let live = true;
    api.getCard(cardId).then(
      (c) => { if (live) setCardBoard({ cardId, boardId: c.boardId }); },
      () => { if (live) setCardBoard({ cardId }); },
    );
    return () => { live = false; };
  }, [cardId, boardId]);
  // A card on the board already shown (a click on it) needs no lookup, so the board stays put under the dialog.
  const onShown = cardId && board?.cards.some((c) => c.id === cardId) ? board.board.id : undefined;
  const cardPending = !!cardId && !boardId && !onShown && cardBoard?.cardId !== cardId;
  const shownId = cardPending ? undefined : pickBoard(boards, boardId ?? onShown ?? (cardBoard?.cardId === cardId ? cardBoard?.boardId : undefined));

  // The board shown, also in a ref: events, reads and write answers each decide against the newest one (board-state).
  // It is a ShownBoard: the view plus the rev of the last read applied, which board.reset is judged against.
  const boardRef = useRef<ShownBoard>();
  const shownRef = useRef<string>();
  shownRef.current = shownId;
  const put = useCallback((v: ShownBoard | undefined) => { boardRef.current = v; setBoard(v); }, []);

  const loadList = useCallback(() => {
    api.listBoards(room.id).then(setBoards, (e) => setLoadError(said(e)));
  }, [room.id]);

  /** GET the open board; a read older than an event already shown is kept and read again (at most three tries). */
  const reread = useCallback(async () => {
    const id = shownRef.current;
    if (!id) return;
    for (let i = 0; i < 3; i++) {
      let read: Board;
      try {
        read = await api.getBoard(id);
      } catch (e) {
        if (shownRef.current === id) setLoadError(said(e));
        return;
      }
      if (shownRef.current !== id) return; // another board was opened meanwhile
      setLoadError(undefined);
      const step = applyBoardRead(boardRef.current, read);
      put(step.view);
      if (!step.reread) return;
    }
  }, [put]);

  useEffect(() => { setBoards(undefined); loadList(); }, [loadList]);

  // A board opened (or none): forget the last one at once, so its columns never show under another board's name.
  useEffect(() => {
    if (boardRef.current?.board.id !== shownId) put(undefined);
    setLoadError(undefined);
    setError(undefined);
    if (shownId) void reread();
  }, [shownId, put, reread]);

  // /r/:roomId/board names no board: once the list is in, the address names the board shown (a reload keeps it).
  useEffect(() => {
    if (!boardId && !cardId && boards?.length) nav(`/r/${room.id}/board/${boards[0].id}`, { replace: true });
  }, [boardId, cardId, boards, room.id, nav]);

  // The room's board and card events (they come with the room's subscription, like its messages).
  useEffect(() => api.subscribe([room.id], (ev) => {
    if (ev.roomId !== room.id || !(ev.event.startsWith("board.") || ev.event.startsWith("card."))) return;
    setBoards((prev) => applyBoardList(prev, ev));
    const step = applyBoardEvent(boardRef.current, ev);
    if (step.view !== boardRef.current) put(step.view);
    if (step.reread) void reread();
  }), [room.id, put, reread]);

  // Re-read on every reconnect (events sent meanwhile are lost) and whenever the room's subscription is acknowledged
  // again (an event between my GET and the hub's ack would be missed too).
  useEffect(() => api.onReconnect(() => { loadList(); void reread(); }), [loadList, reread]);
  const wasLive = useRef(api.isLiveFor(room.id));
  useEffect(() => api.onLiveChange(() => {
    const live = api.isLiveFor(room.id);
    if (live && !wasLive.current) { loadList(); void reread(); }
    wasLive.current = live;
  }), [room.id, loadList, reread]);

  /** One write at a time; its refusal is shown in the API's words; the board is read again after it either way. */
  async function act(fn: () => Promise<unknown>): Promise<boolean> {
    setBusy(true);
    setError(undefined);
    try {
      await fn();
      return true;
    } catch (e) {
      setError(refusalOf(e, said(e)));
      return false;
    } finally {
      setBusy(false);
      void reread();
    }
  }

  async function createBoard(name: string, template: string) {
    let made: Board | undefined;
    // TEMPLATES-SPEC T1: Blank sends no `template`, so its request is today's create word for word.
    const ok = await act(async () => { made = await api.createBoard(room.id, { name, ...(template !== BLANK_TEMPLATE ? { template } : {}) }); });
    if (ok && made) {
      const b = made;
      setCreating(false);
      setBoards((prev) => (prev && !prev.some((x) => x.id === b.board.id) ? [...prev, b.board] : prev));
      put(applyBoardRead(undefined, b).view); // the answer is the whole new board: it goes in as a read does
      nav(`/r/${room.id}/board/${b.board.id}`);
    }
  }

  /** B3b: a card write's answer (mine) on the board, by the same rule as an event: the higher rev wins. */
  const onCard = useCallback((c: CardSummary) => { const next = applyCardAnswer(boardRef.current, c); if (next !== boardRef.current) put(next); }, [put]);

  const memberCount = members.length;
  const view = board && board.board.id === shownId ? board : undefined;
  const archivedShown = view?.board.archived === true;
  const mayChange = !!view && work && canChangeBoard(room.myRole, meId, view.board);
  const closeCard = () => nav(shownId ? `/r/${room.id}/board/${shownId}` : `/r/${room.id}/board`);

  return (
    <section className="roomview boardview" aria-label={`#${room.name} board`}>
      <header className="roomhead with-tabs">
        <MenuButton onClick={onOpenRooms} />
        <span className="head-title">
          <span className="name pix" title={`#${room.name}`}>#{room.name.toUpperCase()}</span>
        </span>
        <RoomTabs room={room} current="board" />
        <span className="head-spacer" />
        <PopOutButton roomId={room.id} />
        <button type="button" className="iconbtn only-narrow members-btn" onClick={onOpenMembers} aria-label="Show members">
          <span className="pix">{memberCount}</span> ☺
        </button>
        <NotificationBell meId={meId} />
      </header>

      <div className="board-page">
        <div className="board-bar">
          {boards && boards.length > 0 && (
            <label className="board-pick">
              <span className="pix">BOARD</span>
              <select value={shownId ?? ""} onChange={(e) => nav(`/r/${room.id}/board/${e.target.value}`)}>
                {boards.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
                {view && !boards.some((b) => b.id === view.board.id) && (
                  <option value={view.board.id}>{view.board.name}{archivedShown ? " (archived)" : ""}</option>
                )}
              </select>
            </label>
          )}
          {work && !creating && (
            <button type="button" className="btn pix" onClick={() => { setCreating(true); setError(undefined); }}>+ NEW KANBAN BOARD</button>
          )}
          {!room.dm && (
            <button type="button" className="btn btn-ghost pix my-cards-toggle" aria-expanded={mineOpen} onClick={() => setMineOpen((o) => !o)}>MY CARDS</button>
          )}
        </div>
        {mineOpen && <MyCards roomId={room.id} boards={boards} />}
        {creating && (
          <NewBoardForm busy={busy} onSubmit={createBoard} onCancel={() => setCreating(false)} />
        )}
        {error && <p className="board-error" role="alert"><RefusalText r={error} /></p>}

        {loadError && !view ? (
          <p className="board-empty muted">{loadError}</p>
        ) : !boards || cardPending ? (
          <p className="board-empty pix muted">LOADING…</p>
        ) : !shownId ? (
          <div className="board-empty">
            <p className="pix">NO KANBAN BOARDS IN #{room.name.toUpperCase()} YET.</p>
            <p className="muted">
              {work ? `Make one with + NEW KANBAN BOARD: start blank, or from a template like ${siteTemplate("plan-a-build")?.name ?? "Plan a build"}.` : room.dm ? "A direct message has no boards." : "Guests can look at boards but can't make one."}
            </p>
          </div>
        ) : !view ? (
          <p className="board-empty pix muted">LOADING…</p>
        ) : (
          <BoardBody
            key={view.board.id} roomId={room.id} view={view} work={work && !archivedShown} mayChange={mayChange} busy={busy} act={act}
            onSummary={(b) => { put(applyBoardSummary(boardRef.current, b)); setBoards((prev) => applyBoardList(prev, { event: "board.updated", roomId: room.id, data: { board: b, columns: view.columns }, at: "" })); }}
            onArchived={() => nav(`/r/${room.id}/board`)}
            onCard={onCard} meId={meId}
          />
        )}
      </div>
      {cardId && !cardPending && (
        <CardDialog
          key={cardId} roomId={room.id} cardId={cardId} columns={view?.columns ?? []} view={view} members={members} work={work && !archivedShown}
          meId={meId} role={room.myRole} boardArchived={archivedShown}
          onClose={closeCard} onAnswer={onCard} onMoved={() => void reread()}
        />
      )}
    </section>
  );
}

interface BodyProps {
  roomId: string;
  view: Board;
  work: boolean;
  mayChange: boolean;
  busy: boolean;
  act: (fn: () => Promise<unknown>) => Promise<boolean>;
  onSummary: (b: BoardSummary) => void;
  onArchived: () => void;
  onCard: (c: CardSummary) => void;
  /** Reactions (2026-12-03): who I am, so my own move into a done column can play the thumbs-up. */
  meId: string;
}

function BoardBody({ roomId, view, work, mayChange, busy, act, onSummary, onArchived, onCard, meId }: BodyProps) {
  const { board, columns } = view;
  const [editing, setEditing] = useState(false);
  const [archiveAsk, setArchiveAsk] = useState(false);
  const [name, setName] = useState(board.name);
  const [description, setDescription] = useState(board.description ?? "");
  const [newColumn, setNewColumn] = useState("");
  // Beta card #38: the card being dragged, and the gap it would land in (a column and a slot among its other cards).
  const [dragId, setDragId] = useState<string>();
  const [dropAt, setDropAt] = useState<DropAt>();
  const drag: DragState = {
    dragId, dropAt,
    start: (id) => { setDragId(id); setDropAt(undefined); },
    over: (at) => setDropAt((prev) => (prev?.columnId === at?.columnId && prev?.slot === at?.slot ? prev : at)),
    end: () => { setDragId(undefined); setDropAt(undefined); },
  };

  async function saveBoard(e: FormEvent) {
    e.preventDefault();
    let b: BoardSummary | undefined;
    if (await act(async () => { b = await api.updateBoard(board.id, { name, description }); })) {
      if (b) onSummary(b);
      setEditing(false);
    }
  }
  async function archive(archived: boolean) {
    let b: BoardSummary | undefined;
    if (await act(async () => { b = await api.updateBoard(board.id, { archived }); })) {
      if (b) onSummary(b);
      setArchiveAsk(false);
      if (archived) onArchived();
    }
  }
  async function addColumn(e: FormEvent) {
    e.preventDefault();
    if (await act(() => api.addColumn(board.id, { name: newColumn }))) setNewColumn("");
  }

  return (
    <section className="board" aria-label={`Kanban board ${board.name}`}>
      <div className="board-title">
        {/* Owner's call (2026-12-09): people see what this is; the board's own name stays the big line. */}
        <div className="board-heading">
          <span className="board-kind pix">KANBAN BOARD</span>
          <h2 className="board-name">{board.name}</h2>
        </div>
        {board.archived && <span className="board-tag pix">ARCHIVED</span>}
        {mayChange && !editing && !board.archived && (
          <span className="board-actions">
            <button type="button" className="btn btn-ghost pix" onClick={() => { setName(board.name); setDescription(board.description ?? ""); setEditing(true); }}>RENAME</button>
            {archiveAsk ? (
              <>
                <button type="button" className="btn pix" disabled={busy} onClick={() => void archive(true)}>YES, ARCHIVE</button>
                <button type="button" className="btn btn-ghost pix" onClick={() => setArchiveAsk(false)}>KEEP</button>
              </>
            ) : (
              <button type="button" className="btn btn-ghost pix" onClick={() => setArchiveAsk(true)}>ARCHIVE</button>
            )}
          </span>
        )}
        {mayChange && board.archived && (
          <button type="button" className="btn pix" disabled={busy} onClick={() => void archive(false)}>RESTORE</button>
        )}
      </div>
      {editing ? (
        <form className="board-form board-edit" onSubmit={(e) => void saveBoard(e)}>
          <label className="field">
            <span className="pix">NAME</span>
            <input value={name} maxLength={BOARD_NAME_MAX} onChange={(e) => setName(e.target.value)} autoFocus />
          </label>
          <label className="field">
            <span className="pix">DESCRIPTION</span>
            <textarea value={description} maxLength={BOARD_DESCRIPTION_MAX} rows={2} onChange={(e) => setDescription(e.target.value)} />
          </label>
          <div className="board-form-buttons">
            <button type="submit" className="btn pix" disabled={busy}>SAVE</button>
            <button type="button" className="btn btn-ghost pix" onClick={() => setEditing(false)}>CANCEL</button>
          </div>
        </form>
      ) : (
        board.description && <p className="board-desc">{board.description}</p>
      )}
      {board.archived && <p className="muted small">This board is archived: it can be read, not changed.</p>}
      {/* Ticket d-20261202-234241: an empty board says what it is for (Jason on the first live board: "seems to work I
          dont know how to use it but the buttons button"). It goes away with the first card. B4b: "empty" counts the
          cards on the board, not the archived ones the state keeps so that nothing older can put them back. */}
      {!board.archived && !view.cards.some((k) => !k.archived) && (
        <p className="board-how muted">
          A Kanban board tracks jobs: each column is a stage, each card is one job, and cards move left to right as the work moves along.{work ? " Add one with + CARD under a column." : ""}
        </p>
      )}

      <ol className="board-cols" aria-label="Columns">
        {columns.map((c, i) => (
          <ColumnBox
            key={c.id} roomId={roomId} boardId={board.id} view={view} column={c} cards={cardsIn(view, c.id)} left={columns[i - 1]} right={columns[i + 1]}
            last={columns.length === 1} work={work} busy={busy} act={act} onCard={onCard} meId={meId} drag={drag}
          />
        ))}
        {work && (
          <li className="board-col board-add">
            <form onSubmit={(e) => void addColumn(e)}>
              <label className="field">
                <span className="pix">ADD COLUMN</span>
                <input value={newColumn} maxLength={COLUMN_NAME_MAX} placeholder="Column name" onChange={(e) => setNewColumn(e.target.value)} />
              </label>
              <button type="submit" className="btn pix" disabled={busy || !newColumn.trim()}>ADD</button>
            </form>
          </li>
        )}
      </ol>
    </section>
  );
}

interface ColumnProps {
  roomId: string;
  boardId: string;
  /** B4b: the whole board, for each card's MOVE TO menu (the other columns, and what is above and below the card). */
  view: Board;
  column: BoardColumn;
  /** B3b: the column's live cards, in order. */
  cards: CardSummary[];
  left?: BoardColumn;
  right?: BoardColumn;
  last: boolean;
  work: boolean;
  busy: boolean;
  act: (fn: () => Promise<unknown>) => Promise<boolean>;
  onCard: (c: CardSummary) => void;
  meId: string;
  /** Beta card #38: the board's one drag (which card, where it would land), shared by every column. */
  drag: DragState;
}

/** Beta card #38: where a dragged card would land: a column and a gap among its cards (the dragged one left out). */
interface DropAt { columnId: string; slot: number }
interface DragState {
  dragId?: string;
  dropAt?: DropAt;
  start: (cardId: string) => void;
  over: (at: DropAt | undefined) => void;
  end: () => void;
}

function ColumnBox({ roomId, boardId, view, column: c, cards, left, right, last, work, busy, act, onCard, meId, drag }: ColumnProps) {
  const [renaming, setRenaming] = useState(false);
  const [adding, setAdding] = useState(false);
  const nav = useNavigate();

  // Owner's report (2026-12-03, TG 36823/36825, his Fold): only the title box opened a card, so a tap on "Assigned to
  // Ren", "4 comments" or the space around them did nothing. A tap anywhere on the card now opens it, unless it lands
  // on a control of its own (MOVE, a menu item, a link). The title box stays the keyboard and screen-reader target.
  function openFromTap(e: ReactMouseEvent<HTMLLIElement>, cardId: string) {
    if (e.defaultPrevented || e.button !== 0) return;
    const t = e.target as HTMLElement | null;
    if (t?.closest("a, button, input, select, textarea, label, [role='menu'], [role='menuitem']")) return;
    if (window.getSelection()?.toString()) return; // someone selecting text is not opening the card
    nav(`/r/${roomId}/card/${cardId}`);
  }

  async function rename(name: string) {
    if (await act(() => api.updateColumn(c.id, { name }))) setRenaming(false);
  }
  async function addCard(title: string) {
    if (await act(async () => onCard(await api.createCard(boardId, { title, columnId: c.id })))) setAdding(false);
  }
  /**
   * B4b: the menu's intent to the API; its answer goes on the board like an event (act reads the board again after).
   * Beta card #38: a drop sends it too, from the card's own column (`from`), which a drop's column is not.
   */
  const moveCard = (cardId: string, req: MoveCardRequest, from = c.id) => act(async () => {
    const out = await api.moveCard(cardId, req);
    onCard(out);
    // Reactions (2026-12-03): my own move into a done column plays the thumbs-up (art/reaction-rules.ts says when).
    // The card was in `from` when MOVE was pressed (or the drag began). Nothing else says where it went, so the layer says it.
    const to = view.columns.find((k) => k.id === out.columnId);
    const name = reactionForCardChange({ kind: "move", via: "my-answer", actorId: meId, meId, fromColumnId: from, toColumnId: out.columnId, columns: view.columns });
    if (name) playReaction(name, { userId: meId, words: `Card ${out.number} moved to ${to?.name ?? "Done"}` });
  });

  // Beta card #38: a card dragged over this column. Only a drag that began on this board's card counts (its own type,
  // and the board's dragId), so a file or a link dragged in is left to the browser.
  const { dragId, dropAt } = drag;
  const ours = (e: ReactDragEvent) => !!dragId && (!e.dataTransfer?.types || [...e.dataTransfer.types].includes(CARD_DRAG_TYPE));
  function slotAt(e: ReactDragEvent<HTMLLIElement>): number {
    const rows = [...e.currentTarget.querySelectorAll<HTMLElement>(".col-card")].filter((el) => el.dataset.cardId !== dragId);
    return dropSlot(rows.map((el) => { const r = el.getBoundingClientRect(); return { top: r.top, bottom: r.bottom }; }), e.clientY);
  }
  function onDragOver(e: ReactDragEvent<HTMLLIElement>) {
    if (!ours(e)) return;
    e.preventDefault(); // this column takes the drop
    if (e.dataTransfer) e.dataTransfer.dropEffect = "move";
    drag.over({ columnId: c.id, slot: slotAt(e) });
  }
  function onDragLeave(e: ReactDragEvent<HTMLLIElement>) {
    if (dropAt?.columnId !== c.id) return;
    const to = e.relatedTarget as Node | null;
    if (!to || !e.currentTarget.contains(to)) drag.over(undefined);
  }
  function onDrop(e: ReactDragEvent<HTMLLIElement>) {
    if (!ours(e) || !dragId) return;
    e.preventDefault();
    const id = dragId;
    const from = view.cards.find((k) => k.id === id)?.columnId;
    const req = dropRequest(view, id, c.id, slotAt(e));
    drag.end();
    if (req && !busy) void moveCard(id, req, from);
  }
  // Where the card would land, none when the drop would change nothing: a bar drawn above the card it lands before
  // (drop-before) or under the last card (drop-after). The bar takes no room of its own (Board.css), so the cards
  // never shift under the pointer while it moves.
  const showAt = dragId && dropAt?.columnId === c.id && dropRequest(view, dragId, c.id, dropAt.slot) ? dropAt.slot : undefined;
  const others = cards.filter((k) => k.id !== dragId);
  const markOf = (id: string) => (showAt === undefined ? "" : others[showAt]?.id === id ? " drop-before" : showAt === others.length && others[others.length - 1]?.id === id ? " drop-after" : "");
  const rows = cards.map((k) => (
      <li
        key={k.id} className={`col-card${k.id === dragId ? " dragging" : ""}${markOf(k.id)}`} data-card-id={k.id} onClick={(e) => openFromTap(e, k.id)}
        draggable={work || undefined}
        onDragStart={work ? (e) => {
          if (busy) { e.preventDefault(); return; } // one write at a time, as the menu
          e.dataTransfer?.setData(CARD_DRAG_TYPE, k.id);
          if (e.dataTransfer) e.dataTransfer.effectAllowed = "move";
          drag.start(k.id);
        } : undefined}
        onDragEnd={work ? () => drag.end() : undefined}
      >
        {/* Title as text inside a link: nothing in it is parsed or rendered as HTML. Not draggable itself: the row is. */}
        <Link className="board-card" to={`/r/${roomId}/card/${k.id}`} aria-label={`Card ${k.number}: ${k.title}`} draggable={false}>
          <span className="card-num pix">#{k.number}</span> <span className="card-chip-title">{k.title}</span>
        </Link>
        {work && <CardMoveMenu card={k} view={view} busy={busy} onMove={(req) => moveCard(k.id, req)} />}
        {/* B5: who it is assigned to, in words, under the card (names as text). */}
        {k.assignees.length > 0 && <p className="card-chip-assigned muted small">{assignedLine(k)}</p>}
        {/* B6: how many comments it holds, in words (nothing at none). */}
        {commentCountWords(k) && <p className="card-chip-comments muted small">{commentCountWords(k)}</p>}
      </li>
  ));

  return (
    <li
      className={`board-col${c.done ? " done" : ""}${showAt !== undefined ? " drop-target" : ""}`} aria-label={`Column ${c.name}`}
      onDragOver={work ? onDragOver : undefined} onDragLeave={work ? onDragLeave : undefined} onDrop={work ? onDrop : undefined}
    >
      <div className="col-head">
        {renaming ? (
          <NameForm label="Name" initial={c.name} max={COLUMN_NAME_MAX} submit="SAVE" busy={busy} onSubmit={rename} onCancel={() => setRenaming(false)} className="col-rename" />
        ) : (
          <h3 className="col-name">{c.name}</h3>
        )}
        {c.done && !renaming && <span className="board-tag pix" title="Cards here count as done">DONE</span>}
        {/* Beta card #38: the column's tools behind one ⋮ (components/ColumnMenu.tsx), so the cards get the column. */}
        {work && !renaming && (
          <ColumnMenu
            column={c} canLeft={!!left} canRight={!!right} last={last} busy={busy}
            onRename={() => setRenaming(true)}
            onMoveLeft={() => { if (left) void act(() => api.moveColumn(c.id, { before: left.id })); }}
            onMoveRight={() => { if (right) void act(() => api.moveColumn(c.id, { after: right.id })); }}
            onToggleDone={() => void act(() => api.updateColumn(c.id, { done: !c.done }))}
            onDelete={() => void act(() => api.deleteColumn(c.id))}
          />
        )}
      </div>
      {rows.length ? (
        <ol className="col-cards" aria-label={`Cards in ${c.name}`}>{rows}</ol>
      ) : (
        <p className="col-empty muted small">No cards yet.</p>
      )}
      {work && (adding ? (
        <NameForm label="Card title" max={CARD_TITLE_MAX} submit="ADD" busy={busy} onSubmit={addCard} onCancel={() => setAdding(false)} className="card-add" />
      ) : (
        <button type="button" className="btn btn-ghost pix card-add-btn" disabled={busy} onClick={() => setAdding(true)} aria-label={`Add a card to ${c.name}`}>+ CARD</button>
      ))}
    </li>
  );
}

/**
 * TEMPLATES-SPEC T1: + NEW BOARD's form. It keeps the `board-form` class, the name as its first input and CREATE as its
 * submit button (the board e2e checks type into `.board-form input` and press `.board-form button[type=submit]`).
 * "Start from" is a native select of the site templates (packages/shared templates.ts, Blank first), with a preview
 * under it; picking one fills the name by components/new-board-form.ts's rule. Enter creates, Escape cancels.
 */
function NewBoardForm({ busy, onSubmit, onCancel }: {
  busy: boolean; onSubmit: (name: string, template: string) => void | Promise<void>; onCancel: () => void;
}) {
  const templates = pickableTemplates();
  const [state, setState] = useState<NameState>({ name: "" });
  const [key, setKey] = useState(BLANK_TEMPLATE);
  const picked = templates.find((t) => t.key === key) ?? templates[0];
  return (
    <form
      className="board-form board-new" aria-label="New Kanban board"
      onSubmit={(e) => { e.preventDefault(); void onSubmit(state.name, picked.key); }}
      onKeyDown={(e) => { if (e.key === "Escape") onCancel(); }}
    >
      <label className="field">
        <span className="pix">BOARD NAME</span>
        <input value={state.name} maxLength={BOARD_NAME_MAX} autoFocus onChange={(e) => setState(nameAfterTyping(e.target.value))} />
      </label>
      <label className="field">
        <span className="pix">START FROM</span>
        <select
          value={picked.key}
          onChange={(e) => {
            const next = templates.find((t) => t.key === e.target.value);
            if (!next) return;
            setKey(next.key);
            setState((s) => nameAfterPick(s, next));
          }}
        >
          {templates.map((t) => <option key={t.key} value={t.key}>{templateOptionLabel(t)}</option>)}
        </select>
      </label>
      <div className="board-preview muted small" aria-live="polite">
        {templatePreview(picked).map((line) => <p key={line}>{line}</p>)}
      </div>
      <div className="board-form-buttons">
        <button type="submit" className="btn pix" disabled={busy || !state.name.trim()}>CREATE</button>
        <button type="button" className="btn btn-ghost pix" onClick={onCancel}>CANCEL</button>
      </div>
    </form>
  );
}

/** One name field with a submit and a cancel: Enter saves, Escape cancels. */
function NameForm({ label, initial = "", max, submit, busy, onSubmit, onCancel, className }: {
  label: string; initial?: string; max: number; submit: string; busy: boolean;
  onSubmit: (name: string) => void | Promise<void>; onCancel: () => void; className?: string;
}) {
  const [value, setValue] = useState(initial);
  return (
    <form className={className} onSubmit={(e) => { e.preventDefault(); void onSubmit(value); }}>
      <label className="field">
        <span className="pix">{label.toUpperCase()}</span>
        <input
          value={value} maxLength={max} autoFocus onChange={(e) => setValue(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Escape") onCancel(); }}
        />
      </label>
      <div className="board-form-buttons">
        <button type="submit" className="btn pix" disabled={busy || !value.trim()}>{submit}</button>
        <button type="button" className="btn btn-ghost pix" onClick={onCancel}>CANCEL</button>
      </div>
    </form>
  );
}
