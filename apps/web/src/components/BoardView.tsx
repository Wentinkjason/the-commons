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
// How to tell it works: live/board-state.test.ts (the rules), e2e/boards.mjs (two people in one room: one makes a board
// and adds and renames a column, the other sees both without a reload; phone width; nothing scrolls sideways).
// What makes it stale: cards (B3b draws them in the columns and takes card.* events), the description's agent rule
// changing, DOCS joining the switch.
import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { useNavigate } from "react-router-dom";
import { BOARD_DESCRIPTION_MAX, BOARD_NAME_MAX, COLUMN_NAME_MAX, type BoardColumn, type BoardSummary, type BoardView as Board, type Room, type RoomMember } from "@commons/shared";
import { api } from "../api/client";
import { applyBoardEvent, applyBoardList, applyBoardRead, applyBoardSummary, canChangeBoard, canWork, pickBoard } from "../live/board-state";
import { NotificationBell } from "./NotificationBell";
import { RoomTabs } from "./RoomTabs";
import "./Board.css";

export interface BoardViewProps {
  room: Room;
  /** The board in the address; absent on /r/:roomId/board. */
  boardId?: string;
  members: RoomMember[];
  meId: string;
  onOpenRooms: () => void;
  onOpenMembers: () => void;
}

/** The API's sentence (both implementations put it in the error's message), or a plain fallback. */
const said = (e: unknown) => (e instanceof Error && e.message ? e.message : "That didn't work. Try again.");

export function BoardView({ room, boardId, members, meId, onOpenRooms, onOpenMembers }: BoardViewProps) {
  const nav = useNavigate();
  const [boards, setBoards] = useState<BoardSummary[]>();
  const [board, setBoard] = useState<Board>();
  const [loadError, setLoadError] = useState<string>();
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [creating, setCreating] = useState(false);
  const work = canWork(room);
  const shownId = pickBoard(boards, boardId);

  // The board shown, also in a ref: events, reads and write answers each decide against the newest one (board-state).
  const boardRef = useRef<Board>();
  const shownRef = useRef<string>();
  shownRef.current = shownId;
  const put = useCallback((v: Board | undefined) => { boardRef.current = v; setBoard(v); }, []);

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
    if (!boardId && boards?.length) nav(`/r/${room.id}/board/${boards[0].id}`, { replace: true });
  }, [boardId, boards, room.id, nav]);

  // The room's board events (they come with the room's subscription, like its messages).
  useEffect(() => api.subscribe([room.id], (ev) => {
    if (ev.roomId !== room.id || !ev.event.startsWith("board.")) return;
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
      setError(said(e));
      return false;
    } finally {
      setBusy(false);
      void reread();
    }
  }

  async function createBoard(name: string) {
    let made: Board | undefined;
    const ok = await act(async () => { made = await api.createBoard(room.id, { name }); });
    if (ok && made) {
      const b = made;
      setCreating(false);
      setBoards((prev) => (prev && !prev.some((x) => x.id === b.board.id) ? [...prev, b.board] : prev));
      put(b);
      nav(`/r/${room.id}/board/${b.board.id}`);
    }
  }

  const memberCount = members.length;
  const view = board && board.board.id === shownId ? board : undefined;
  const archivedShown = view?.board.archived === true;
  const mayChange = !!view && work && canChangeBoard(room.myRole, meId, view.board);

  return (
    <section className="roomview boardview" aria-label={`#${room.name} board`}>
      <header className="roomhead with-tabs">
        <button type="button" className="iconbtn only-phone" onClick={onOpenRooms} aria-label="Open rooms">☰</button>
        <span className="head-title">
          <span className="name pix" title={`#${room.name}`}>#{room.name.toUpperCase()}</span>
        </span>
        <RoomTabs room={room} current="board" />
        <span className="head-spacer" />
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
            <button type="button" className="btn pix" onClick={() => { setCreating(true); setError(undefined); }}>+ NEW BOARD</button>
          )}
        </div>
        {creating && (
          <NameForm
            label="New board name" max={BOARD_NAME_MAX} submit="CREATE" busy={busy}
            onSubmit={createBoard} onCancel={() => setCreating(false)} className="board-form"
          />
        )}
        {error && <p className="board-error" role="alert">{error}</p>}

        {loadError && !view ? (
          <p className="board-empty muted">{loadError}</p>
        ) : !boards ? (
          <p className="board-empty pix muted">LOADING…</p>
        ) : !shownId ? (
          <div className="board-empty">
            <p className="pix">NO BOARDS IN #{room.name.toUpperCase()} YET.</p>
            <p className="muted">
              {work ? "Make one with + NEW BOARD: it starts with To do, Doing and Done." : room.dm ? "A direct message has no boards." : "Guests can look at boards but can't make one."}
            </p>
          </div>
        ) : !view ? (
          <p className="board-empty pix muted">LOADING…</p>
        ) : (
          <BoardBody
            key={view.board.id} view={view} work={work && !archivedShown} mayChange={mayChange} busy={busy} act={act}
            onSummary={(b) => { put(applyBoardSummary(boardRef.current, b)); setBoards((prev) => applyBoardList(prev, { event: "board.updated", roomId: room.id, data: { board: b, columns: view.columns }, at: "" })); }}
            onArchived={() => nav(`/r/${room.id}/board`)}
          />
        )}
      </div>
    </section>
  );
}

interface BodyProps {
  view: Board;
  work: boolean;
  mayChange: boolean;
  busy: boolean;
  act: (fn: () => Promise<unknown>) => Promise<boolean>;
  onSummary: (b: BoardSummary) => void;
  onArchived: () => void;
}

function BoardBody({ view, work, mayChange, busy, act, onSummary, onArchived }: BodyProps) {
  const { board, columns } = view;
  const [editing, setEditing] = useState(false);
  const [archiveAsk, setArchiveAsk] = useState(false);
  const [name, setName] = useState(board.name);
  const [description, setDescription] = useState(board.description ?? "");
  const [newColumn, setNewColumn] = useState("");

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
    <section className="board" aria-label={`Board ${board.name}`}>
      <div className="board-title">
        <h2 className="board-name">{board.name}</h2>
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

      <ol className="board-cols" aria-label="Columns">
        {columns.map((c, i) => (
          <ColumnBox key={c.id} column={c} left={columns[i - 1]} right={columns[i + 1]} last={columns.length === 1} work={work} busy={busy} act={act} />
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
  column: BoardColumn;
  left?: BoardColumn;
  right?: BoardColumn;
  last: boolean;
  work: boolean;
  busy: boolean;
  act: (fn: () => Promise<unknown>) => Promise<boolean>;
}

function ColumnBox({ column: c, left, right, last, work, busy, act }: ColumnProps) {
  const [renaming, setRenaming] = useState(false);
  const [deleteAsk, setDeleteAsk] = useState(false);

  async function rename(name: string) {
    if (await act(() => api.updateColumn(c.id, { name }))) setRenaming(false);
  }

  return (
    <li className={`board-col${c.done ? " done" : ""}`} aria-label={`Column ${c.name}`}>
      <div className="col-head">
        {renaming ? (
          <NameForm label="Name" initial={c.name} max={COLUMN_NAME_MAX} submit="SAVE" busy={busy} onSubmit={rename} onCancel={() => setRenaming(false)} className="col-rename" />
        ) : (
          <h3 className="col-name">{c.name}</h3>
        )}
        {c.done && !renaming && <span className="board-tag pix" title="Cards here count as done">DONE</span>}
      </div>
      {work && !renaming && (
        <div className="col-actions">
          <button type="button" className="iconbtn" disabled={busy} onClick={() => setRenaming(true)} aria-label={`Rename column ${c.name}`} title="Rename">✎</button>
          <button type="button" className="iconbtn" disabled={busy || !left} onClick={() => void act(() => api.moveColumn(c.id, { before: left!.id }))} aria-label={`Move column ${c.name} left`} title="Move left">◀</button>
          <button type="button" className="iconbtn" disabled={busy || !right} onClick={() => void act(() => api.moveColumn(c.id, { after: right!.id }))} aria-label={`Move column ${c.name} right`} title="Move right">▶</button>
          <button type="button" className="iconbtn" disabled={busy} aria-pressed={c.done} onClick={() => void act(() => api.updateColumn(c.id, { done: !c.done }))} aria-label={`Column ${c.name} counts as done`} title="Done column">✓</button>
          {deleteAsk ? (
            <>
              <button type="button" className="btn pix col-confirm" disabled={busy} onClick={() => void act(() => api.deleteColumn(c.id)).then(() => setDeleteAsk(false))}>DELETE</button>
              <button type="button" className="btn btn-ghost pix col-confirm" onClick={() => setDeleteAsk(false)}>KEEP</button>
            </>
          ) : (
            <button type="button" className="iconbtn" disabled={busy || last} onClick={() => setDeleteAsk(true)} aria-label={`Delete column ${c.name}`} title={last ? "A board keeps at least one column" : "Delete"}>✕</button>
          )}
        </div>
      )}
      <p className="col-empty muted small">No cards yet.</p>
    </li>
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
