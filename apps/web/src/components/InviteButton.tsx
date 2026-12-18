// What: the room header's + INVITE (moved out of RoomView.tsx on 2026-12-05 so it can be tested alone). It makes a link
// (POST /rooms/:id/invites) for anyone but guests (RoomView decides) and shows it with COPY.
// PHASE3-SPEC M1 (2026-12-05, the owner's decision 5 of 2026-12-04, PLAN.md TG 37223): the popover opens first with what a
// new link will be ("A new link lasts 7 days, 25 uses.", packages/shared INVITE_SENTENCES.defaults), and MAKE LINK makes
// it with the API's defaults; the link then shows with its own uses and end. Opening the popover again shows the same
// link. The room's links, and REVOKE, are under INVITES… in the room's menu (RoomInvites.tsx).
// Why: before, one click made a link that never ended and had no use limit; the owner wants the defaults said first.
// How to tell it works: components/room-invites.test.tsx; e2e/invites.mjs; e2e/room-page.mjs (the popover at 344 and 390).
// What makes it stale: a choice of length or uses in the popover (the line would then say what was picked).
// PEOPLE (2026-12-06): the popover opens with INVITE A MEMBER first (people/InviteMembers.tsx: the directory's search,
// INVITE -> a JOIN / NO THANKS in their bell), and the link below it for anyone who isn't a member yet.
import type { Invite } from "@commons/shared";
import { useEffect, useRef, useState } from "react";
import { api } from "../api/client";
import { slowDownOr } from "./block-words"; // refusals ticket (2026-12-05)
import { DEFAULTS_LINE, madeLinkLine } from "./invite-rules";
import "./RoomInvites.css";
import { InviteMembers } from "../people/InviteMembers"; // PEOPLE (2026-12-06): pick a person, no link to paste

export function InviteButton({ roomId, roomName = "this room" }: { roomId: string; roomName?: string }) {
  const [invite, setInvite] = useState<Invite>();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [copied, setCopied] = useState(false);
  const link = invite ? `${location.origin}/invite/${invite.code}` : "";
  const wrap = useRef<HTMLSpanElement>(null);
  const makeBtn = useRef<HTMLButtonElement>(null);
  useEffect(() => { if (open && !invite) makeBtn.current?.focus(); }, [open, invite]);
  // Test crew run 3 (UX 51): Escape and a click or tap outside close it, as the bell and the ⚙ menu do.
  useEffect(() => {
    if (!open) return;
    const away = (e: Event) => { if (!wrap.current?.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    document.addEventListener("mousedown", away);
    document.addEventListener("touchstart", away);
    document.addEventListener("keydown", esc);
    return () => { document.removeEventListener("mousedown", away); document.removeEventListener("touchstart", away); document.removeEventListener("keydown", esc); };
  }, [open]);

  async function make() {
    if (invite || busy) return;
    setBusy(true);
    setError(undefined);
    try {
      setInvite(await api.createInvite(roomId));
    } catch (e) {
      setError(slowDownOr(e, "Couldn't make an invite.")); // refusals ticket (2026-12-05): a bare "Slow down" says how long
    } finally {
      setBusy(false);
    }
  }

  async function copy() {
    try {
      await navigator.clipboard.writeText(link);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch { /* clipboard blocked: the link is selectable */ }
  }

  return (
    <span className="invite-wrap" ref={wrap}>
      {/* Header tidy (2026-12-17): "+ INVITE" at every width (it was a bare "+" up to 900 px); up to 900 it sits on the
          doors' row under the name (Board.css). The space after "+" stays where the button is a flex box (white-space:
          pre, styles.css); the e2e checks find it by "+ INVITE". */}
      <button type="button" className="voice invite-btn pix" onClick={() => setOpen(!open)} aria-expanded={open} aria-label="Invite people" title="Invite people"
        data-tour="room.invite">
        + <span className="invite-word">INVITE</span>
      </button>
      {open && (
        <div className="invite-pop" role="dialog" aria-label="Invite link">
          {/* PEOPLE (2026-12-06): a person from the directory first; the link below for anyone else. */}
          <InviteMembers roomId={roomId} roomName={roomName} />
          <hr className="invite-or" />
          {!invite && (
            <>
              <span className="pix muted">NEW INVITE LINK</span>
              <p className="invite-defaults">{DEFAULTS_LINE}</p>
              {error && <span className="compose-error" role="alert">{error}</span>}
              <div className="row">
                <button type="button" ref={makeBtn} className="send pix invite-make" disabled={busy} onClick={() => void make()}>
                  {busy ? "MAKING LINK…" : "MAKE LINK"}
                </button>
                <button type="button" className="iconbtn" onClick={() => setOpen(false)} aria-label="Close">✕</button>
              </div>
            </>
          )}
          {invite && (
            <>
              <span className="pix muted">SEND THIS LINK</span>
              <input className="invite-link" readOnly value={link} onFocus={(e) => e.currentTarget.select()} />
              <p className="invite-made">{madeLinkLine(invite, new Date())}</p>
              <div className="row">
                <button type="button" className="send pix" onClick={() => void copy()}>{copied ? "COPIED" : "COPY"}</button>
                <button type="button" className="iconbtn" onClick={() => setOpen(false)} aria-label="Close">✕</button>
              </div>
            </>
          )}
        </div>
      )}
    </span>
  );
}
