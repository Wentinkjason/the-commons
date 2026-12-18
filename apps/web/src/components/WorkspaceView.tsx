// What: SPACES-SPEC S1 (1.3), `/workspace`, WORK's landing in the centre column: my rooms as a list (unread counts and
// PUBLIC marked), + NEW ROOM, BROWSE ROOMS, and my direct messages (DIRECT). The spine's WORK opens the last room this
// tab had open, else this page; the rail's WORK heading always comes here.
// Why: WORK is a space with an address of its own, so the spine always has somewhere true to go (no room yet, or the
// last one deleted or left), and a phone has a full-width list of rooms without opening the drawer.
// How to tell it works: e2e/spaces.mjs opens it from the spine at five widths and in mock mode; it fits with nothing
// scrolling sideways and every row 44 px tall.
// What makes it stale: rooms gaining a kind (TT1: tables never list here, SPACES-SPEC 2.3), or the room list's rows
// changing what they show (keep the two lists saying the same things).
// Beta card #42 (2026-12-17, UX walk 9/9): with no rooms the page shows the same empty state as Home with no rooms
// (EmptyState, the art registry's "empty-home" place: no new art), the way TABLETOP's landing shows "empty-tables";
// it used to be one bare line. e2e/spaces.mjs checks the picture is there.
import { badgeText, type Me, type RoomSummary } from "@commons/shared";
import { Link } from "react-router-dom";
import { EmptyState } from "../home/EmptyState";
import { DmList } from "./DmList";
import { NotificationBell } from "./NotificationBell";
import { NewRoom } from "./RoomList";
import { MenuButton } from "./Spine";

export function WorkspaceView({ rooms, me, onOpenRooms, onCreateRoom }: {
  rooms?: RoomSummary[];
  me?: Me;
  onOpenRooms: () => void;
  onCreateRoom: (name: string) => Promise<void>;
}) {
  const groups = rooms?.filter((r) => !r.dm) ?? [];
  const dms = rooms?.filter((r) => r.dm) ?? [];
  return (
    <section className="workspace" aria-label="Workspace">
      <header className="roomhead">
        <MenuButton onClick={onOpenRooms} />
        <span className="name pix">WORKSPACE</span>
        <span className="desc">Your rooms and direct messages.</span>
        <span className="head-spacer" />
        {me && <NotificationBell meId={me.id} />}
      </header>
      <div className="ws-body">
        <h2 className="pix ws-h">YOUR ROOMS</h2>
        {!rooms ? <p className="pix muted">LOADING…</p> : groups.length === 0 ? (
          <EmptyState place="empty-home" title="You're not in any rooms yet. Make one, or find a public one." titleClass="muted ws-empty" />
        ) : (
          <div className="ws-list">
            {groups.map((r) => (
              <Link
                key={r.id}
                to={`/r/${r.id}`}
                className={`ws-room${r.unread ? " unread" : ""}`}
                aria-label={`#${r.name}${r.visibility === "public" ? ", public" : ""}${r.unread ? `, ${r.unread} unread` : ""}`}
              >
                <span className="ws-room-name">#{r.name}</span>
                {r.visibility === "public" && <span className="vis-tag is-public pix" aria-hidden="true">PUBLIC</span>}
                {r.unread > 0 && <span className="badge pix" aria-hidden="true">{badgeText(r.unread)}</span>}
              </Link>
            ))}
          </div>
        )}
        <div className="ws-actions">
          <NewRoom onCreate={onCreateRoom} />
          <Link to="/browse" className="browse-link">
            <span aria-hidden="true">⌕</span>
            <span className="pix">BROWSE ROOMS</span>
          </Link>
        </div>
        <DmList dms={dms} />
      </div>
    </section>
  );
}
