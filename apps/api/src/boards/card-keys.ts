// What: the one place a card's position key is made (review fix 2026-12-03, PHASE3-SPEC B4a "Status"). placeCards
// gives the key (or keys) for cards going into a slot among a column's LIVE cards, and liveCardsOf is the one read of
// a column's order. Every writer of cards.position goes through placeCards: createCard, restoreCard and moveCard
// (boards/cards.ts) and the column delete that carries its cards to another column (boards/service.ts deleteColumn).
// Why: an outside review found two gaps. (1) Only the move checked POSITION_KEY_MAX; a create or a restore appended
// with keyBetween(last, null) and never looked, so a column filled by creates held longer and longer keys until some
// move rewrote them. (2) The 500 live cards cap did not bound a move's work: the move read every card of the target
// column, archived ones too, and a rewrite wrote them all, under the board lock; archived cards pile up with no cap.
// The rule now: an ARCHIVED CARD HOLDS NO PLACE. Its stored key means nothing (a restore puts it at the end of its
// column), so the order is read from live rows only, a rewrite writes live rows only, and an archived row may hold a
// key a live row also holds. Nothing reads an archived card's key for order: the board read and the web's cardsIn
// take live cards only, and the archived list pages by card number.
// How it works: the caller holds the board lock (boards/service.ts underBoardLock) and has already spent the write's
// rev (bumpRev). placeCards looks at the two keys either side of the slot and asks keysWithin (packages/shared
// position.ts) for the new keys. When that says no (a new key would pass POSITION_KEY_MAX, a neighbour is itself over
// it, or the neighbours are equal, out of order or not keys this code makes), every other live card of the column
// gets a fresh short key from keysSpread and the write's rev, in one UPDATE per 400 cards (updated_at is left alone:
// nothing a person sees changed), and `rewrote` comes back true. The caller writes the placed card's own row with the
// key returned, and after commit publishes board.reset so open boards read the other cards' new keys.
// An append (no slot, no `others`) costs one max() over the live rows; the whole live column is read only for a
// rewrite or when the caller needs the order (the move, to turn its hints into a slot).
// Known and left to the owner (PHASE3-SPEC B4a "Status", decision 8): a key is made from the column's live cards
// whether the caller can see them or not, and `position` is sent to every caller, so a limited-scope agent can read
// from its own create's key that a hidden card left the column's end, and from a rewrite's key how many live cards
// the column holds. Pinned by the last test of boards/card-keys.test.ts.
// How to tell it works: boards/card-keys.test.ts (300 creates, 300 create/archive/restore rounds, 400 archived cards
// beside 5 live ones, restore among live cards, the column delete), boards/card-moves.test.ts (the walk, the gap).
// What makes it stale: a second writer of cards.position that does not call placeCards; `position` no longer sent to
// agents whose scope is not `full` (the note above goes); a partial index on
// (column_id, position) for live rows (the reads here would use it: today they filter cards_column's rows); a change
// to POSITION_KEY_MAX or the key scheme.
import { and, asc, eq, isNull, max, ne, sql } from "drizzle-orm";
import { cards } from "../db/schema.js";
import type { Tx } from "../core/common.js";
import { keysSpread, keysWithin } from "../core/position.js";

/** A live card's id and key, as the order is read. */
export interface PlacedCard { id: string; position: string }

/** What placeCards decided: one key per card placed, in order, and whether the column's other live cards were rewritten. */
export interface Placement { keys: string[]; rewrote: boolean }

const liveIn = (columnId: string, except?: string) =>
  and(eq(cards.columnId, columnId), isNull(cards.archivedAt), except === undefined ? undefined : ne(cards.id, except));

/** A column's live cards in board order (position, then id), without `except` (the card being placed). */
export function liveCardsOf(tx: Tx, columnId: string, except?: string): Promise<PlacedCard[]> {
  return tx
    .select({ id: cards.id, position: cards.position })
    .from(cards)
    .where(liveIn(columnId, except))
    .orderBy(asc(cards.position), asc(cards.id));
}

/** The live cards named get their new keys and the write's rev, one statement per 400 cards. Archived rows never match. */
async function rewriteKeys(tx: Tx, rows: PlacedCard[], rev: number): Promise<void> {
  for (let i = 0; i < rows.length; i += 400) {
    const chunk = rows.slice(i, i + 400);
    const values = sql.join(chunk.map((r) => sql`(${r.id}::uuid, ${r.position}::text)`), sql`, `);
    await tx.execute(sql`
      update cards set position = v.position, rev = ${rev}
      from (values ${values}) as v(id, position)
      where cards.id = v.id and cards.archived_at is null`);
  }
}

/**
 * Keys for `count` cards (1 by default) going, in a row, in front of the live card at index `slot` of the column's
 * other live cards (no slot: the end). `cardId` is the card being placed when it already has a row (a move, a
 * restore): it is left out of the others. `others` is that list when the caller has read it already (liveCardsOf, in
 * this transaction). `rev` is the board rev this write spent: a rewrite stamps it on every card it touches.
 * The caller writes the placed cards' own rows; this writes the others, and only when `rewrote` is true.
 */
export async function placeCards(
  tx: Tx, p: { columnId: string; rev: number; cardId?: string; count?: number; slot?: number; others?: PlacedCard[] },
): Promise<Placement> {
  const count = p.count ?? 1;
  let others = p.others;
  let lo: string | null;
  let hi: string | null = null;
  if (others === undefined && p.slot === undefined) {
    // An append: the last live key is all it needs.
    const [{ last }] = await tx.select({ last: max(cards.position) }).from(cards).where(liveIn(p.columnId, p.cardId));
    lo = last ?? null;
  } else {
    others ??= await liveCardsOf(tx, p.columnId, p.cardId);
    const at = Math.min(p.slot ?? others.length, others.length);
    lo = others[at - 1]?.position ?? null;
    hi = others[at]?.position ?? null;
  }
  const fit = keysWithin(lo, hi, count);
  if (fit) return { keys: fit, rewrote: false };
  others ??= await liveCardsOf(tx, p.columnId, p.cardId);
  const at = Math.min(p.slot ?? others.length, others.length);
  const fresh = keysSpread(others.length + count);
  await rewriteKeys(tx, others.map((o, i) => ({ id: o.id, position: fresh[i < at ? i : i + count] })), p.rev);
  return { keys: fresh.slice(at, at + count), rewrote: true };
}
