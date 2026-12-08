// What: the one modal A7b's views open in (room agent settings, AGENT ACTIVITY, a message's history): rendered into
// document.body through a portal, Escape and a click on the scrim close it, focus starts inside and returns where it was.
// Why: the member panel is a transformed drawer below 1100 px, and a fixed box inside a transformed parent is placed
// against the parent, not the screen; a portal keeps every modal on the screen at 344-1440 px.
// How to tell it works: e2e/agents-in-rooms.mjs opens all three at five widths and checks nothing scrolls sideways.
// SPACES-SPEC L1b (2026-12-04): an optional className (the Library's CITE sheet sits at the foot of a phone's screen).
// What makes it stale: the app gaining a shared dialog component (use it), or RoomDelete.css renaming .modal.
import { useEffect, useId, useRef, type ReactNode } from "react";
import { createPortal } from "react-dom";
import "./RoomDelete.css";
import "./RoomAgents.css";

export function AgentModal({ title, onClose, children, label, className }: { title: string; onClose: () => void; children: ReactNode; label?: string; className?: string }) {
  const box = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const close = useRef(onClose);
  close.current = onClose;
  // Once, on open: focus inside (the box itself, so a screen reader starts at the title), Escape closes, focus goes back.
  useEffect(() => {
    const back = document.activeElement as HTMLElement | null;
    box.current?.focus();
    const esc = (e: KeyboardEvent) => {
      // A native NameCard can open above this modal. Escape belongs to the top dialog.
      if (e.target instanceof Element && e.target.closest("dialog[open]")) return;
      if (e.key === "Escape" && !box.current?.querySelector("[role='alertdialog']")) close.current();
    };
    document.addEventListener("keydown", esc);
    return () => { document.removeEventListener("keydown", esc); back?.focus?.(); };
  }, []);
  return createPortal(
    <div className="modal-scrim" onMouseDown={(e) => { if (e.target === e.currentTarget) close.current(); }}>
      <div className={`modal ra-modal${className ? ` ${className}` : ""}`} role="dialog" aria-modal="true" aria-labelledby={titleId} aria-label={label} ref={box} tabIndex={-1}>
        <div className="ra-modal-head">
          <h2 className="pix modal-title ra-modal-title" id={titleId}>{title}</h2>
          <button type="button" className="iconbtn" onClick={() => close.current()} aria-label="Close">✕</button>
        </div>
        {children}
      </div>
    </div>,
    document.body,
  );
}

/**
 * An inline "are you sure" for a destructive action, the way AgentsPage asks: role="alertdialog", focus on CANCEL,
 * Escape cancels (and doesn't close the modal around it).
 */
export function InlineConfirm({ ask, go, busy, onGo, onCancel }: { ask: string; go: string; busy?: boolean; onGo: () => void; onCancel: () => void }) {
  const cancel = useRef<HTMLButtonElement>(null);
  useEffect(() => { cancel.current?.focus(); }, []);
  return (
    <div className="ra-confirm" role="alertdialog" aria-label={go}
      onKeyDown={(e) => { if (e.key === "Escape") { e.stopPropagation(); onCancel(); } }}>
      <p>{ask}</p>
      <div className="ra-row">
        <button type="button" className="ra-btn ra-danger pix" onClick={onGo} disabled={busy}>{busy ? "…" : go}</button>
        <button type="button" className="ra-btn pix" ref={cancel} onClick={onCancel} disabled={busy}>CANCEL</button>
      </div>
    </div>
  );
}
