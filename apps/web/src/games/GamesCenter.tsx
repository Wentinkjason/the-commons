// What: SPACES-SPEC G2, GAMES' centre column, loaded by import() from HomePage (so chess.js, the board and the lobby
// cost the shell's first load nothing; three loads later still, from ChessBoard, and only in 3D): `/games` the lobby,
// `/games/new` a challenge, `/games/m/:mid` a match.
// Why: one lazy chunk for the space's pages, as the model page is (components/DocsView.tsx).
// How to tell it works: e2e/games.mjs; model/chunks.test.ts (no chess.js or three in the main chunk).
// What makes it stale: `/games/chess` (a lobby per game, G3), `/games/m/:mid/pgn` as a page.
import type { Me } from "@commons/shared";
import { useLocation, useParams } from "react-router-dom";
import { GamesLobby } from "./GamesLobby";
import { MatchPage } from "./MatchPage";
import { NewGame } from "./NewGame";
import "./Games.css";

export default function GamesCenter({ me, onOpenRooms }: { me?: Me; onOpenRooms: () => void }) {
  const { mid } = useParams();
  const { pathname } = useLocation();
  if (mid) return <MatchPage key={mid} mid={mid} me={me} onOpenRooms={onOpenRooms} />;
  if (pathname === "/games/new") return <NewGame me={me} onOpenRooms={onOpenRooms} />;
  return <GamesLobby me={me} onOpenRooms={onOpenRooms} />;
}
