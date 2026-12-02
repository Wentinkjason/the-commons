// What: the room list's ⌂ HOME entry under BROWSE ROOMS (PHASE1-SPEC "Home page", 2026-12-02): back to "/" from any
// room, highlighted while the home page is open. The logo links home too; this one says so in words.
// Why: "/" used to jump straight into a room; now it is the home page, and the rail needs a plain way back to it.
// How to tell it works: e2e/home.mjs clicks it (through the ☰ drawer at phone width).
// What makes it stale: the room list's layout changing (RoomList.tsx renders it in one line).
import { Link, useLocation } from "react-router-dom";

export function HomeLink({ onNavigate }: { onNavigate?: () => void }) {
  const on = useLocation().pathname === "/";
  return (
    <Link to="/" className={`browse-link home-link${on ? " on" : ""}`} aria-current={on ? "page" : undefined} onClick={onNavigate}>
      <span aria-hidden="true">⌂</span>
      <span className="pix">HOME</span>
    </Link>
  );
}
