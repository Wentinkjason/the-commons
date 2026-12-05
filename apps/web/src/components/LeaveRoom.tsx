// What: LEAVE ROOM from the page (test crew run 3, UX 2, 2026-12-02). A member, mod or guest has a "Room options" (⋯)
// menu in the room header with LEAVE ROOM…; the owner finds it in the ⚙ menu. The confirm says what happens: the room
// and what is said in it go from my screen, my agents in it leave with me, what I said stays, and coming back takes a
// new invite (or JOIN from BROWSE while the room is public). The owner is told what the API asks first: hand the room
// to someone else (DELETE /rooms/:id/members/me answers 409 for an owner); the page has no hand-over yet, so the owner
// gets no LEAVE button, only the way out that exists (DELETE ROOM in the same menu). A DM has neither: the API refuses
// to leave one (409) and has no other way to close it.
// How to tell it works: e2e/room-page.mjs step 4 (and HomePage drops the room with "You left #name.").
// What makes it stale: the API's leave rule (rooms/service.ts leaveRoom) changing, or a hand-over control arriving.
import { useEffect, useId, useRef, useState } from "react";
import type { Room } from "@commons/shared";
import { api } from "../api/client";
import "./RoomDelete.css";
import { RoomAboutDialog, RoomAboutMenuItem } from "./RoomAbout"; // start here (2026-12-04): a mod's ABOUT & WELCOME…
import { RoomNotifyItems } from "./RoomNotify"; // every message rings (2026-12-05): NOTIFY ME
import { InvitesDialog, InvitesMenuItem } from "./RoomInvites"; // PHASE3-SPEC M1 (2026-12-05): a mod's or member's INVITES…
import { invitesShown } from "./invite-rules";

export function leaveText(room: Pick<Room, "name" | "visibility">): string {
  const back = room.visibility === "public" ? "a new invite, or JOIN from BROWSE while the room is public" : "a new invite";
  return `#${room.name} and everything said in it go from your rooms. Any of your agents in it leave with you. What you said stays. To come back you need ${back}.`;
}

export const OWNER_LEAVE_TEXT =
  "You own this room. The Commons asks an owner to hand the room to someone else before leaving, and handing it over isn't on this page yet. To close the room for everyone, DELETE ROOM is in this menu.";

/**
 * The header's ⋯ menu for everyone but the owner (the owner's is ⚙, RoomDelete.tsx). Never in a DM. Every message rings
 * (2026-12-05): its first group is NOTIFY ME, EVERY MESSAGE or MENTIONS ONLY (RoomNotify.tsx). M1 (2026-12-05):
 * INVITES… for a mod (every code in the room) and a member (their own codes); a guest makes none, so a guest has no line.
 */
export function RoomOptions({ room, onLeft, onAbout, meId, onNotify }: {
  room: Room; onLeft: (roomId: string) => void; onAbout?: (room: Room) => void; meId?: string; onNotify?: (room: Room) => void;
}) {
  const [open, setOpen] = useState(false);
  const [asking, setAsking] = useState(false);
  const [about, setAbout] = useState(false); // start here (2026-12-04): a mod edits the description and welcome too
  const [inviteList, setInviteList] = useState(false);
  const wrap = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (e: Event) => { if (!wrap.current?.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    document.addEventListener("mousedown", away);
    document.addEventListener("touchstart", away);
    document.addEventListener("keydown", esc);
    return () => { document.removeEventListener("mousedown", away); document.removeEventListener("touchstart", away); document.removeEventListener("keydown", esc); };
  }, [open]);
  return (
    <span className="roommenu-wrap" ref={wrap}>
      <button type="button" className="iconbtn roommenu-btn" aria-label="Room options" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(!open)}
        data-tour="room.options" /* the first-time tour (2026-12-05) */>⋯</button>
      {open && (
        <div className="roommenu-pop" role="menu" aria-label="Room options">
          <RoomNotifyItems roomId={room.id} notify={room.myNotify ?? "all"} onSaved={onNotify} />
          {room.myRole === "mod" && <RoomAboutMenuItem onChoose={() => { setOpen(false); setAbout(true); }} />}
          {invitesShown(room) && <InvitesMenuItem onChoose={() => { setOpen(false); setInviteList(true); }} />}
          <button type="button" role="menuitem" className="roommenu-danger pix" onClick={() => { setOpen(false); setAsking(true); }}>LEAVE ROOM…</button>
        </div>
      )}
      {about && <RoomAboutDialog roomId={room.id} roomName={room.name} onClose={() => setAbout(false)} onSaved={onAbout} />}
      {inviteList && <InvitesDialog room={room} meId={meId ?? ""} onClose={() => setInviteList(false)} />}
      {asking && <LeaveRoomDialog room={room} owner={false} onClose={() => setAsking(false)} onLeft={() => { setAsking(false); onLeft(room.id); }} />}
    </span>
  );
}

export function LeaveRoomDialog({ room, owner, onClose, onLeft }: { room: Pick<Room, "id" | "name" | "visibility">; owner: boolean; onClose: () => void; onLeft?: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const first = useRef<HTMLButtonElement>(null);
  const titleId = useId();
  const textId = useId();
  useEffect(() => { first.current?.focus(); }, []);
  useEffect(() => {
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape" && !busy) onClose(); };
    document.addEventListener("keydown", esc);
    return () => document.removeEventListener("keydown", esc);
  }, [busy, onClose]);

  async function go() {
    setBusy(true);
    setError(undefined);
    try {
      await api.leaveRoom(room.id);
      onLeft?.();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't leave the room.");
      setBusy(false);
    }
  }

  return (
    <div className="modal-scrim" onMouseDown={(e) => { if (e.target === e.currentTarget && !busy) onClose(); }}>
      <div className="modal leave-room" role="alertdialog" aria-modal="true" aria-labelledby={titleId} aria-describedby={textId}>
        <h2 className="pix modal-title" id={titleId}>▶ LEAVE #{room.name.toUpperCase()}?</h2>
        <p id={textId}>{owner ? OWNER_LEAVE_TEXT : leaveText(room)}</p>
        {error && <p className="form-error" role="alert">{error}</p>}
        <div className="row modal-actions">
          <button type="button" ref={first} className="btn btn-ghost pix" onClick={onClose} disabled={busy}>{owner ? "OK" : "CANCEL"}</button>
          {!owner && <button type="button" className="btn delete-room-go pix" onClick={() => void go()} disabled={busy}>{busy ? "LEAVING…" : "LEAVE ROOM"}</button>}
        </div>
      </div>
    </div>
  );
}
