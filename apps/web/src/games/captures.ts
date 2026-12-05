// What: what a player's captured row on the match page shows (Jason, TG 37198, 2026-12-04: "there's really no way to
// know who's winning at a glance"): the pieces they have taken, grouped by kind, biggest first (a queen, then rooks,
// bishops, knights, pawns), drawn in the other side's colours; "+5" when they lead in material; and the same in words for
// a screen reader ("Taken: a queen and 2 pawns. Ahead by 9."). The arithmetic is packages/shared material.ts (materialOf,
// the helper the API's board.text uses), read from the match's position.
// Why: MatchPage's PlayerLine draws it under each name; kept here so the words and the grouping are tested without a page.
// How to tell it works: games/captures.test.ts; e2e/games.mjs step 6c (the row and "+9" after Nxh4 at 1440 and 390).
// What makes it stale: the shared Material shape, a third side (hangman has no material), the words owners hear.
import { CAPTURE_ORDER, type CapturedPiece, type Material, type MaterialSideName } from "@commons/shared";
import { PIECE_NAMES } from "./pieces";

export interface CaptureGroup { kind: CapturedPiece; count: number }

export interface PlayerCaptures {
  /** The other side's pieces this player has taken, one group per kind, biggest first; empty when none. */
  groups: CaptureGroup[];
  /** The colour the taken pieces are drawn in (the other side's). */
  side: MaterialSideName;
  /** Points ahead in material, when this player leads; 0 otherwise. */
  lead: number;
  /** The row in words: "Taken: a queen and 2 pawns. Ahead by 9." ("Nothing taken yet." with no captures and no lead). */
  words: string;
}

const other = (s: MaterialSideName): MaterialSideName => (s === "white" ? "black" : "white");

function groupWords(g: CaptureGroup): string {
  const name = PIECE_NAMES[g.kind];
  return g.count === 1 ? `a ${name}` : `${g.count} ${name}s`;
}

/** "a", "a and b", "a, b and c". */
function andList(parts: string[]): string {
  if (parts.length <= 1) return parts.join("");
  return `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}`;
}

/** What `role`'s captured row shows, from the position's material. */
export function capturesOf(material: Material, role: MaterialSideName): PlayerCaptures {
  const taken = material[role].captured;
  const groups = CAPTURE_ORDER.map((kind) => ({ kind, count: taken.filter((k) => k === kind).length })).filter((g) => g.count > 0);
  const lead = material.lead?.side === role ? material.lead.points : 0;
  const said = [groups.length ? `Taken: ${andList(groups.map(groupWords))}.` : "", lead ? `Ahead by ${lead}.` : ""].filter(Boolean).join(" ");
  return { groups, side: other(role), lead, words: said || "Nothing taken yet." };
}
