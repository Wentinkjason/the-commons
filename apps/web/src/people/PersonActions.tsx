// What: a person's two buttons (PEOPLE, 2026-12-06), on the /people card and on their profile page (/u/:id):
//   MESSAGE opens our DM (POST /dms), or sends a message request where that is the rule (a 202: the line says so);
//   INVITE TO A ROOM opens a small list of my rooms where I may invite (GET /people/:id/invite-rooms), one click each:
//   INVITE -> INVITED ✓; ALREADY IN where they're a member. Their bell then shows JOIN / NO THANKS.
// Why: the owner's son couldn't get his room's link to his father; this is the "no link pasting needed" way.
// How to tell it works: people/people-view.test.tsx (the list, a click, the refusals' sentences); e2e/people.mjs.
// What makes it stale: the API's routes (api/people.ts) or the DM request rule changing.
import { DM_REQUEST_SENTENCES, PEOPLE_SENTENCES, isDmRequested, type InviteRoomOption } from "@commons/shared";
import { useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { api } from "../api/client";
import { slowDownOr } from "../components/block-words";
import { inviteStateWords } from "./people-rules";
import "./People.css";

export function PersonActions({ person, compact = false }: { person: { id: string; name: string }; compact?: boolean }) {
  const nav = useNavigate();
  const [line, setLine] = useState<string>();
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState(false);
  const [rooms, setRooms] = useState<InviteRoomOption[]>();
  const [roomBusy, setRoomBusy] = useState<string>();
  const wrap = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const away = (e: Event) => { if (!wrap.current?.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    document.addEventListener("mousedown", away);
    document.addEventListener("touchstart", away);
    document.addEventListener("keydown", esc);
    return () => { document.removeEventListener("mousedown", away); document.removeEventListener("touchstart", away); document.removeEventListener("keydown", esc); };
  }, [open]);

  async function message() {
    if (busy) return;
    setBusy(true); setError(undefined); setLine(undefined);
    try {
      const r = await api.openDm(person.id);
      if (isDmRequested(r)) setLine(DM_REQUEST_SENTENCES.sent(person.name));
      else nav(`/r/${r.id}`);
    } catch (e) {
      setError(slowDownOr(e, "Couldn't open a conversation."));
    } finally {
      setBusy(false);
    }
  }

  async function toggleRooms() {
    const next = !open;
    setOpen(next);
    setError(undefined);
    if (!next) return;
    try {
      setRooms((await api.inviteRoomsFor(person.id)).rooms);
    } catch (e) {
      setRooms([]);
      setError(slowDownOr(e, "Couldn't load your rooms."));
    }
  }

  async function invite(r: InviteRoomOption) {
    if (roomBusy) return;
    setRoomBusy(r.id); setError(undefined);
    try {
      await api.invitePerson(r.id, person.id);
      setRooms((prev) => prev?.map((x) => (x.id === r.id ? { ...x, state: "invited" } : x)));
      setLine(PEOPLE_SENTENCES.invited(person.name, r.name));
    } catch (e) {
      setError(slowDownOr(e, "Couldn't send the invite."));
    } finally {
      setRoomBusy(undefined);
    }
  }

  return (
    <div className={`person-actions${compact ? " is-compact" : ""}`} ref={wrap}>
      <div className="person-actions-row">
        <button type="button" className="btn btn-ghost pix" onClick={() => void message()} disabled={busy} aria-label={`Message ${person.name}`}>
          ✉ <span className="pa-word">MESSAGE</span>
        </button>
        <button type="button" className="btn pix" onClick={() => void toggleRooms()} aria-expanded={open} aria-label={`Invite ${person.name} to a room`}>
          + <span className="pa-word">INVITE TO A ROOM</span>
        </button>
      </div>
      {open && (
        <div className="person-rooms-pop" role="dialog" aria-label={`Invite ${person.name} to a room`}>
          <span className="pix muted">INVITE {person.name.toUpperCase()} TO</span>
          {!rooms ? <p className="pix muted">LOADING…</p> : rooms.length === 0 ? (
            <p className="muted small">{PEOPLE_SENTENCES.noRooms}</p>
          ) : (
            <ul className="person-rooms">
              {rooms.map((r) => {
                const w = inviteStateWords(r.state);
                return (
                  <li key={r.id}>
                    <span className="person-room-name" title={`#${r.name}`}>#{r.name}</span>
                    <button type="button" className={`btn pix${w.can ? "" : " btn-ghost"}`} disabled={!w.can || !!roomBusy} onClick={() => void invite(r)}
                      aria-label={w.can ? `Invite ${person.name} to #${r.name}` : `${person.name}: ${w.label.toLowerCase()} #${r.name}`}>
                      {roomBusy === r.id ? "…" : w.label}
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
          <button type="button" className="iconbtn person-rooms-close" onClick={() => setOpen(false)} aria-label="Close">✕</button>
        </div>
      )}
      {line && <p className="person-line" role="status">{line}</p>}
      {error && <p className="form-error person-line" role="alert">{error}</p>}
    </div>
  );
}
