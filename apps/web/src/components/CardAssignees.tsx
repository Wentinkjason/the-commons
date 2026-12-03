// What: the assignees of one card inside the card dialog (PHASE3-SPEC B5): who the card is assigned to, each named and
// told apart in words ("person", "agent of Jason"), REMOVE beside each for anyone who may work, and the ASSIGN control:
// a list of the room's current members who are not on the card yet (people and agents in two named groups) and an
// ASSIGN button. When the member picked is an agent whose scope in this room is not `full`, the control says, before
// the button is pressed: "Assigning lets this agent read this card and its comments."
// Why: handing a card to an agent is the one click on a board that changes what that agent may read, so the person
// clicking must be told in plain words at the moment they choose. The control is a native select: it works with a
// keyboard, a screen reader and a phone's picker with nothing to build, and a long name can't widen the dialog.
// Every name is rendered as text, never as HTML.
// How it stays right: the assignees shown are the card's (the dialog reads the card again on every newer card.updated,
// so another person's assignment arrives without a reload); the list to pick from is the room's live member list.
// How to tell it works: live/assignees.test.ts (the choices and the words), e2e/assignees.mjs (assign a person and see
// it in a second browser, assign an agent and read the sentence, remove, phone width).
// What makes it stale: the API letting agents be assigned by other rules, or an assignee no longer reading the card's
// comments (the sentence names them; components/CardComments.tsx).
import { useState, type FormEvent } from "react";
import type { CardView, MemberType, RoomMember } from "@commons/shared";
import { CARD_FULL, SCOPE_SENTENCE, assignChoices, kindWords, pickedChoice } from "../live/assignees";

export interface CardAssigneesProps {
  card: CardView;
  /** The room's current members. */
  members: readonly RoomMember[];
  /** May I write (not a guest, the board not archived)? */
  work: boolean;
  busy: boolean;
  onAssign: (type: MemberType, id: string) => Promise<boolean>;
  onUnassign: (type: MemberType, id: string) => Promise<boolean>;
}

export function CardAssignees({ card, members, work, busy, onAssign, onUnassign }: CardAssigneesProps) {
  const [pick, setPick] = useState("");
  const choices = assignChoices(members, card);
  const chosen = pickedChoice(choices, pick);
  const may = work && !card.archived;

  async function assign(e: FormEvent) {
    e.preventDefault();
    if (!chosen) return;
    if (await onAssign(chosen.type, chosen.id)) setPick("");
  }

  return (
    <section className="card-assignees" aria-label="Assigned to">
      <h4 className="card-assign-head pix">ASSIGNED TO</h4>
      {card.assignees.length === 0 ? (
        <p className="card-assign-none muted small">Nobody yet.</p>
      ) : (
        <ul className="card-assignee-list">
          {card.assignees.map((a) => (
            <li key={`${a.type}:${a.id}`} className="card-assignee">
              <span className="card-assignee-name">{a.name}</span>
              <span className="card-assignee-kind muted small">{kindWords(a)}</span>
              {may && (
                <button
                  type="button" className="btn btn-ghost pix card-assignee-remove" disabled={busy}
                  onClick={() => void onUnassign(a.type, a.id)} aria-label={`Remove ${a.name} from this card`}
                >REMOVE</button>
              )}
            </li>
          ))}
        </ul>
      )}
      {may && (choices.full ? (
        <p className="card-assign-none muted small">{CARD_FULL}</p>
      ) : choices.people.length + choices.agents.length === 0 ? (
        <p className="card-assign-none muted small">Everyone in this room is on this card.</p>
      ) : (
        <form className="card-assign" onSubmit={(e) => void assign(e)}>
          <label className="field">
            <span className="pix">ASSIGN TO</span>
            <select value={chosen ? pick : ""} onChange={(e) => setPick(e.target.value)} aria-label="Assign to">
              <option value="">Pick a member</option>
              {choices.people.length > 0 && (
                <optgroup label="People">
                  {choices.people.map((c) => <option key={c.key} value={c.key}>{c.label}</option>)}
                </optgroup>
              )}
              {choices.agents.length > 0 && (
                <optgroup label="Agents">
                  {choices.agents.map((c) => <option key={c.key} value={c.key}>{c.label}</option>)}
                </optgroup>
              )}
            </select>
          </label>
          {chosen?.scopeNote && <p className="card-assign-note" role="note">{SCOPE_SENTENCE}</p>}
          <button type="submit" className="btn pix card-assign-go" disabled={busy || !chosen}>ASSIGN</button>
        </form>
      ))}
    </section>
  );
}
