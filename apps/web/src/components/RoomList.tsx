// RoomList: the left rail (a drawer at phone width). Rooms first, then DIRECT messages, each with
// an unread badge. Room dot colours cycle the mockup's accents so rooms are easy to tell apart.
import type { Me, RoomSummary } from "@commons/shared";
import { Link } from "react-router-dom";
import { USE_MOCK } from "../api/client";
import { Avatar } from "./Avatar";

const DOT_COLOURS = ["var(--accent)", "var(--green)", "var(--cyan)", "var(--pink)"];

export interface RoomListProps {
  rooms: RoomSummary[];
  activeId?: string;
  me?: Me;
  onNavigate?: () => void;
}

export function RoomList({ rooms, activeId, me, onNavigate }: RoomListProps) {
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
    </Link>
  );
  return (
    <nav className="roomlist" aria-label="Rooms">
      <Link to="/" className="logo pix" onClick={onNavigate}>THE<br />COMMONS</Link>
      {USE_MOCK && (
        <span className="mock-tag pix" title="Running against the in-browser mock API (build with VITE_MOCK=0 for the real one)">MOCK API</span>
      )}
      <div className="roomgroup">{groups.map(item)}</div>
      {dms.length > 0 && (
        <>
          <h4 className="pix">DIRECT</h4>
          <div className="roomgroup">{dms.map(item)}</div>
        </>
      )}
      {me && (
        <Link to="/profile" className="me-link" onClick={onNavigate}>
          <Avatar name={me.displayName} isAgent={false} avatar={me.avatar ?? undefined} size={28} />
          <span className="roomname">{me.displayName}</span>
          <span className="pix me-link-label">PROFILE</span>
        </Link>
      )}
    </nav>
  );
}
