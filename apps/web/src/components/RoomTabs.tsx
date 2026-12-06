// What: the CHAT | BOARD | DOCS | POLLS switch in a room's header (PHASE3-SPEC B2b, D3; POLLS 2026-12-05). CHAT is
// /r/:roomId, BOARD is /r/:roomId/board (which opens the room's oldest live board, or offers to make one), DOCS is
// /r/:roomId/docs (the room's documents, D3), POLLS is /r/:roomId/polls (the room's polls: components/PollsView.tsx).
// Hidden in a DM (DMs have no boards, docs or polls) and in mock mode, as the spec says (api/phase3.ts projectTabsShown;
// the mock's boards, docs and polls are still there at their addresses).
// Why: links, not buttons, so the address says where you are, a reload keeps you there, and the switch works with
// the keyboard and a middle click like any link; aria-current marks the one you are on.
// How to tell it works: e2e/boards.mjs (two people switch to BOARD and see the same board), e2e/docs.mjs (DOCS),
// e2e/polls.mjs (POLLS). What makes it stale: a fifth view (the canvas, K2) joining the switch.
import { Link } from "react-router-dom";
import type { Room } from "@commons/shared";
import { api } from "../api/client";
import { projectTabsShown } from "../api/phase3";
import "./Board.css"; // the switch's own rules live with the board page's

export type RoomTab = "chat" | "board" | "docs" | "polls";

export function RoomTabs({ room, current }: { room: Pick<Room, "id" | "dm">; current: RoomTab }) {
  if (room.dm || !projectTabsShown(api)) return null;
  const tab = (to: string, label: string, on: boolean) => (
    <Link to={to} className={`room-tab pix${on ? " on" : ""}`} aria-current={on ? "page" : undefined}>{label}</Link>
  );
  return (
    <nav className="room-tabs" aria-label="Room view" data-tour="room.tabs" data-tour-name="CHAT, BOARD, DOCS, POLLS">{/* the first-time tour (2026-12-05) */}
      {tab(`/r/${room.id}`, "CHAT", current === "chat")}
      <span className="room-tab-sep" aria-hidden="true">|</span>
      {tab(`/r/${room.id}/board`, "BOARD", current === "board")}
      <span className="room-tab-sep" aria-hidden="true">|</span>
      {tab(`/r/${room.id}/docs`, "DOCS", current === "docs")}
      <span className="room-tab-sep" aria-hidden="true">|</span>
      {tab(`/r/${room.id}/polls`, "POLLS", current === "polls")}
    </nav>
  );
}
