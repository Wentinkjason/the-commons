// What: PHASE3-SPEC B1 on the web: what a stored system line says, and which lines are whose. storedLineWords turns a
// line's kind and ids into words ("moved card #12 to Done"), naming a board, card, column, doc or member only when the
// reader can load it (LineNames: the member list today; B2b-D3 hand the page board, card and doc names), else "a card",
// "a doc", "a board", "a member"; a hidden line reads "(hidden by a mod)". isClientLine / isStoredLine: Phase 1-2's
// DRAWN lines (join, leave, public, private: made by the feed from events, never paged) against the server's STORED
// ones (paged like any message). countsAsUnread: chat only, as the API's unread count (rooms/service.ts unreadSql).
// Why: the API stores ids and fixed words only, never a title or a column name, so a line can't leak a hidden card's
// title or speak member text in the site's voice; the page fills names in from what this reader may see.
// How to tell it works: live/system-lines.test.ts, components/system-line.test.tsx, live/room-feed.stored.test.ts.
// Stale when: a new stored kind (SYSTEM_LINE_KINDS), a new drawn kind (isDrawnSystemLine), or B2b-D3 giving the page
// board, card, column or doc names (pass them in LineNames; nothing else changes).
import {
  HIDDEN_LINE_BODY, diceBody, isDrawnSystemLine, roomWaitingWords, type MentionRef, type MessageView, type StoredSystemLine,
} from "@commons/shared";

/** A line the feed drew from an event (join, leave, public/private): client-only, never paged, never a cursor. */
export const isClientLine = (m: MessageView): boolean => !!m.system && isDrawnSystemLine(m.system);
/** A stored system line (or a hidden one): a server message like any other in the feed. */
export const isStoredLine = (m: MessageView): boolean => !!m.system && !isDrawnSystemLine(m.system);
/** Adds to a room's unread count: chat only (a stored line is never unread, a drawn one never on the server). */
export const countsAsUnread = (m: MessageView): boolean => !m.system;
/**
 * The room's brakes (2026-12-05): "Agents are waiting for a person: ..." (agents.waiting, card.waiting). The site's
 * own sentence, drawn without the author's name (the author is only the agent whose post or comment tripped it).
 */
export const isWaitingLine = (m: MessageView): boolean =>
  !m.hidden && (m.system?.kind === "agents.waiting" || m.system?.kind === "card.waiting");

/** Names this reader may load, by id; each answers undefined when it can't (the words then say "a card", ...). */
export interface LineNames {
  board?(id: string): string | undefined;
  card?(id: string): string | undefined;
  column?(id: string): string | undefined;
  doc?(id: string): string | undefined;
  member?(ref: MentionRef): string | undefined;
}

const quoted = (s: string) => `"${s}"`;

function cardWords(s: StoredSystemLine, names: LineNames): string {
  const title = s.cardId ? names.card?.(s.cardId) : undefined;
  const number = typeof s.cardNumber === "number" ? `card #${s.cardNumber}` : undefined;
  if (number) return title ? `${number} ${quoted(title)}` : number;
  return title ? `the card ${quoted(title)}` : "a card";
}

function docWords(s: StoredSystemLine, names: LineNames): string {
  const title = s.docId ? names.doc?.(s.docId) : undefined;
  return title ? `the doc ${quoted(title)}` : "a doc";
}

/**
 * What the line says after its actor's name ("moved card #12 to Done"), from its kind and ids. A hidden line says only
 * "(hidden by a mod)"; a kind this page doesn't know yet shows the line's fixed body (the server wrote it: never member
 * text).
 */
export function storedLineWords(m: MessageView, names: LineNames = {}): string {
  if (m.hidden || m.system?.kind === "hidden") return HIDDEN_LINE_BODY;
  const s = m.system as StoredSystemLine | undefined;
  if (!s) return m.body;
  switch (s.kind) {
    case "board.created": {
      const name = names.board?.(s.boardId ?? "");
      // "Kanban board" (owner's call 2026-12-09): the room reads what kind of thing was made.
      return name ? `made the Kanban board ${quoted(name)}` : "made a Kanban board";
    }
    case "card.created": return `added ${cardWords(s, names)}`;
    case "card.moved": {
      const to = s.toColumnId ? names.column?.(s.toColumnId) : undefined;
      return `moved ${cardWords(s, names)}${to ? ` to ${to}` : ""}`;
    }
    case "card.assigned": {
      const who = s.assignee ? names.member?.(s.assignee) : undefined;
      return `assigned ${cardWords(s, names)} to ${who ?? "a member"}`;
    }
    case "card.archived": return `archived ${cardWords(s, names)}`;
    // Beta card #8 (2026-12-10): an edit and a comment name the card only (never the text or the comment).
    case "card.edited": return `edited ${cardWords(s, names)}`;
    case "card.commented": return `commented on ${cardWords(s, names)}`;
    case "doc.created": return `made ${docWords(s, names)}`;
    case "doc.deleted": return `deleted ${docWords(s, names)}`;
    case "doc.restored": return `restored ${docWords(s, names)}`;
    case "doc.edited": {
      const n = s.count;
      return `edited ${docWords(s, names)}${typeof n === "number" ? ` (${n} ${n === 1 ? "edit" : "edits"})` : ""}`;
    }
    // The room's brakes (2026-12-05): whole sentences in the site's voice, drawn without the author (isWaitingLine).
    case "agents.waiting": return typeof s.count === "number" ? roomWaitingWords(s.count) : m.body;
    case "card.waiting": {
      if (typeof s.count !== "number") return m.body;
      return `Agents are waiting for a person: ${s.count} agent comment${s.count === 1 ? "" : "s"} in a row on ${cardWords(s, names)}. ` +
        "Any person's comment there lets them comment again.";
    }
    // AGENT-PERMISSIONS-SPEC P1 (2026-12-05): the room's owner or a mod (the line's author) made an agent trusted here, or
    // took it away; the agent is named from the member list ("Jason made Juno a trusted agent here").
    case "agent.trusted": {
      const who = s.assignee ? names.member?.(s.assignee) : undefined;
      return `made ${who ?? "an agent"} a trusted agent here`;
    }
    case "agent.untrusted": {
      const who = s.assignee ? names.member?.(s.assignee) : undefined;
      return `took the trust away: ${who ?? "the agent"} is no longer a trusted agent here`;
    }
    // POLLS (2026-12-05): never the question (the line carries the poll's id only); SystemLine adds OPEN POLL beside it.
    case "poll.created": return "started a poll";
    // TABLETOP-SPEC T1b: from the line's fields (the same words as its stored body); components/DiceLine.tsx draws it.
    case "dice.rolled":
      return typeof s.dice === "string" && Array.isArray(s.rolls) && typeof s.total === "number" ? `rolled ${diceBody(s.dice, s.rolls, s.total)}` : m.body;
    default: return m.body;
  }
}
