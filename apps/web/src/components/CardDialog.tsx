// What: one card, opened by its address /r/:roomId/card/:cardId (PHASE3-SPEC B3b), in the app's one modal
// (AgentModal: a portal, Escape and the scrim close it, focus starts inside and goes back). It shows the card's number,
// title, column, body and who made it, and for anyone who may work: EDIT (title and body, saved with the version that
// was read), ARCHIVE and RESTORE. An edit that meets a newer version is refused by the API with "This card changed,
// reload it"; the dialog shows those words and a RELOAD button that reads the card again into the form.
// Why: a card's address is something people paste into chat; the dialog has to open from it alone, and two people
// editing one card must never overwrite each other silently. The title and body are member text (an agent's too): they
// are rendered as text, never as HTML or Markdown, so nothing typed into a card can run, link or style itself here.
// How it stays right: it reads the card when opened and again whenever a card.updated for it arrives with a higher rev
// while no edit is open; my own write's answer goes to the board (onAnswer) as well as into the dialog.
// B4b (2026-12-03): MOVE TO (components/CardMoveMenu.tsx, always open here) for anyone who may work on a live card: the
// board's other columns, and UP, DOWN, TOP, BOTTOM in its column, with a line saying where the card is now. It needs
// the board behind the dialog (`view`) to know the columns and what is above and below the card.
// How to tell it works: e2e/card-moves.mjs (a move from the dialog), e2e/cards.mjs (the dialog by its address, an edit with a stale version shows the reload
// message, phone width); live/board-state.test.ts (the board's rules for the answers).
// What makes it stale: B5's assignees and B6's comments (they join the dialog), Markdown rendering of the body if ever wanted (a decision, then a sanitiser, not innerHTML).
import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import {
  CARD_BODY_MAX, CARD_TITLE_MAX, type BoardColumn, type BoardView, type CardSummary, type CardView, type MoveCardRequest,
} from "@commons/shared";
import { api } from "../api/client";
import { AgentModal, InlineConfirm } from "./AgentModal";
import { CardMoveMenu } from "./CardMoveMenu";

export interface CardDialogProps {
  roomId: string;
  cardId: string;
  columns: BoardColumn[];
  /** B4b: the board behind the dialog, once read: the MOVE TO menu needs its columns and cards. */
  view?: BoardView;
  /** May I write (not a guest, the board not archived)? */
  work: boolean;
  onClose: () => void;
  /** My own write's answer, for the board behind the dialog. */
  onAnswer: (card: CardSummary) => void;
  /** B4b: my move landed: the board behind reads itself again (a rewrite of a column's keys moves other cards' keys). */
  onMoved?: () => void;
}

const said = (e: unknown) => (e instanceof Error && e.message ? e.message : "That didn't work. Try again.");

export function CardDialog({ roomId, cardId, columns, view, work, onClose, onAnswer, onMoved }: CardDialogProps) {
  const [card, setCard] = useState<CardView>();
  const [missing, setMissing] = useState<string>();
  const [editing, setEditing] = useState(false);
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [version, setVersion] = useState(0);
  const [error, setError] = useState<string>();
  const [stale, setStale] = useState(false);
  const [busy, setBusy] = useState(false);
  // Escape, the scrim and the X close the modal; with typed text unsaved they ask first (review 2026-12-03: a reflex
  // Escape threw away up to 10,000 typed characters). The confirm is an alertdialog, so the modal leaves Escape to it.
  const [discardAsk, setDiscardAsk] = useState(false);

  const load = useCallback(async () => {
    try {
      const c = await api.getCard(cardId);
      setCard((prev) => (prev && prev.id === c.id && prev.rev > c.rev ? prev : c));
      setMissing(undefined);
      return c;
    } catch (e) {
      setMissing(said(e));
      return undefined;
    }
  }, [cardId]);

  useEffect(() => { setCard(undefined); setEditing(false); void load(); }, [load]);

  // Another person's change while I only look: read it again (events carry no body). While I edit, my save meets the
  // version check instead.
  const shown = useRef<CardView>();
  shown.current = card;
  useEffect(() => api.subscribe([roomId], (ev) => {
    if (ev.event !== "card.updated" || editing) return;
    const c = ev.data as CardSummary;
    if (c.id === cardId && shown.current && c.rev > shown.current.rev) void load();
  }), [roomId, cardId, editing, load]);

  function startEdit() {
    if (!card) return;
    setTitle(card.title);
    setBody(card.body);
    setVersion(card.version);
    setError(undefined);
    setStale(false);
    setDiscardAsk(false);
    setEditing(true);
  }

  async function write(fn: () => Promise<CardView>): Promise<CardView | undefined> {
    setBusy(true);
    setError(undefined);
    try {
      const out = await fn();
      setCard(out);
      onAnswer(out);
      return out;
    } catch (e) {
      setError(said(e));
      return undefined;
    } finally {
      setBusy(false);
    }
  }

  /** B4b: the menu's intent to the API. The answer goes into the dialog and onto the board; a refusal shows above. */
  async function move(req: MoveCardRequest): Promise<boolean> {
    const out = await write(() => api.moveCard(cardId, req));
    if (out) onMoved?.();
    return !!out;
  }

  async function save(e: FormEvent) {
    e.preventDefault();
    setStale(false);
    setBusy(true);
    setError(undefined);
    try {
      const out = await api.updateCard(cardId, { version, title, body });
      setCard(out);
      onAnswer(out);
      setEditing(false);
    } catch (err) {
      setError(said(err));
      // B3b: someone saved first. Say so in the API's words and offer to read the card again.
      if ((err as { status?: number }).status === 409 && card && !card.archived) setStale(true);
    } finally {
      setBusy(false);
    }
  }

  async function reload() {
    const c = await load();
    if (!c) return;
    setTitle(c.title);
    setBody(c.body);
    setVersion(c.version);
    setStale(false);
    setError(undefined);
  }

  const column = card && columns.find((c) => c.id === card.columnId);
  const dirty = editing && !!card && (title !== card.title || body !== card.body);
  const close = () => { if (dirty) setDiscardAsk(true); else onClose(); };
  const heading = card ? `CARD #${card.number}` : "CARD";

  return (
    <AgentModal title={heading} onClose={close} label={card ? `Card ${card.number}: ${card.title}` : "Card"}>
      {missing && !card ? (
        <p className="card-missing" role="alert">{missing}</p>
      ) : !card ? (
        <p className="pix muted">LOADING…</p>
      ) : editing ? (
        <form className="card-edit" onSubmit={(e) => void save(e)}>
          <label className="field">
            <span className="pix">TITLE</span>
            <input value={title} maxLength={CARD_TITLE_MAX} onChange={(e) => setTitle(e.target.value)} autoFocus />
          </label>
          <label className="field">
            <span className="pix">TEXT</span>
            <textarea value={body} maxLength={CARD_BODY_MAX} rows={8} onChange={(e) => setBody(e.target.value)} />
          </label>
          {error && <p className="board-error" role="alert">{error}</p>}
          {discardAsk && (
            <InlineConfirm ask="Close without saving? What you typed here will be lost." go="DISCARD" onGo={onClose} onCancel={() => setDiscardAsk(false)} />
          )}
          <div className="board-form-buttons">
            {stale ? (
              <button type="button" className="btn pix" disabled={busy} onClick={() => void reload()}>RELOAD</button>
            ) : (
              <button type="submit" className="btn pix" disabled={busy || !title.trim()}>SAVE</button>
            )}
            <button type="button" className="btn btn-ghost pix" onClick={() => { setEditing(false); setError(undefined); setStale(false); setDiscardAsk(false); }}>CANCEL</button>
          </div>
        </form>
      ) : (
        <div className="card-show">
          <h3 className="cardview-title">{card.title}</h3>
          <p className="card-meta muted small">
            {card.archived ? "Archived" : column ? `In ${column.name}` : "On this board"} · made by {card.createdBy.name}
            {card.createdBy.isAgent ? " (agent)" : ""}
          </p>
          {card.body ? <p className="card-body">{card.body}</p> : <p className="card-body muted">No text yet.</p>}
          {error && <p className="board-error" role="alert">{error}</p>}
          {work && !card.archived && view && view.board.id === card.boardId && (
            <CardMoveMenu card={card} view={view} busy={busy} onMove={move} inline />
          )}
          {work && (
            <div className="board-form-buttons">
              {!card.archived && <button type="button" className="btn pix" disabled={busy} onClick={startEdit}>EDIT</button>}
              {card.archived ? (
                <button type="button" className="btn pix" disabled={busy} onClick={() => void write(() => api.restoreCard(cardId))}>RESTORE</button>
              ) : (
                <button type="button" className="btn btn-ghost pix" disabled={busy} onClick={() => void write(() => api.archiveCard(cardId))}>ARCHIVE</button>
              )}
            </div>
          )}
        </div>
      )}
    </AgentModal>
  );
}
