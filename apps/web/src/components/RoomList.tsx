// RoomList: the left rail (a drawer at phone width). Rooms first, then DIRECT messages, each with
// an unread badge. Room dot colours cycle the mockup's accents so rooms are easy to tell apart.
// "+ NEW ROOM" opens a one-field form (POST /rooms, private). WHY: on the real API a fresh account had no
// way to get a first room (the mock seeds rooms, so the gap only showed with VITE_MOCK=0).
// Public rooms (2026-12-02): BROWSE ROOMS under it opens /browse (the public rooms, JOIN / OPEN; BrowseRooms.tsx).
// Home page (2026-12-02): ⌂ HOME under BROWSE ROOMS goes back to "/" (home/HomeLink.tsx).
// Closed beta gate (2026-12-02): "Something wrong?" at the foot of the rail (ReportProblem.tsx).
// SPACES-SPEC S1 (2026-12-03): this is WORK's list now, beside the spine (Spine.tsx). The logo became the spine's mark;
// the rail's head is WORK, a link to /workspace (WORK's landing); PROFILE and My agents moved to the spine's me menu
// (MeMenu.tsx). NewRoom is exported for /workspace (WorkspaceView.tsx).
// The first-time tour (2026-12-05): + NEW ROOM and BROWSE ROOMS carry the home tour's marks (tour/tours.ts).
import { ROOM_NAME_MAX, type Me, type RoomSummary } from "@commons/shared";
import { useState, type FormEvent } from "react";
import { Link, useLocation } from "react-router-dom";
import { USE_MOCK } from "../api/client";
import { DmList } from "./DmList";
import "./PublicRooms.css";
import { HomeLink } from "../home/HomeLink";
import { ReportProblem } from "./ReportProblem";
// UPLOADS-SPEC F1f part 2 (2026-12-03): a room (or DM) with pictures still going reads "2 pictures uploading" under its
// name, from the app's one upload queue, so leaving a room mid-upload shows it carrying on.
import { UploadingLine } from "./AttachTray";
import { slowDownOr } from "./block-words";

const DOT_COLOURS = ["var(--accent)", "var(--green)", "var(--cyan)", "var(--pink)"];

export interface RoomListProps {
  rooms: RoomSummary[];
  activeId?: string;
  me?: Me;
  onNavigate?: () => void;
  /** Create a private room with this name; the parent adds it to the list and opens it. */
  onCreateRoom?: (name: string) => Promise<void>;
  /** Public rooms: the browse page is open (its entry is highlighted). */
  browsing?: boolean;
}

/** The API's sentence for a blank name (rooms/service.ts ROOM_NAME_EMPTY): said before the request (run 3, UX 51). */
export const EMPTY_ROOM_NAME = "Room name can't be empty.";

export function NewRoom({ onCreate }: { onCreate: (name: string) => Promise<void> }) {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  if (!open) {
    return <button type="button" className="newroom-btn pix" onClick={() => setOpen(true)} data-tour="home.newroom">+ NEW ROOM</button>;
  }
  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!name.trim()) { setError(EMPTY_ROOM_NAME); return; }
    setBusy(true);
    setError(undefined);
    try {
      await onCreate(name.trim());
      setName("");
      setOpen(false);
    } catch (err) {
      setError(slowDownOr(err, "Couldn't create the room.")); // refusals ticket (2026-12-05): a bare "Slow down" says how long
    } finally {
      setBusy(false);
    }
  }
  return (
    <form className="newroom" onSubmit={submit} noValidate>
      <input aria-label="Room name" placeholder="room name" value={name} maxLength={ROOM_NAME_MAX} autoFocus
        onChange={(e) => { setName(e.target.value); setError(undefined); }} onKeyDown={(e) => { if (e.key === "Escape") setOpen(false); }} />
      <div className="row">
        <button className="send pix" type="submit" disabled={busy}>{busy ? "…" : "CREATE"}</button>
        <button className="iconbtn" type="button" onClick={() => setOpen(false)} aria-label="Cancel">✕</button>
      </div>
      {error && <div className="compose-error" role="alert">{error}</div>}
    </form>
  );
}

export function RoomList({ rooms, activeId, me, onNavigate, onCreateRoom, browsing }: RoomListProps) {
  const atWorkspace = useLocation().pathname === "/workspace";
  const groups = rooms.filter((r) => !r.dm);
  const dms = rooms.filter((r) => r.dm);
  const item = (r: RoomSummary, i: number) => (
    <Link
      key={r.id}
      to={`/r/${r.id}`}
      className={`roomlink${r.id === activeId ? " on" : ""}${r.unread ? " unread" : ""}`}
      aria-current={r.id === activeId ? "page" : undefined}
      onClick={onNavigate}
    >
      {!r.dm && <span className="dot" style={{ background: DOT_COLOURS[i % DOT_COLOURS.length] }} />}
      <span className="roomname">{r.name}</span>
      {r.unread > 0 && (
        <span className="badge pix" aria-label={`${r.unread} unread`}>{r.unread > 99 ? "99+" : r.unread}</span>
      )}
      <UploadingLine roomId={r.id} />
    </Link>
  );
  return (
    <nav className="roomlist" aria-label="Rooms">
      <Link to="/workspace" className={`rail-head pix${atWorkspace ? " on" : ""}`} aria-current={atWorkspace ? "page" : undefined} aria-label="Workspace: all my rooms" onClick={onNavigate}>WORKSPACE</Link>
      {USE_MOCK && (
        <span className="mock-tag pix" title="Running against the in-browser mock API (build with VITE_MOCK=0 for the real one)">MOCK API</span>
      )}
      <div className="roomgroup">{groups.map(item)}</div>
      {onCreateRoom && <NewRoom onCreate={onCreateRoom} />}
      <Link to="/browse" className={`browse-link${browsing ? " on" : ""}`} aria-current={browsing ? "page" : undefined} onClick={onNavigate}
        data-tour="home.browse" data-tour-name="BROWSE ROOMS">
        <span aria-hidden="true">⌕</span>
        <span className="pix">BROWSE ROOMS</span>
      </Link>
      <HomeLink onNavigate={onNavigate} />{/* Home page (2026-12-02) */}
      <DmList dms={dms} activeId={activeId} onNavigate={onNavigate} />{/* S4 */}
      {me && <div className="rail-foot"><ReportProblem /></div>}{/* closed beta gate (2026-12-02): the rail footer's "Something wrong?" */}
    </nav>
  );
}
