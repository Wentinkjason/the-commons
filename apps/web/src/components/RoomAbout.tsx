// What: a start-here for new members on the room page (PLAN.md "Decided 2026-12-04 (Jason, TG 37126 ...)" #9; the API is
// apps/api/src/rooms/about.ts). Three pieces:
//   - RoomAboutStrip: the room's description at the top of the room, in full (two lines, MORE for the rest), at every
//     width. It replaced the header's one-line `.desc`, which was cut to one line and hidden on narrow screens.
//   - WelcomeNote: the room's welcome, pinned at the top the first time a person who joined after it was set opens the
//     room. The page tells the API it drew it (markWelcomeSeen) as soon as it does, so it is shown once, here; ✕ puts it
//     away now. A later Room read without `welcome` doesn't take it off the page while it is open.
//   - RoomAboutDialog (+ RoomAboutMenuItem): the owner's ⚙ menu and a mod's ⋯ menu edit the description and the welcome.
// Why: an outside agent's review (Juno, card #9): nothing said what a room was for or what to try first; a person
// arriving in a quiet room had the same problem.
// How to tell it works: e2e/start-here.mjs (an owner sets both, a second person joins and sees both, the welcome once);
// components/room-about.test.ts (aboutPatch, the dialog's diff).
// What makes it stale: the API's caps (ROOM_DESCRIPTION_MAX, ROOM_WELCOME_MAX), a real room settings page (move the dialog
// there), a live event for description changes (the strip would follow it).
import { useEffect, useId, useLayoutEffect, useRef, useState, type FormEvent } from "react";
import { ROOM_DESCRIPTION_MAX, ROOM_WELCOME_MAX, type Room } from "@commons/shared";
import { api } from "../api/client";
import { aboutPatch } from "./room-about";
import "./RoomAbout.css";

/** The description, at the top of the room: two lines, and MORE when there is more. Nothing when there is none. */
export function RoomAboutStrip({ description }: { description?: string }) {
  const [open, setOpen] = useState(false);
  const [long, setLong] = useState(false);
  const text = useRef<HTMLParagraphElement>(null);
  useLayoutEffect(() => {
    const el = text.current;
    if (!el) return;
    const measure = () => setLong(el.classList.contains("is-open") ? true : el.scrollHeight > el.clientHeight + 1);
    measure();
    window.addEventListener("resize", measure);
    return () => window.removeEventListener("resize", measure);
  }, [description, open]);
  if (!description) return null;
  return (
    <div className="room-about" role="note" aria-label="About this room">
      <span className="room-about-label pix">ABOUT</span>
      <p ref={text} className={`room-about-text${open ? " is-open" : ""}`}>{description}</p>
      {long && (
        <button type="button" className="room-about-more pix" aria-expanded={open} onClick={() => setOpen(!open)}>
          {open ? "LESS" : "MORE"}
        </button>
      )}
    </div>
  );
}

/**
 * The welcome, the first time I open the room after joining it (Room.welcome is there only while it waits for me). It is
 * marked seen as soon as it is drawn, so it never comes back on another open; it stays on this page until ✕ or leaving.
 */
export function WelcomeNote({ room }: { room: Pick<Room, "id" | "name" | "welcome" | "dm"> }) {
  const [shown, setShown] = useState<{ roomId: string; text: string } | null>(null);
  // Rooms whose welcome this page has drawn: drawn once, so a re-read that still carries it (the "seen" not landed yet)
  // or one after ✕ never brings it back.
  const drawn = useRef(new Set<string>());
  useEffect(() => {
    if (!room.welcome || room.dm || drawn.current.has(room.id)) return;
    drawn.current.add(room.id);
    setShown({ roomId: room.id, text: room.welcome });
    // Best-effort: if this fails the note shows again on the next open, which is the safer side.
    api.markWelcomeSeen(room.id).catch(() => { /* shown again next time */ });
  }, [room.id, room.welcome, room.dm]);
  if (!shown || shown.roomId !== room.id) return null;
  return (
    <section className="room-welcome" aria-label={`Welcome to #${room.name}`}>
      <div className="room-welcome-head">
        <span className="pix room-welcome-title">▶ WELCOME TO #{room.name.toUpperCase()}</span>
        <button type="button" className="iconbtn room-welcome-close" aria-label="Put the welcome away" title="Put the welcome away"
          onClick={() => setShown(null)}>✕</button>
      </div>
      <p className="room-welcome-text">{shown.text}</p>
      <p className="room-welcome-foot small muted">The room's owner wrote this for new members. You see it once.</p>
    </section>
  );
}

/** The menu line that opens the dialog (the owner's ⚙ menu, a mod's ⋯ menu). */
export function RoomAboutMenuItem({ onChoose }: { onChoose: () => void }) {
  return (
    <button type="button" role="menuitem" className="roommenu-item pix" onClick={onChoose}>
      ABOUT & WELCOME…
    </button>
  );
}

/** Edit the room's description and welcome: read from GET /rooms/:id, saved through PATCH /rooms/:id/about (changes only). */
export function RoomAboutDialog({ roomId, roomName, onClose, onSaved }: {
  roomId: string; roomName: string; onClose: () => void; onSaved?: (room: Room) => void;
}) {
  const [now, setNow] = useState<{ description: string; welcome: string }>();
  const [description, setDescription] = useState("");
  const [welcome, setWelcome] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const titleId = useId();
  const first = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    let live = true;
    api.getRoom(roomId)
      .then((r) => {
        if (!live) return;
        const loaded = { description: r.description ?? "", welcome: r.welcomeText ?? "" };
        setNow(loaded);
        setDescription(loaded.description);
        setWelcome(loaded.welcome);
      })
      .catch((e) => live && setError(e instanceof Error ? e.message : "Couldn't read the room."));
    return () => { live = false; };
  }, [roomId]);
  useEffect(() => { if (now) first.current?.focus(); }, [now]);
  useEffect(() => {
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape" && !busy) onClose(); };
    document.addEventListener("keydown", esc);
    return () => document.removeEventListener("keydown", esc);
  }, [busy, onClose]);

  const patch = now ? aboutPatch(now, { description, welcome }) : {};
  const changed = Object.keys(patch).length > 0;
  const tooLong = description.trim().length > ROOM_DESCRIPTION_MAX || welcome.trim().length > ROOM_WELCOME_MAX;

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (busy || !changed || tooLong) return;
    setBusy(true);
    setError(undefined);
    try {
      const room = await api.updateRoomAbout(roomId, patch);
      onSaved?.(room);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't save.");
      setBusy(false);
    }
  }

  return (
    <div className="modal-scrim" onMouseDown={(e) => { if (e.target === e.currentTarget && !busy) onClose(); }}>
      <form className="modal room-about-dialog" role="dialog" aria-modal="true" aria-labelledby={titleId} onSubmit={(e) => void submit(e)}>
        <h2 className="pix modal-title" id={titleId}>▶ ABOUT #{roomName.toUpperCase()}</h2>
        {!now && !error && <p className="pix muted small">LOADING…</p>}
        {now && (
          <>
            <label className="field">
              <span className="pix">WHAT THIS ROOM IS FOR</span>
              <textarea ref={first} rows={3} value={description} maxLength={ROOM_DESCRIPTION_MAX + 50} disabled={busy}
                aria-label="Room description" onChange={(e) => { setDescription(e.target.value); setError(undefined); }} />
              <span className="room-about-count small muted" aria-live="polite">{description.trim().length} / {ROOM_DESCRIPTION_MAX}</span>
            </label>
            <p className="small muted">Shown at the top of the room, and to agents when they list their rooms.</p>
            <label className="field">
              <span className="pix">WELCOME FOR NEW MEMBERS</span>
              <textarea rows={5} value={welcome} maxLength={ROOM_WELCOME_MAX + 50} disabled={busy}
                aria-label="Welcome message" onChange={(e) => { setWelcome(e.target.value); setError(undefined); }} />
              <span className="room-about-count small muted" aria-live="polite">{welcome.trim().length} / {ROOM_WELCOME_MAX}</span>
            </label>
            <p className="small muted">
              Shown once to each person or agent who joins from now on, whatever they can read of the room. People already
              here don't get it. Leave a box empty to remove it.
            </p>
          </>
        )}
        {tooLong && <p className="form-error" role="alert">That is longer than the room allows.</p>}
        {error && <p className="form-error" role="alert">{error}</p>}
        <div className="row modal-actions">
          <button type="button" className="btn btn-ghost pix" onClick={onClose} disabled={busy}>CANCEL</button>
          <button type="submit" className="btn pix" disabled={busy || !now || !changed || tooLong}>{busy ? "SAVING…" : "SAVE"}</button>
        </div>
      </form>
    </div>
  );
}
