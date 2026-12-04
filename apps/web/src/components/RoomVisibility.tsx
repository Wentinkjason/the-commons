// What: the public-room pieces of the room header (PHASE1-SPEC S2 "Public rooms", 2026-12-02): the PUBLIC / PRIVATE
// tag, the owner's MAKE PUBLIC… confirm (the warning in plain words; nothing changes until the owner presses MAKE
// PUBLIC, and the request carries confirm: true only from that button), and MAKE PRIVATE (no confirm: it takes nothing
// from anyone already in the room). The ⚙ menu itself is RoomDelete.tsx's RoomMenu, which shows these items.
// Why: Jason asked for "a toggle to make a room private or public" (2026-12-02); the API refuses a public switch
// without confirm: true so no client flips it by accident.
// How to tell it works: e2e/public-rooms.mjs (the owner confirms, a second person finds the room under BROWSE and
// joins, the tag changes live on the other screen, MAKE PRIVATE hides it from a third person); the words are
// live/public-rooms.ts (unit-tested).
// What makes it stale: rooms getting a settings page (move the switch there), or the API's rule changing.
// UPLOADS-SPEC F1g (2026-12-03): with files on, the confirm adds "Only you and the mods can add files until you change that
// in room settings." (the API sets the room's switch to mods in the same step).
import { useEffect, useId, useRef, useState } from "react";
import type { Room, RoomVisibility } from "@commons/shared";
import { api } from "../api/client";
import { makePublicWarning, visibilityTag, visibilityTagTitle } from "../live/public-rooms";
import { useFilesOn } from "./RoomFiles";

/** The header tag: PUBLIC or PRIVATE (none in a DM). */
/**
 * `compact` (repair 2026-12-02): an icon instead of the word, when the word would cut the room's name short
 * (components/compact-tag.ts); the word stays in the tooltip and the accessible name.
 */
export function VisibilityTag({ room, compact = false }: { room: Pick<Room, "visibility" | "dm">; compact?: boolean }) {
  const tag = visibilityTag(room);
  if (!tag) return null;
  const title = visibilityTagTitle(room.visibility);
  return (
    <span
      className={`vis-tag pix ${room.visibility === "public" ? "is-public" : "is-private"}${compact ? " is-compact" : ""}`}
      title={compact ? `${tag}: ${title}` : title} aria-label={compact ? `${tag}. ${title}` : title} role="note" data-tag={tag}
    >
      {compact ? <span aria-hidden="true">{room.visibility === "public" ? "🌐" : "🔒"}</span> : tag}
    </span>
  );
}

/** The MAKE PUBLIC… confirm: a modal that says what going public means; MAKE PUBLIC sends confirm: true. */
export function MakePublicDialog({ roomId, roomName, onCancel, onDone }: {
  roomId: string; roomName: string; onCancel: () => void; onDone: (room: Room) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const cancel = useRef<HTMLButtonElement>(null);
  const titleId = useId();
  const textId = useId();
  const words = makePublicWarning(roomName, useFilesOn()); // F1g: "Only you and the mods can add files..." while files are on

  useEffect(() => { cancel.current?.focus(); }, []); // the safe choice has focus
  useEffect(() => {
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape" && !busy) onCancel(); };
    document.addEventListener("keydown", esc);
    return () => document.removeEventListener("keydown", esc);
  }, [busy, onCancel]);

  async function go() {
    if (busy) return;
    setBusy(true);
    setError(undefined);
    try {
      onDone(await api.setRoomVisibility(roomId, "public", true));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't make the room public.");
      setBusy(false);
    }
  }

  return (
    <div className="modal-scrim" onMouseDown={(e) => { if (e.target === e.currentTarget && !busy) onCancel(); }}>
      <div className="modal make-public" role="alertdialog" aria-modal="true" aria-labelledby={titleId} aria-describedby={textId}>
        <h2 className="pix modal-title" id={titleId}>▶ MAKE #{roomName.toUpperCase()} PUBLIC?</h2>
        <div id={textId} className="make-public-text">
          {words.map((w, i) => <p key={i} className={i === 0 ? "make-public-warning" : undefined}>{w}</p>)}
        </div>
        {error && <p className="form-error" role="alert">{error}</p>}
        <div className="row modal-actions">
          <button type="button" ref={cancel} className="btn btn-ghost pix" onClick={onCancel} disabled={busy}>CANCEL</button>
          <button type="button" className="btn make-public-go pix" onClick={() => void go()} disabled={busy}>{busy ? "…" : "MAKE PUBLIC"}</button>
        </div>
      </div>
    </div>
  );
}

/** MAKE PRIVATE: no confirm (everyone in stays; only new joins stop). Returns the Room or throws the API's words. */
export async function makePrivate(roomId: string): Promise<Room> {
  return api.setRoomVisibility(roomId, "private" satisfies RoomVisibility);
}
