// What: SPACES-SPEC TT1 (1.2, 2.2 "The TABLETOP list"), TABLES' list in the rail (and in the phone's ☰ drawer beside the
// spine): the TABLETOP heading (to `/tabletop`), YOUR TABLES (the table rooms I'm in, each to its `/tabletop/<tid>`,
// with its unread count), + START A TABLE (one field, a private table; the parent makes it and opens it), PUBLIC TABLES
// (to `/tabletop`, where they are listed with JOIN), HOME, and "Something wrong?" at the foot as in WORK's list.
// Why: the owner wants play in its own space, not in the workspace (TG 36902/36904); this is that space's list, and the
// only list a table room ever appears in.
// How to tell it works: e2e/tabletop.mjs (a table made here shows here and never in WORK's list); tabletop-rules.test.ts.
// What makes it stale: T2a/T2b (YOUR TURN above YOUR TABLES; the turn word on a row), owner decisions on public tables.
import { ROOM_NAME_MAX, badgeText, roomsOfKind, tableHref, type Me, type RoomSummary } from "@commons/shared";
import { useState, type FormEvent } from "react";
import { Link, useLocation } from "react-router-dom";
import { USE_MOCK } from "../api/client";
import { HomeLink } from "../home/HomeLink";
import { ReportProblem } from "./ReportProblem";
import "./Tabletop.css";

/** The blank-name sentence, said before the request (the API's TABLE_NAME_PROBLEM is the same words). */
export const EMPTY_TABLE_NAME = "Name the table (1 to 80 characters).";

/** + START A TABLE: one field. `withVisibility` adds the PUBLIC choice (the centre's form; the rail's is private). */
export function StartTable({ onStart, withVisibility = false, startOpen = false }: {
  onStart: (name: string, visibility: "private" | "public") => Promise<void>;
  withVisibility?: boolean;
  startOpen?: boolean;
}) {
  const [open, setOpen] = useState(startOpen);
  const [name, setName] = useState("");
  const [pub, setPub] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  if (!open) {
    return <button type="button" className="newroom-btn pix" onClick={() => setOpen(true)}>+ START A TABLE</button>;
  }
  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!name.trim()) { setError(EMPTY_TABLE_NAME); return; }
    setBusy(true);
    setError(undefined);
    try {
      await onStart(name.trim(), pub ? "public" : "private");
      setName("");
      setPub(false);
      if (!startOpen) setOpen(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't start the table.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <form className="newroom start-table" onSubmit={submit} noValidate aria-label="Start a table">
      <input aria-label="Table name" placeholder="table name" value={name} maxLength={ROOM_NAME_MAX} autoFocus={!startOpen}
        onChange={(e) => { setName(e.target.value); setError(undefined); }} onKeyDown={(e) => { if (e.key === "Escape" && !startOpen) setOpen(false); }} />
      {withVisibility && (
        <label className="tt-public">
          <input type="checkbox" checked={pub} onChange={(e) => setPub(e.target.checked)} />
          <span>Public: anyone signed in can find it under PUBLIC TABLES and join.</span>
        </label>
      )}
      <div className="row">
        <button className="send pix" type="submit" disabled={busy}>{busy ? "…" : "START"}</button>
        {!startOpen && <button className="iconbtn" type="button" onClick={() => setOpen(false)} aria-label="Cancel">✕</button>}
      </div>
      {error && <div className="compose-error" role="alert">{error}</div>}
    </form>
  );
}

export function TablesList({ rooms, activeId, me, onNavigate, onStart }: {
  /** The shell's rooms; only its table rooms are listed (roomsOfKind). */
  rooms: RoomSummary[];
  activeId?: string;
  me?: Me;
  onNavigate?: () => void;
  onStart?: (name: string, visibility: "private" | "public") => Promise<void>;
}) {
  const atLanding = useLocation().pathname === "/tabletop";
  const tables = roomsOfKind(rooms, "table");
  return (
    <nav className="roomlist tables-list" aria-label="Tables">
      <Link to="/tabletop" className={`rail-head pix${atLanding ? " on" : ""}`} aria-current={atLanding ? "page" : undefined} aria-label="Tabletop: all my tables" onClick={onNavigate}>TABLETOP</Link>
      {USE_MOCK && (
        <span className="mock-tag pix" title="Running against the in-browser mock API (build with VITE_MOCK=0 for the real one)">MOCK API</span>
      )}
      <h4 className="pix">YOUR TABLES</h4>
      <div className="roomgroup">
        {tables.length === 0 && <span className="muted small tt-none">No tables yet.</span>}
        {tables.map((r) => {
          const href = tableHref(r) ?? "/tabletop";
          return (
            <Link
              key={r.id}
              to={href}
              className={`roomlink${r.id === activeId ? " on" : ""}${r.unread ? " unread" : ""}`}
              aria-current={r.id === activeId ? "page" : undefined}
              onClick={onNavigate}
            >
              <span className="tt-die" aria-hidden="true">◆</span>
              <span className="roomname">{r.name}</span>
              {r.unread > 0 && <span className="badge pix" aria-label={`${r.unread} unread`}>{badgeText(r.unread)}</span>}
            </Link>
          );
        })}
      </div>
      {onStart && <StartTable onStart={onStart} />}
      <Link to="/tabletop" className="browse-link" onClick={onNavigate}>
        <span aria-hidden="true">⌕</span>
        <span className="pix">PUBLIC TABLES</span>
      </Link>
      <HomeLink onNavigate={onNavigate} />
      {me && <div className="rail-foot"><ReportProblem /></div>}
    </nav>
  );
}
