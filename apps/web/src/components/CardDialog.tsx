// What: one card, opened by its address /r/:roomId/card/:cardId (PHASE3-SPEC B3b), in the app's one modal
// (AgentModal: a portal, Escape and the scrim close it, focus starts inside and goes back). It shows the card's number,
// title, column, body and who made it, and for anyone who may work: EDIT (title and body, saved with the version that
// was read), ARCHIVE and RESTORE. An edit that meets a newer version is refused by the API with "This card changed,
// reload it"; the dialog shows those words and a RELOAD button that reads the card again into the form.
// Why: a card's address is something people paste into chat; the dialog has to open from it alone, and two people
// editing one card must never overwrite each other silently. The title and body are member text (an agent's too): they
// are rendered as text, never as HTML or Markdown, so nothing typed into a card can run, link or style itself here.
// How it stays right: it reads the card when opened and again whenever a card.updated for it arrives with a higher rev
// while no edit is open, and once more when an edit is cancelled; my own write's answer goes to the board (onAnswer) as
// well as into the dialog.
// B4b (2026-12-03): MOVE TO (components/CardMoveMenu.tsx, always open here) for anyone who may work on a live card: the
// board's other columns, and UP, DOWN, TOP, BOTTOM in its column, with a line saying where the card is now. It needs
// the board behind the dialog (`view`) to know the columns and what is above and below the card.
// Reactions (2026-12-03): my own MOVE TO into a done column plays the thumbs-up robot once (art/reaction-rules.ts),
// with no words of its own, since the menu's line already says where the card is.
// Review fix (2026-12-03): live news is skipped while an edit is open, so CANCEL reads the card again (else the dialog
// went on saying "In Doing" for a card someone else had moved to Done, and offered Done); and the reaction's starting
// column comes from the board's record when it has the card (art/reaction-rules.ts columnBefore), so another person's
// move into Done is never celebrated as mine (e2e/art.mjs).
// B5 (2026-12-03): ASSIGNED TO (components/CardAssignees.tsx): who the card is assigned to, REMOVE beside each, and the
// ASSIGN control with the room's current members to pick from; an assignment's answer goes into the dialog and onto the
// board like any other write of mine, and another person's arrives as card.updated (the dialog reads the card again).
// How to tell it works: e2e/card-moves.mjs (a move from the dialog), e2e/cards.mjs (the dialog by its address, an edit with a stale version shows the reload
// message, phone width), e2e/assignees.mjs (assigning and removing from the dialog); live/board-state.test.ts (the board's rules for the answers).
// B6 (2026-12-03): COMMENTS (components/CardComments.tsx) under the assignees: the thread, the composer with its
// MENTION list, EDIT and DELETE. Everyone in the room may comment, a guest too, so it shows whoever may open the card;
// on an archived card or board comments can only be removed. Text typed there and not sent counts as unsaved: closing
// the dialog asks first, as it does for an unsaved edit (e2e/card-comments.mjs).
// Review fixes (2026-12-03): every copy of the card that lands here (a read, my write's answer) goes through newerCard
// (live/board-state.ts), so a late answer can't put an older assignee list back; with anything typed and not saved, a
// reload or closing the tab asks first (beforeunload); DISCARD also forgets the comment kept for this card.
// What makes it stale: Markdown rendering of the body if ever wanted (a decision, then a sanitiser, not innerHTML).
import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import {
  CARD_BODY_MAX, CARD_TITLE_MAX, type BoardColumn, type BoardView, type CardSummary, type CardView, type MemberType, type MoveCardRequest,
  type RoomMember,
} from "@commons/shared";
import { api } from "../api/client";
import { commentDraftKey } from "../live/comments";
import { newerCard } from "../live/board-state";
import { columnBefore, reactionForCardChange } from "../art/reaction-rules";
import { playReaction } from "../art/reactions";
import { AgentModal, InlineConfirm } from "./AgentModal";
import { saveDraft } from "./composer-draft";
import { CardAssignees } from "./CardAssignees";
import { CardComments } from "./CardComments";
import { CardMoveMenu } from "./CardMoveMenu";

export interface CardDialogProps {
  roomId: string;
  cardId: string;
  columns: BoardColumn[];
  /** B4b: the board behind the dialog, once read: the MOVE TO menu needs its columns and cards. */
  view?: BoardView;
  /** B5: the room's current members, for the ASSIGN control. */
  members: readonly RoomMember[];
  /** May I write (not a guest, the board not archived)? */
  work: boolean;
  /** B6: who I am and my role in the room (a guest comments too), and whether the board behind is archived. */
  meId: string;
  role?: string;
  boardArchived?: boolean;
  onClose: () => void;
  /** My own write's answer, for the board behind the dialog. */
  onAnswer: (card: CardSummary) => void;
  /** B4b: my move landed: the board behind reads itself again (a rewrite of a column's keys moves other cards' keys). */
  onMoved?: () => void;
}

const said = (e: unknown) => (e instanceof Error && e.message ? e.message : "That didn't work. Try again.");

export function CardDialog({ roomId, cardId, columns, view, members, work, meId, role, boardArchived, onClose, onAnswer, onMoved }: CardDialogProps) {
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
  // B6: a comment typed and not sent (CardComments tells us), which closing would lose too.
  const [commentTyped, setCommentTyped] = useState(false);

  const load = useCallback(async () => {
    try {
      const c = await api.getCard(cardId);
      setCard((prev) => newerCard(prev, c));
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
      // An answer can land after a newer read of the card (an assign's answer waits on its notification and room
      // line while card.updated for someone else's later change arrives): keep the higher rev, as load() does.
      setCard((prev) => newerCard(prev, out));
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
    // Where it was before: the board's record first, which takes every live change even while an edit was open here.
    const from = columnBefore(cardId, view?.cards, card?.columnId);
    const out = await write(() => api.moveCard(cardId, req));
    if (out) {
      // Reactions (2026-12-03): my own move into a done column plays the thumbs-up, quietly: the menu's status line
      // here already says "In Done", so the layer adds no words of its own.
      const name = reactionForCardChange({ kind: "move", via: "my-answer", actorId: meId, meId, fromColumnId: from, toColumnId: out.columnId, columns });
      if (name) playReaction(name, { userId: meId, announce: false });
      onMoved?.();
    }
    return !!out;
  }

  /** B5: assign and unassign; the answer goes into the dialog and onto the board; a refusal shows the API's sentence. */
  const assign = async (type: MemberType, id: string) => !!(await write(() => api.assignCard(cardId, type, id)));
  const unassign = async (type: MemberType, id: string) => !!(await write(() => api.unassignCard(cardId, type, id)));

  async function save(e: FormEvent) {
    e.preventDefault();
    setStale(false);
    setBusy(true);
    setError(undefined);
    try {
      const out = await api.updateCard(cardId, { version, title, body });
      setCard((prev) => newerCard(prev, out));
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

  /** CANCEL: close the form and read the card again, since live news was skipped while the edit was open. */
  function cancelEdit() {
    setEditing(false);
    setError(undefined);
    setStale(false);
    setDiscardAsk(false);
    void load();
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
  const dirty = (editing && !!card && (title !== card.title || body !== card.body)) || commentTyped;
  const close = () => { if (dirty) setDiscardAsk(true); else onClose(); };
  // DISCARD means what it says: the comment kept in this tab for this card goes too.
  const discard = () => { saveDraft(commentDraftKey(meId, cardId), { text: "", picked: [] }); onClose(); };

  // A reload or closing the tab with something typed and not saved asks first, in the browser's own words. (Back is a
  // route change, which this BrowserRouter can't stop; the comment's text is kept per card in this tab and comes back
  // when the card is opened again.)
  useEffect(() => {
    if (!dirty) return;
    const ask = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = ""; };
    window.addEventListener("beforeunload", ask);
    return () => window.removeEventListener("beforeunload", ask);
  }, [dirty]);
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
            <InlineConfirm ask="Close without saving? What you typed here will be lost." go="DISCARD" onGo={discard} onCancel={() => setDiscardAsk(false)} />
          )}
          <div className="board-form-buttons">
            {stale ? (
              <button type="button" className="btn pix" disabled={busy} onClick={() => void reload()}>RELOAD</button>
            ) : (
              <button type="submit" className="btn pix" disabled={busy || !title.trim()}>SAVE</button>
            )}
            <button type="button" className="btn btn-ghost pix" onClick={cancelEdit}>CANCEL</button>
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
          <CardAssignees card={card} members={members} work={work} busy={busy} onAssign={assign} onUnassign={unassign} />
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
      {/* B6: the thread last, under the card's own controls (it is the part that grows). It stays mounted while the
          card is being edited, so a comment typed and not sent is not lost by pressing EDIT. */}
      {card && (
        <CardComments
          roomId={roomId} card={card} members={members} meId={meId} role={role}
          open={!card.archived && !boardArchived} onDraft={setCommentTyped}
        />
      )}
      {card && !editing && discardAsk && (
        <InlineConfirm ask="Close without sending? What you typed here will be lost." go="DISCARD" onGo={discard} onCancel={() => setDiscardAsk(false)} />
      )}
    </AgentModal>
  );
}
