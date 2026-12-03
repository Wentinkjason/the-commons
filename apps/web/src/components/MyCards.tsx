// What: "My cards" on a room's board page (PHASE3-SPEC B5): the cards in this room that are assigned to me, newest
// change first, each a link to the card's address with its number, its title and the board it is on. It is the panel
// the MY CARDS button in the board bar opens (components/BoardView.tsx).
// Why: a room can hold twenty boards; "what is mine here" should be one click, not a walk through each of them.
// How it stays right: it asks the API (GET /cards/mine?roomId=) when opened and again whenever a card event arrives for
// the room (an assignment, an archive or a move changes the list or its order) and after the socket reconnects, so
// another person assigning me shows here without a reload. The API leaves out archived cards and archived boards.
// Titles and board names are rendered as text, never HTML.
// How to tell it works: live/assignees.test.ts (the row's words), e2e/assignees.mjs (my card appears here when someone
// assigns me, and leaves when I am taken off it).
// What makes it stale: a "my cards in every room" page (the API answers that without roomId), due dates.
import { useCallback, useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import type { BoardSummary, CardSummary } from "@commons/shared";
import { api } from "../api/client";
import { myCardWords } from "../live/assignees";

export function MyCards({ roomId, boards }: { roomId: string; boards: readonly BoardSummary[] | undefined }) {
  const [cards, setCards] = useState<CardSummary[]>();
  const [error, setError] = useState<string>();
  const asked = useRef(0);

  const load = useCallback(() => {
    const mine = ++asked.current;
    api.myCards(roomId).then(
      (list) => { if (asked.current === mine) { setCards(list); setError(undefined); } },
      (e) => { if (asked.current === mine) setError(e instanceof Error && e.message ? e.message : "That didn't work. Try again."); },
    );
  }, [roomId]);

  useEffect(() => { setCards(undefined); load(); }, [load]);
  useEffect(() => api.subscribe([roomId], (ev) => {
    if (ev.roomId === roomId && (ev.event.startsWith("card.") || ev.event === "board.updated" || ev.event === "board.reset")) load();
  }), [roomId, load]);
  useEffect(() => api.onReconnect(load), [load]);

  return (
    <section className="my-cards" aria-label="My cards">
      <h3 className="my-cards-head pix">MY CARDS IN THIS ROOM</h3>
      {error && !cards ? (
        <p className="board-error" role="alert">{error}</p>
      ) : !cards ? (
        <p className="pix muted my-cards-note">LOADING…</p>
      ) : cards.length === 0 ? (
        <p className="muted my-cards-note">No cards in this room are assigned to you.</p>
      ) : (
        <ol className="my-cards-list">
          {cards.map((c) => {
            const words = myCardWords(c, boards);
            return (
              <li key={c.id}>
                <Link className="my-card" to={`/r/${roomId}/card/${c.id}`} aria-label={`My card ${c.number}: ${c.title}`}>
                  <span className="card-num pix">#{c.number}</span> <span className="my-card-title">{c.title}</span>
                  {words.board && <span className="my-card-board muted small"> {words.board}</span>}
                </Link>
              </li>
            );
          })}
        </ol>
      )}
    </section>
  );
}
