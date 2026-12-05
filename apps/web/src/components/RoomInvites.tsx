// What: a room's INVITES section (PHASE3-SPEC M1, 2026-12-05; the owner's decision 5 of 2026-12-04, PLAN.md TG 37223:
// "Invite links: a list with REVOKE; new links last 7 days and 25 uses"). INVITES… in the owner's ⚙ menu and in a mod's
// or member's ⋯ menu (RoomDelete.tsx, LeaveRoom.tsx; never a guest's, never in a DM) opens a dialog: the room's codes,
// newest first (GET /rooms/:id/invites: the owner and mods every one, anyone else their own), each with its status in
// words (ACTIVE, USED UP, EXPIRED, REVOKED), who made it and when, its uses, when it ends, and for the owner and mods who
// revoked it and when. REVOKE on an active code asks once, naming the code, then POST .../revoke; the row takes the
// answer. A refusal (409: someone else revoked it meanwhile, or it ran out) shows on its row in the API's words.
// Why: a link once sent kept working for good; the owner asked for a way to see them and stop one.
// How to tell it works: components/room-invites.test.tsx; e2e/invites.mjs (390 and 1440).
// What makes it stale: the list gaining paging, a live event for codes (the dialog reads once when it opens), or a real
// room settings page (move the section there).
import { useEffect, useId, useRef, useState } from "react";
import type { Invite, Room } from "@commons/shared";
import { api } from "../api/client";
import {
  canRevoke, confirmLine, emptyLine, endsLine, introLine, madeLine, revokedLine, statusOf, statusWords, usesLine,
} from "./invite-rules";
import "./RoomDelete.css";
import "./RoomInvites.css";

/** The menu line that opens the dialog (the owner's ⚙ menu, a mod's or member's ⋯ menu). */
export function InvitesMenuItem({ onChoose }: { onChoose: () => void }) {
  return (
    <button type="button" role="menuitem" className="roommenu-item pix" onClick={onChoose}>
      INVITES…
    </button>
  );
}

export function InvitesDialog({ room, meId, onClose }: {
  room: Pick<Room, "id" | "name" | "myRole">; meId: string; onClose: () => void;
}) {
  const [list, setList] = useState<Invite[]>();
  const [error, setError] = useState<string>();
  const [asking, setAsking] = useState<string>(); // the code whose REVOKE is waiting for its confirm
  const [busy, setBusy] = useState<string>();
  const [rowError, setRowError] = useState<{ code: string; text: string }>();
  const titleId = useId();
  const closeBtn = useRef<HTMLButtonElement>(null);
  const now = new Date();

  useEffect(() => {
    let live = true;
    api.listInvites(room.id)
      .then((rows) => { if (live) setList(rows); })
      .catch((e) => { if (live) setError(e instanceof Error ? e.message : "Couldn't read the room's invites."); });
    return () => { live = false; };
  }, [room.id]);
  useEffect(() => { closeBtn.current?.focus(); }, []);
  useEffect(() => {
    // Escape takes back a waiting confirm first, then closes.
    const esc = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || busy) return;
      if (asking) setAsking(undefined); else onClose();
    };
    document.addEventListener("keydown", esc);
    return () => document.removeEventListener("keydown", esc);
  }, [asking, busy, onClose]);

  async function revoke(code: string) {
    if (busy) return;
    setBusy(code);
    setRowError(undefined);
    try {
      const done = await api.revokeInvite(room.id, code);
      setList((rows) => rows?.map((r) => (r.code === code ? { ...r, ...done } : r)));
      setAsking(undefined);
    } catch (e) {
      setRowError({ code, text: e instanceof Error ? e.message : "Couldn't revoke that link." });
      setAsking(undefined);
    } finally {
      setBusy(undefined);
    }
  }

  return (
    <div className="modal-scrim" onMouseDown={(e) => { if (e.target === e.currentTarget && !busy) onClose(); }}>
      <div className="modal room-invites" role="dialog" aria-modal="true" aria-labelledby={titleId}>
        <h2 className="pix modal-title" id={titleId}>▶ INVITES TO #{room.name.toUpperCase()}</h2>
        <p className="small muted">{introLine(room.myRole)}</p>
        {!list && !error && <p className="pix muted small">LOADING…</p>}
        {error && <p className="form-error" role="alert">{error}</p>}
        {list && list.length === 0 && <p className="invite-empty muted">{emptyLine(room.myRole)}</p>}
        {list && list.length > 0 && (
          <ul className="invite-list" aria-label="Invite links">
            {list.map((inv) => {
              const status = statusOf(inv);
              const revoked = revokedLine(inv, meId, now);
              return (
                <li key={inv.code} className={`invite-row is-${status}`} data-code={inv.code}>
                  <div className="invite-row-head">
                    <code className="invite-code" title="The code at the end of the link">{inv.code}</code>
                    <span className={`invite-status pix is-${status}`}>{statusWords(inv)}</span>
                  </div>
                  <p className="invite-meta">{madeLine(inv, meId, now)}</p>
                  <p className="invite-meta">{usesLine(inv)} · {endsLine(inv, now)}</p>
                  {revoked && <p className="invite-meta">{revoked}</p>}
                  {rowError?.code === inv.code && <p className="form-error" role="alert">{rowError.text}</p>}
                  {asking === inv.code ? (
                    <div className="invite-confirm" role="group" aria-label={`Revoke ${inv.code}?`}>
                      <p>{confirmLine(inv.code)}</p>
                      <div className="row invite-confirm-btns">
                        <button type="button" className="btn btn-ghost pix" disabled={!!busy} onClick={() => setAsking(undefined)}>CANCEL</button>
                        <button type="button" className="btn delete-room-go pix invite-revoke-go" disabled={!!busy} onClick={() => void revoke(inv.code)}>
                          {busy === inv.code ? "REVOKING…" : "REVOKE"}
                        </button>
                      </div>
                    </div>
                  ) : canRevoke(inv, room.myRole, meId) && (
                    <button type="button" className="btn btn-ghost pix invite-revoke" disabled={!!busy}
                      aria-label={`Revoke ${inv.code}`} onClick={() => { setRowError(undefined); setAsking(inv.code); }}>
                      REVOKE
                    </button>
                  )}
                </li>
              );
            })}
          </ul>
        )}
        <div className="row modal-actions">
          <button type="button" ref={closeBtn} className="btn btn-ghost pix" onClick={onClose} disabled={!!busy}>CLOSE</button>
        </div>
      </div>
    </div>
  );
}
