// What: the room's files in the member panel (UPLOADS-SPEC F1g "Room info"): "FILES 312 MB of 1 GB · yours 40 of 256 MB"
// (GET /rooms/:id/files/usage, `mine` for my share), and for the room's owner the switch "Who can add files: Members /
// Owner and mods / Nobody" (PATCH /rooms/:id/settings {files: {who}}; never in a DM, which is always members). Also the
// line the panel shows under the agents: "Agents can see that a picture was added, not the picture."
// Only while files are on for this person (the config): with files off nothing here shows.
// Why: F1e built the switch and the numbers on the API; this is where a person sees them.
// How to tell it works: e2e/files.mjs (the line and the owner's switch in the panel, a change saved); the words are
// attach/feed-rules.ts (unit-tested).
// What makes it stale: rooms getting a settings page (move the switch there), F3 (agents can add files: the line
// changes), the usage route's shape.
import type { Room, RoomFileUsage, RoomFilesWho } from "@commons/shared";
import { useEffect, useState } from "react";
import { api } from "../api/client";
import { useAppFiles } from "./AttachTray";
import { AGENTS_SEE_LINE, FILES_SWITCH_TITLE, FILES_WHO_WORDS, roomFilesLine } from "../attach/feed-rules";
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

export function RoomFiles({ room, onStale }: { room: Room; onStale?: () => void }) {
  const on = useFilesOn();
  const [usage, setUsage] = useState<RoomFileUsage>();
  const [who, setWho] = useState<RoomFilesWho | undefined>(room.fileSettings?.who);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  useEffect(() => { setWho(room.fileSettings?.who); }, [room.id, room.fileSettings?.who]);
  useEffect(() => {
    if (!on) return;
    let live = true;
    setUsage(undefined);
    api.roomFileUsage(room.id).then((u) => { if (live) setUsage(u); }, () => undefined);
    return () => { live = false; };
  }, [on, room.id]);
  if (!on) return null;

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

  return (
    <section className="room-files" aria-label="Files">
      {usage && <p className="room-files-line small">{roomFilesLine(usage)}</p>}
      {!room.dm && room.myRole === "owner" && who && (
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
