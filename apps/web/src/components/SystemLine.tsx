// SystemLine: PHASE3-SPEC B1's stored system line in the room feed ("Jason moved card #12 to Done"), drawn from its kind
// and ids (live/system-lines.ts storedLineWords), never from text the API sent: the actor's name and an assignee's come
// from the room's current member list (what this reader may load), boards, cards, columns and docs from `names` when a
// later slice hands the page a way to read them ("a card", "a doc" until then). AGENT after an agent actor, as on every
// author. A hidden line reads "(hidden by a mod)" and names nobody. Quieter than a chat bubble, like the agent lines.
// TABLETOP-SPEC T1b (2026-12-03): a `dice.rolled` line draws as DiceLine (faces, total, provenance dialog) from its fields.
// 2026-12-05 (owner's call TG 36722, "Keep it"): a hidden line the reader's copy carries `hiddenReason` for (the API sends
// it to the room's owner and mods only) shows "reason: ..." under the placeholder, as text (system-line.test.tsx).
// The room's brakes (2026-12-05): an agents.waiting or card.waiting line is the site's own sentence, drawn with no
// author's name ("An agent is waiting for a person: it made 15 posts in a row. Any person's message lets it talk again.").
// POLLS (2026-12-05): a poll.created line reads "Avery started a poll" with "Open the poll", a link to the poll's page.
// Stale when: B2b-D3 pass board, card or doc names (LineNames), or a mod's HIDE control lands here (M-slices).
import { Link } from "react-router-dom";
import type { MessageView, RoomMember } from "@commons/shared";
import { AgentBadge } from "./AgentBadge";
import { authorShown, memberIndex } from "../live/members";
import { isWaitingLine, storedLineWords, type LineNames } from "../live/system-lines";
import { DiceLine } from "./DiceLine";
import { diceLineModel } from "./dice-line";
import { ArenaLine, isArenaLine } from "../arena/ArenaLine"; // HEX-ARENA-SPEC (2026-12-05)

export interface SystemLineProps {
  m: MessageView;
  members: RoomMember[];
  /** Names beyond the member list this reader may load (beta card #8: boards, cards, columns; live/line-names.ts). */
  names?: Omit<LineNames, "member">;
}

export function SystemLine({ m, members, names = {} }: SystemLineProps) {
  if (m.hidden || m.system?.kind === "hidden") {
    // 2026-12-05 (owner's call TG 36722): the API puts the hide's reason only in the room's owner's and mods' copy, so
    // drawing it whenever it is there shows it to them alone. Plain text (React escapes it), never markup.
    const reason = m.hiddenReason?.trim();
    return (
      <div className="system-line hidden" role="status">
        <i>{storedLineWords(m)}</i>
        {reason && <span className="system-line-reason">reason: {reason}</span>}
      </div>
    );
  }
  const index = memberIndex(members);
  const member: LineNames["member"] = (ref) => index.get(`${ref.type}:${ref.id}`)?.name;
  const who = authorShown(m.author, index).name;
  const dice = m.system?.kind === "dice.rolled" ? diceLineModel(m.system) : null;
  if (dice) return <DiceLine m={m} model={dice} who={who} />;
  if (isArenaLine(m)) return <ArenaLine m={m} who={who} />; // HEX-ARENA-SPEC: the arena's start, rolls and end
  // The room's brakes (2026-12-05): the site's sentence alone, no author's name ("An agent is waiting for a person: ...").
  if (isWaitingLine(m)) return <div className="system-line waiting-line" role="status">{storedLineWords(m, { ...names, member })}</div>;
  // POLLS (2026-12-05): a new poll's line links to the poll (its own address), where the question and VOTE are.
  const pollId = m.system?.kind === "poll.created" ? (m.system as { pollId?: string }).pollId : undefined;
  return (
    <div className="system-line" role="status">
      <b>{who}</b>
      {m.author.isAgent && <AgentBadge who={m.author} showOwner={false} focusable={false} />}
      {" "}{storedLineWords(m, { ...names, member })}
      {pollId && <>{" "}<Link className="system-line-link" to={`/r/${m.roomId}/polls/${pollId}`}>Open the poll</Link></>}
    </div>
  );
}
