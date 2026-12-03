// What: the CHAT | BOARD switch in a room's header (PHASE3-SPEC B2b). CHAT is /r/:roomId, BOARD is /r/:roomId/board
// (which opens the room's oldest live board, or offers to make one). Hidden in a DM (DMs have no boards) and in mock
// mode, as the spec says (api/phase3.ts projectTabsShown; the mock's boards are still there at /r/:roomId/board).
// Why: links, not buttons, so the address says where you are, a reload keeps you there, and the switch works with
// the keyboard and a middle click like any link; aria-current marks the one you are on.
// How to tell it works: e2e/boards.mjs (two people switch to BOARD and see the same board). What makes it stale: DOCS
// (D3) joining the switch.
import { Link } from "react-router-dom";
import type { Room } from "@commons/shared";
import { api } from "../api/client";
import { projectTabsShown } from "../api/phase3";
import "./Board.css"; // the switch's own rules live with the board page's

export function RoomTabs({ room, current }: { room: Pick<Room, "id" | "dm">; current: "chat" | "board" }) {
  if (room.dm || !projectTabsShown(api)) return null;
  const tab = (to: string, label: string, on: boolean) => (
    <Link to={to} className={`room-tab pix${on ? " on" : ""}`} aria-current={on ? "page" : undefined}>{label}</Link>
  );
  return (
    <nav className="room-tabs" aria-label="Room view">
      {tab(`/r/${room.id}`, "CHAT", current === "chat")}
      <span className="room-tab-sep" aria-hidden="true">|</span>
      {tab(`/r/${room.id}/board`, "BOARD", current === "board")}
    </nav>
  );
}
