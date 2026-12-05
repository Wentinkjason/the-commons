// What: a message's action bar (Reply, React, and for the people the API allows, Edit and Delete), the inline edit
// box and the delete confirm (test crew run 3, 2026-12-02: UX 1, bugs 2 and 10 of the touch report).
// Edit: Enter saves (Shift+Enter a new line; on a touch screen the return key makes a new line and SAVE saves), Escape
// cancels, the same text closes with no request; the box says that an edit changes no mention. Delete asks first
// and says what everyone will see. Rules: message-actions.ts (the API's own).
// The reaction picker opens on top of the next message on a touch screen (the bar is no longer its own layer) and
// scrolls itself into view when it opens under the feed's bottom edge.
// How to tell it works: e2e/room-page.mjs steps 2 and 3; message-actions.test.ts.
// What makes it stale: the API's edit/delete rule changing, or the feed's markup (.msg / .msg-actions) moving.
// UPLOADS-SPEC F1g (2026-12-03): the delete confirm adds "...and its 3 pictures." when the message carries live pictures.
import type { MessageView } from "@commons/shared";
import { useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import { EDIT_MENTION_RULE, deleteQuestion, editOutcome } from "./message-actions";
import "./RoomDelete.css";
import { deletePicturesLine } from "../attach/feed-rules"; // UPLOADS-SPEC F1g
import { slowDownOr } from "./block-words"; // refusals ticket (2026-12-05)

export const QUICK_REACTIONS = ["👍", "❤️", "😂", "🎉", "🔧", "👀"];

const touchOnly = () => typeof matchMedia === "function" && matchMedia("(hover: none) and (pointer: coarse)").matches;

export function MessageActionBar({ m, picking, onReply, onPick, onReact, onEdit, onDelete }: {
  m: MessageView;
  picking: boolean;
  onReply: () => void;
  onPick: (open: boolean) => void;
  onReact: (emoji: string) => void;
  /** Present when I may edit this message. */
  onEdit?: () => void;
  /** Present when I may delete it. */
  onDelete?: () => void;
}) {
  const picker = useRef<HTMLDivElement>(null);
  // Bug 10 (run 3): the newest message's picker hung below the feed's bottom edge on a phone; bring it into view.
  useEffect(() => {
    if (picking) picker.current?.scrollIntoView({ block: "nearest" });
  }, [picking]);
  const pickRef = useRef(onPick);
  pickRef.current = onPick;
  useEffect(() => {
    if (!picking) return;
    const esc = (e: globalThis.KeyboardEvent) => { if (e.key === "Escape") pickRef.current(false); };
    document.addEventListener("keydown", esc);
    return () => document.removeEventListener("keydown", esc);
  }, [picking]);
  return (
    <div className={`msg-actions${picking ? " is-picking" : ""}`}>
      <button type="button" className="iconbtn" title="Reply" aria-label="Reply" onClick={onReply}>↩</button>
      <button type="button" className="iconbtn" title="React" aria-label="React" aria-expanded={picking} onClick={() => onPick(!picking)}>☺</button>
      {onEdit && <button type="button" className="iconbtn" title="Edit" aria-label="Edit message" onClick={onEdit}>✎</button>}
      {onDelete && <button type="button" className="iconbtn msg-delete-btn" title="Delete" aria-label="Delete message" onClick={onDelete}>🗑</button>}
      {picking && (
        <div className="picker" role="menu" ref={picker} aria-label={`React to ${m.author.name}'s message`}>
          {QUICK_REACTIONS.map((e) => (
            <button type="button" role="menuitem" key={e} onClick={() => onReact(e)}>{e}</button>
          ))}
        </div>
      )}
    </div>
  );
}

/** The inline edit box in place of a message's body. `onSave` rejects with the API's sentence (shown here). */
export function MessageEditBox({ m, onSave, onClose }: { m: MessageView; onSave: (body: string) => Promise<void>; onClose: () => void }) {
  const [text, setText] = useState(m.body);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const ref = useRef<HTMLTextAreaElement>(null);
  const noteId = useId();
  const touch = useRef(touchOnly()).current;

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.focus();
    el.setSelectionRange(el.value.length, el.value.length);
  }, []);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${el.scrollHeight}px`;
  }, [text]);

  async function save() {
    if (busy) return;
    const out = editOutcome(text, m.body);
    if (out.kind === "same") { onClose(); return; }
    if (out.kind === "refuse") { setError(out.why); return; }
    setBusy(true);
    setError(undefined);
    try {
      await onSave(out.body);
      onClose();
    } catch (e) {
      setError(slowDownOr(e, "Couldn't save the edit.")); // refusals ticket (2026-12-05): a bare "Slow down" says how long
      setBusy(false);
    }
  }

  function onKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); if (!busy) onClose(); return; }
    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing && !touch) { e.preventDefault(); void save(); }
  }

  return (
    <div className="msg-edit">
      <textarea ref={ref} value={text} rows={1} aria-label="Edit your message" aria-describedby={noteId} maxLength={4200}
        enterKeyHint={touch ? "enter" : "done"} onChange={(e) => { setText(e.target.value); setError(undefined); }} onKeyDown={onKeyDown} />
      <p className="msg-edit-note muted" id={noteId}>{EDIT_MENTION_RULE} {touch ? "" : "Enter saves, Escape cancels."}</p>
      {error && <p className="compose-error" role="alert">{error}</p>}
      <div className="row msg-edit-actions">
        <button type="button" className="btn btn-ghost pix" onClick={onClose} disabled={busy}>CANCEL</button>
        <button type="button" className="btn pix" onClick={() => void save()} disabled={busy}>{busy ? "SAVING…" : "SAVE"}</button>
      </div>
    </div>
  );
}

/** Delete asks first: whose message, what everyone sees after, who can still read it. */
export function DeleteMessageDialog({ m, mine, dm, onDelete, onClose }: {
  m: MessageView; mine: boolean; dm?: boolean; onDelete: () => Promise<void>; onClose: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const cancel = useRef<HTMLButtonElement>(null);
  const titleId = useId();
  const textId = useId();
  useEffect(() => { cancel.current?.focus(); }, []);
  useEffect(() => {
    const esc = (e: globalThis.KeyboardEvent) => { if (e.key === "Escape" && !busy) onClose(); };
    document.addEventListener("keydown", esc);
    return () => document.removeEventListener("keydown", esc);
  }, [busy, onClose]);

  async function go() {
    setBusy(true);
    setError(undefined);
    try {
      await onDelete();
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't delete the message.");
      setBusy(false);
    }
  }

  const excerpt = m.body.length > 140 ? `${m.body.slice(0, 140)}…` : m.body;
  return (
    <div className="modal-scrim" onMouseDown={(e) => { if (e.target === e.currentTarget && !busy) onClose(); }}>
      <div className="modal delete-message" role="alertdialog" aria-modal="true" aria-labelledby={titleId} aria-describedby={textId}>
        <h2 className="pix modal-title" id={titleId}>▶ DELETE {mine ? "YOUR" : "THIS"} MESSAGE?</h2>
        <blockquote className="delete-message-quote">{excerpt}</blockquote>
        <p id={textId}>{deleteQuestion(m.author.name, mine, dm)}</p>
        {/* UPLOADS-SPEC F1g: its pictures go with it (no undo). */}
        {deletePicturesLine(m.attachments) && <p className="delete-message-pictures">{deletePicturesLine(m.attachments)}</p>}
        {error && <p className="form-error" role="alert">{error}</p>}
        <div className="row modal-actions">
          <button type="button" ref={cancel} className="btn btn-ghost pix" onClick={onClose} disabled={busy}>CANCEL</button>
          <button type="button" className="btn delete-room-go pix" onClick={() => void go()} disabled={busy}>{busy ? "DELETING…" : "DELETE"}</button>
        </div>
      </div>
    </div>
  );
}
