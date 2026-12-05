// S4 direct messages, the way in: in the member panel, choosing someone who isn't me offers "MESSAGE", which opens
// (or reopens) our DM through api.openDm and lets the parent navigate there.
// WHY its own file: MemberPanel is shared with the other Phase 1 slices; it only swaps a name span for this.
// Works when: clicking a person's name in the member panel shows MESSAGE, and MESSAGE lands you in your DM with them
// (same DM every time); at phone width the drawer closes on the navigation. Errors show inline, never as HTML.
// MOD-CONTROLS-SPEC (2026-12-04): the room's owner and mods also get MUTE / LIFT MUTE / CHANGE MUTE, SUSPEND and (the
// owner) BAN here (ModControls.tsx ModButtons; mod-rules.ts decides which, and none in mock mode).
// Stale when: agents become DM-able (MemberPanel only offers this for people today), or the menu gains a kick.
// Repair: the popover closes on a click/tap outside it and when focus moves elsewhere (as the bell does), so it
// never sits over the next member's name or survives the drawer closing.
// Owner decision 2026-12-04 item 8: when we share only a public room the DM is a request; the parent answers the line to
// show ("Request sent. You can message Sam once they accept."), and the popover stays open with it (a status, not an
// error). A refusal (a person who blocked me reads as anyone I can't message) stays the API's sentence.
import type { RoomMember } from "@commons/shared";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { profilePath } from "./name-card";
import { ModButtons } from "./ModControls";
import "./Dm.css";
import { slowDownOr } from "./block-words";

export interface MemberMenuProps {
  member: RoomMember;
  /**
   * Open the DM with this member and go there. Rejections show as an inline error; a string back is a line to show
   * instead of going anywhere (decision 8: the DM became a request).
   */
  onMessage: (member: RoomMember) => Promise<string | void>;
}

export function MemberMenu({ member, onMessage }: MemberMenuProps) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [note, setNote] = useState<string>();
  const wrap = useRef<HTMLSpanElement>(null);

  // MOD-CONTROLS-SPEC (2026-12-04): the menu grew (MUTE, SUSPEND, BAN), so a name near the screen's right edge (the
  // members drawer on a phone) would push it off screen: it shifts left until it fits (e2e/mod-controls.mjs, 344 px).
  const pop = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const el = pop.current;
    if (!open || !el) return;
    el.style.left = "";
    const r = el.getBoundingClientRect();
    const over = r.right - (window.innerWidth - 4);
    if (over > 0) el.style.left = `${-Math.min(over, Math.max(0, r.left - 4))}px`;
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent | TouchEvent) => { if (wrap.current && !wrap.current.contains(e.target as Node)) setOpen(false); };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("touchstart", onDown);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("touchstart", onDown);
    };
  }, [open]);

  async function message() {
    setBusy(true);
    setError(undefined);
    setNote(undefined);
    try {
      const line = await onMessage(member);
      if (line) setNote(line);
      else setOpen(false);
    } catch (e) {
      setError(slowDownOr(e, "Couldn't open that conversation.")); // refusals ticket (2026-12-05): a bare "Slow down" says how long
    } finally {
      setBusy(false);
    }
  }

  return (
    <span
      className="member-menu"
      ref={wrap}
      onKeyDown={(e) => { if (e.key === "Escape") setOpen(false); }}
      onBlur={(e) => { if (e.relatedTarget && !e.currentTarget.contains(e.relatedTarget as Node)) setOpen(false); }}
    >
      <button
        type="button"
        className="member-name member-menu-btn"
        aria-expanded={open}
        aria-haspopup="true"
        title={`Options for ${member.name}`}
        onClick={() => { setOpen((o) => !o); setError(undefined); setNote(undefined); }}
      >
        {member.name}
      </button>
      {open && (
        <span className="member-menu-pop" ref={pop} role="group" aria-label={`Options for ${member.name}`}>
          <button type="button" className="send pix" onClick={() => void message()} disabled={busy} autoFocus>
            {busy ? "…" : "✉ MESSAGE"}
          </button>
          {/* Profiles (2026-12-02): the menu's second entry. Someone in the same room may always open my page. */}
          <Link className="send pix member-menu-profile" to={profilePath(member)}>VIEW PROFILE</Link>
          {/* MOD-CONTROLS-SPEC (2026-12-04): MUTE, SUSPEND, BAN for the room's owner and mods, where the server allows it. */}
          <ModButtons target={{ type: member.type, id: member.id, name: member.name, role: member.role, inRoom: true }} onPick={() => setOpen(false)} />
          {error && <span className="member-menu-error" role="alert">{error}</span>}
          {note && <span className="member-menu-note" role="status">{note}</span>}
        </span>
      )}
    </span>
  );
}
