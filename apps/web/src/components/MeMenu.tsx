// What: SPACES-SPEC S1 (1.2), the me menu at the spine's foot: my avatar with the word ME opens PROFILE, MY AGENTS and
// SIGN OUT (IDEA INBOX and PIXEL PAD join it when they are built; they aren't). PROFILE and My agents moved here from
// the foot of the room list.
// Why: personal pages are not spaces (spec 2.4); they live under the person, the same place at every width.
// How to tell it works: spine.test.tsx (opens, Escape closes and gives focus back, a click outside closes, no state set
// during another component's render); e2e/spaces.mjs opens it at five widths and follows each item; agents.mjs,
// agents-in-rooms.mjs and home.mjs reach My agents through it (e2e/lib/me-menu.mjs).
// What makes it stale: a personal page being built (add it here, in the spec's order), or sign-out moving.
// A disclosure (button + group of links), not an ARIA menu: Tab and Enter work as on any links, with no arrow-key
// contract to keep.
import type { Me } from "@commons/shared";
import { useEffect, useId, useRef, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { useAuth } from "../auth";
import { Avatar } from "./Avatar";

/** `current`: ME > PROFILE is the page open (UX walk card #34, 2026-12-17): the button is lit as a spine entry is. */
export function MeMenu({ me, onNavigate, current = false }: { me: Me; onNavigate?: () => void; current?: boolean }) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const { logout } = useAuth();
  const nav = useNavigate();
  const wrap = useRef<HTMLDivElement>(null);
  const btn = useRef<HTMLButtonElement>(null);
  const id = useId();

  // Escape (caught before the drawer's own Escape, so the first press closes only the menu) and a press outside close
  // it. Handlers, never during a render.
  useEffect(() => {
    if (!open) return;
    const down = (e: PointerEvent) => { if (!wrap.current?.contains(e.target as Node)) setOpen(false); };
    const key = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopPropagation();
      setOpen(false);
      btn.current?.focus();
    };
    document.addEventListener("pointerdown", down);
    document.addEventListener("keydown", key, true);
    return () => {
      document.removeEventListener("pointerdown", down);
      document.removeEventListener("keydown", key, true);
    };
  }, [open]);

  const go = () => { setOpen(false); onNavigate?.(); };
  async function signOut() {
    if (busy) return;
    setBusy(true);
    try {
      await logout();
      nav("/signin");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="spine-foot" ref={wrap}>
      <button
        ref={btn}
        type="button"
        className="spine-me"
        aria-expanded={open}
        aria-controls={id}
        aria-current={current ? "page" : undefined}
        aria-label={`Me menu, ${me.displayName}`}
        onClick={() => setOpen((o) => !o)}
        data-tour="spine.me" // the first-time tour (2026-12-05, tour/tours.ts)
      >
        <Avatar name={me.displayName} isAgent={false} avatar={me.avatar ?? undefined} size={28} />
        <span className="spine-word pix" aria-hidden="true">ME</span>
      </button>
      {open && (
        <div id={id} className="me-menu" role="group" aria-label={`Me menu, ${me.displayName}`}>
          <p className="me-menu-name">{me.displayName}</p>
          <Link to="/profile" className="me-menu-item pix" data-item="profile" onClick={go}>PROFILE</Link>
          <Link to="/agents" className="me-menu-item pix" data-item="agents" onClick={go}>YOUR AGENTS</Link>
          <button type="button" className="me-menu-item pix" data-item="signout" onClick={() => void signOut()} disabled={busy}>
            {busy ? "…" : "SIGN OUT"}
          </button>
        </div>
      )}
    </div>
  );
}
