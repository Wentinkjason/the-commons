// What: the room's files (UPLOADS-SPEC F1g "Room info"): the usage (GET /rooms/:id/files/usage, `mine` for my share),
// and for the room's owner the switch "Who can add files: Members / Owner and mods / Nobody" (PATCH /rooms/:id/settings
// {files: {who}}; never in a DM, which is always members). Also the line the member panel shows under the agents:
// "Agents can see that a picture was added, not the picture."
// Walk card #39 (2026-12-17): the owner's part moved out of the member list into the ⚙ menu's FILES… dialog
// (RoomFilesDialog, opened from RoomDelete.tsx RoomMenu, the way AGENT SETTINGS opens its dialog), with the usage in one
// unit ("0 MB of 1 GB used in this room. Yours: 0 MB of 1 GB."). Everyone else still reads the member panel's line
// ("FILES 312 MB of 1 GB · yours 40 of 256 MB"), as before.
// Only while files are on for this person (the config): with files off nothing here shows.
// Why: F1e built the switch and the numbers on the API; the walk found the owner's radios sitting in the member list,
// among the people, where settings don't belong.
// How to tell it works: components/room-files.test.tsx; e2e/files.mjs (the dialog from ⚙, the owner's switch saved, the
// member panel without it); the words are attach/feed-rules.ts (unit-tested).
// What makes it stale: rooms getting a settings page (move the dialog there), F3 (agents can add files: the line
// changes), the usage route's shape.
import type { Room, RoomFileUsage, RoomFilesWho } from "@commons/shared";
import { useEffect, useId, useRef, useState } from "react";
import { api } from "../api/client";
import { useAppFiles } from "./AttachTray";
import { AGENTS_SEE_LINE, FILES_SWITCH_TITLE, FILES_WHO_WORDS, roomFilesLine, roomFilesSettingsLine } from "../attach/feed-rules";
import "./Pictures.css";

/** Whether files are on for this person (the config has answered and says so). */
export function useFilesOn(): boolean {
  const files = useAppFiles();
  return !!files?.enabled();
}

/** Under the agents in the member panel (files on, not a DM). */
export function AgentsSeeLine() {
  return <p className="muted small room-files-agents">{AGENTS_SEE_LINE}</p>;
}

/** Whether this person changes the room's files setting (in ⚙'s FILES… dialog): the owner, never in a DM. */
const ownsFiles = (room: Pick<Room, "dm" | "myRole">) => !room.dm && room.myRole === "owner";

/**
 * The room's files. In the member panel ("panel"): the usage line for everyone but the owner (walk card #39: the owner's
 * is in ⚙'s FILES… dialog). In that dialog ("settings"): the usage in one unit and the owner's switch.
 */
export function RoomFiles({ room, onStale, place = "panel" }: { room: Room; onStale?: () => void; place?: "panel" | "settings" }) {
  const on = useFilesOn();
  const shown = on && (place === "settings" || !ownsFiles(room));
  const [usage, setUsage] = useState<RoomFileUsage>();
  const [who, setWho] = useState<RoomFilesWho | undefined>(room.fileSettings?.who);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  useEffect(() => { setWho(room.fileSettings?.who); }, [room.id, room.fileSettings?.who]);
  useEffect(() => {
    if (!shown) return;
    let live = true;
    setUsage(undefined);
    api.roomFileUsage(room.id).then((u) => { if (live) setUsage(u); }, () => undefined);
    return () => { live = false; };
  }, [shown, room.id]);
  if (!shown) return null;

  async function change(next: RoomFilesWho) {
    if (busy || next === who) return;
    const was = who;
    setWho(next);
    setBusy(true);
    setError(undefined);
    try {
      const v = await api.setRoomFiles(room.id, next);
      if (v.files) setWho(v.files.who);
      onStale?.();
    } catch (e) {
      setWho(was);
      setError(e instanceof Error ? e.message : "Couldn't change it.");
    } finally {
      setBusy(false);
    }
  }

  const settings = place === "settings";
  return (
    <section className={`room-files${settings ? " is-settings" : ""}`} aria-label="Files">
      {usage && <p className="room-files-line small">{settings ? roomFilesSettingsLine(usage) : roomFilesLine(usage)}</p>}
      {settings && ownsFiles(room) && who && (
        <fieldset className="room-files-who" disabled={busy}>
          <legend className="small">{FILES_SWITCH_TITLE}</legend>
          {(["members", "mods", "off"] as const).map((w) => (
            <label key={w} className="room-files-choice">
              <input type="radio" name={`files-who-${room.id}`} value={w} checked={who === w} onChange={() => void change(w)} />
              <span>{FILES_WHO_WORDS[w]}</span>
            </label>
          ))}
        </fieldset>
      )}
      {error && <p className="form-error small" role="alert">{error}</p>}
    </section>
  );
}

/** ⚙'s FILES… line (walk card #39): only while files are on. */
export function FilesMenuItem({ onChoose }: { onChoose: () => void }) {
  if (!useFilesOn()) return null;
  return <button type="button" role="menuitem" className="roommenu-item pix" onClick={onChoose}>FILES…</button>;
}

/** ⚙'s FILES… dialog: the room's usage and who can add files, closed by CLOSE, Escape or a click outside. */
export function RoomFilesDialog({ room, onStale, onClose }: { room: Room; onStale?: () => void; onClose: () => void }) {
  const titleId = useId();
  const closeBtn = useRef<HTMLButtonElement>(null);
  useEffect(() => { closeBtn.current?.focus(); }, []);
  useEffect(() => {
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    document.addEventListener("keydown", esc);
    return () => document.removeEventListener("keydown", esc);
  }, [onClose]);
  return (
    <div className="modal-scrim" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="modal room-files-dialog" role="dialog" aria-modal="true" aria-labelledby={titleId}>
        <h2 className="pix modal-title" id={titleId}>▶ FILES IN #{room.name.toUpperCase()}</h2>
        <RoomFiles room={room} onStale={onStale} place="settings" />
        <div className="row modal-actions">
          <button type="button" ref={closeBtn} className="btn btn-ghost pix" onClick={onClose}>CLOSE</button>
        </div>
      </div>
    </div>
  );
}
