// What: the room header's owner menu (⚙) with DELETE ROOM, and the confirm where the owner types the room's name
// (PHASE1-SPEC S2 "Room delete", 2026-12-02). The confirm says plainly what happens: everyone loses the room now, and
// it can be restored from the profile for 30 days.
// Why: Jason made a test room in the live app and had no way to delete it.
// How to tell it works: e2e/room-delete.mjs (a wrong name keeps DELETE ROOM disabled and a forced submit is refused,
// the right name deletes and every open tab loses the room); the rules are live/room-delete.ts (unit-tested).
// What makes it stale: rooms getting a settings page (move DELETE ROOM there), or the API's confirm rule changing.
// Public rooms (2026-12-02): the menu also holds MAKE PUBLIC… (a confirm, components/RoomVisibility.tsx) or MAKE PRIVATE.
// Start here (2026-12-04): and ABOUT & WELCOME… (the room's description and welcome, components/RoomAbout.tsx).
// Every message rings (2026-12-05): and NOTIFY ME, EVERY MESSAGE or MENTIONS ONLY (components/RoomNotify.tsx), first.
// PHASE3-SPEC M1 (2026-12-05): and INVITES… (the room's invite links with REVOKE, components/RoomInvites.tsx).
// Walk card #39 (2026-12-17): and FILES… (the room's usage and who can add files, components/RoomFiles.tsx), moved
// out of the member list; a dialog, as AGENT SETTINGS is, since radios don't belong in a menu.
import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import type { Room, RoomNotify, RoomVisibility } from "@commons/shared";
import { RoomNotifyItems } from "./RoomNotify";
import { api } from "../api/client";
import { confirmMatches, deleteWarning } from "../live/room-delete";
import { makePrivateNote } from "../live/public-rooms";
import { MakePublicDialog, makePrivate } from "./RoomVisibility";
import "./RoomDelete.css";
import "./PublicRooms.css";
import { AgentSettingsMenuItem } from "./RoomAgentSettings"; // A7b: the menu's AGENT SETTINGS line
import { LeaveRoomDialog } from "./LeaveRoom";
import { RoomAboutDialog, RoomAboutMenuItem } from "./RoomAbout"; // start here (2026-12-04): ABOUT & WELCOME…
import { InvitesDialog, InvitesMenuItem } from "./RoomInvites"; // PHASE3-SPEC M1 (2026-12-05): INVITES…
import { FilesMenuItem, RoomFilesDialog } from "./RoomFiles"; // walk card #39: FILES…

/** The ⚙ menu in the room header: shown to the room's owner only, never in a DM (the caller decides). */
export function RoomMenu({ roomId, roomName, onDeleted, visibility, onVisibility, onAbout, meId, notify = "all", onNotify, room, onFilesSaved }: {
  roomId: string; roomName: string; onDeleted: (roomId: string) => void;
  /** Public rooms: the room's visibility now, and what to do with the Room the switch answers. */
  visibility?: RoomVisibility; onVisibility?: (room: Room) => void;
  /** Start here (2026-12-04): what to do with the Room the ABOUT & WELCOME dialog's save answers. */
  onAbout?: (room: Room) => void;
  /** M1 (2026-12-05): me, so the INVITES list says "Made by you" on my codes. */
  meId?: string;
  /** Every message rings (2026-12-05): my bell setting here now, and what to do with the Room its save answers. */
  notify?: RoomNotify; onNotify?: (room: Room) => void;
  /** Walk card #39: the room itself, for FILES… (its files setting), and what to do once that setting is saved. */
  room?: Room; onFilesSaved?: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [publishing, setPublishing] = useState(false);
  const [switchNote, setSwitchNote] = useState<{ text: string; error: boolean }>();
  const [switching, setSwitching] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const [about, setAbout] = useState(false);
  const [inviteList, setInviteList] = useState(false);
  const [filesOpen, setFilesOpen] = useState(false);
  const wrap = useRef<HTMLSpanElement>(null);

  async function goPrivate() {
    setSwitching(true);
    setSwitchNote(undefined);
    try {
      const room = await makePrivate(roomId);
      onVisibility?.(room);
      setSwitchNote({ text: makePrivateNote(roomName), error: false });
    } catch (err) {
      setSwitchNote({ text: err instanceof Error ? err.message : "Couldn't make the room private.", error: true });
    } finally {
      setSwitching(false);
    }
  }

  // An outside click or Escape closes the menu (not the confirm: that has its own CANCEL).
  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => { if (!wrap.current?.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    document.addEventListener("mousedown", away);
    document.addEventListener("keydown", esc);
    return () => { document.removeEventListener("mousedown", away); document.removeEventListener("keydown", esc); };
  }, [open]);

  return (
    <span className="roommenu-wrap" ref={wrap}>
      <button type="button" className="iconbtn roommenu-btn" aria-label="Room settings" aria-haspopup="menu" aria-expanded={open}
        onClick={() => { setSwitchNote(undefined); setOpen(!open); }} data-tour="room.settings" /* the first-time tour (2026-12-05) */>⚙</button>
      {open && (
        <div className="roommenu-pop" role="menu" aria-label="Room settings">
          <RoomNotifyItems roomId={roomId} notify={notify} onSaved={onNotify} />
          <span className="pix muted">OWNER</span>
          {onVisibility && visibility === "private" && (
            <button type="button" role="menuitem" className="roommenu-item pix" onClick={() => { setOpen(false); setSwitchNote(undefined); setPublishing(true); }}>
              MAKE PUBLIC…
            </button>
          )}
          {onVisibility && visibility === "public" && (
            <button type="button" role="menuitem" className="roommenu-item pix" disabled={switching} onClick={() => void goPrivate()}>
              {switching ? "…" : "MAKE PRIVATE"}
            </button>
          )}
          {switchNote && <p className={`roommenu-note${switchNote.error ? " is-error" : ""}`} role={switchNote.error ? "alert" : "status"}>{switchNote.text}</p>}
          <RoomAboutMenuItem onChoose={() => { setOpen(false); setAbout(true); }} />
          <InvitesMenuItem onChoose={() => { setOpen(false); setInviteList(true); }} />
          <AgentSettingsMenuItem roomId={roomId} onChoose={() => setOpen(false)} />
          {room && <FilesMenuItem onChoose={() => { setOpen(false); setFilesOpen(true); }} />}
          {/* Test crew run 3 (UX 2): LEAVE ROOM… tells the owner what the API asks first (LeaveRoom.tsx). */}
          <button type="button" role="menuitem" className="roommenu-item pix" onClick={() => { setOpen(false); setLeaving(true); }}>
            LEAVE ROOM…
          </button>
          <button type="button" role="menuitem" className="roommenu-danger pix" onClick={() => { setOpen(false); setConfirming(true); }}>
            DELETE ROOM…
          </button>
        </div>
      )}
      {about && <RoomAboutDialog roomId={roomId} roomName={roomName} onClose={() => setAbout(false)} onSaved={onAbout} />}
      {filesOpen && room && <RoomFilesDialog room={room} onStale={onFilesSaved} onClose={() => setFilesOpen(false)} />}
      {inviteList && <InvitesDialog room={{ id: roomId, name: roomName, myRole: "owner" }} meId={meId ?? ""} onClose={() => setInviteList(false)} />}
      {leaving && <LeaveRoomDialog room={{ id: roomId, name: roomName, visibility: visibility ?? "private" }} owner onClose={() => setLeaving(false)} />}
      {publishing && (
        <MakePublicDialog roomId={roomId} roomName={roomName} onCancel={() => setPublishing(false)}
          onDone={(room) => { setPublishing(false); onVisibility?.(room); }} />
      )}
      {confirming && (
        <DeleteRoomDialog roomId={roomId} roomName={roomName} onCancel={() => setConfirming(false)}
          onDeleted={() => { setConfirming(false); onDeleted(roomId); }} />
      )}
    </span>
  );
}

export function DeleteRoomDialog({ roomId, roomName, onCancel, onDeleted }: {
  roomId: string; roomName: string; onCancel: () => void; onDeleted: () => void;
}) {
  const [typed, setTyped] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const input = useRef<HTMLInputElement>(null);
  const titleId = useId();
  const textId = useId();
  const ok = confirmMatches(typed, roomName);

  useEffect(() => { input.current?.focus(); }, []);
  useEffect(() => {
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape" && !busy) onCancel(); };
    document.addEventListener("keydown", esc);
    return () => document.removeEventListener("keydown", esc);
  }, [busy, onCancel]);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    // The button is disabled until the name matches; this is the real check (a forced submit lands here too).
    if (!ok) { setError("Type the room's name exactly as it is to delete it."); return; }
    setBusy(true);
    setError(undefined);
    try {
      await api.deleteRoom(roomId, typed);
      onDeleted();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't delete the room.");
      setBusy(false);
    }
  }

  return (
    <div className="modal-scrim" onMouseDown={(e) => { if (e.target === e.currentTarget && !busy) onCancel(); }}>
      <form className="modal delete-room" role="dialog" aria-modal="true" aria-labelledby={titleId} aria-describedby={textId}
        onSubmit={(e) => void submit(e)}>
        {/* Test crew run 3 (UX 13): the name as it is spelled, not in capitals: what the title shows is what to type. */}
        <h2 className="pix modal-title" id={titleId}>▶ DELETE #{roomName}</h2>
        <p id={textId}>{deleteWarning(roomName)}</p>
        <label className="field">
          <span className="pix">TYPE THE ROOM'S NAME TO CONFIRM</span>
          <input ref={input} value={typed} onChange={(e) => { setTyped(e.target.value); setError(undefined); }}
            aria-label="Room name to confirm" autoComplete="off" autoCapitalize="none" autoCorrect="off" spellCheck={false} placeholder={roomName} />
        </label>
        {error && <p className="form-error" role="alert">{error}</p>}
        {/* Repair (2026-12-02): DELETE ROOM disabled with no word why left the owner guessing. */}
        {!error && typed.trim() && !ok && (
          <p className="delete-room-hint muted" aria-live="polite">Doesn't match yet. Type it exactly like this: <b className="delete-room-exact">{roomName}</b></p>
        )}
        <div className="row modal-actions">
          <button type="button" className="btn btn-ghost pix" onClick={onCancel} disabled={busy}>CANCEL</button>
          <button type="submit" className="btn delete-room-go pix" disabled={!ok || busy}>{busy ? "DELETING…" : "DELETE ROOM"}</button>
        </div>
      </form>
    </div>
  );
}
