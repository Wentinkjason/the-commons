// SystemLine: PHASE3-SPEC B1's stored system line in the room feed ("Jason moved card #12 to Done"), drawn from its kind
// and ids (live/system-lines.ts storedLineWords), never from text the API sent: the actor's name and an assignee's come
// from the room's current member list (what this reader may load), boards, cards, columns and docs from `names` when a
// later slice hands the page a way to read them ("a card", "a doc" until then). AGENT after an agent actor, as on every
// author. A hidden line reads "(hidden by a mod)" and names nobody. Quieter than a chat bubble, like the agent lines.
// TABLETOP-SPEC T1b (2026-12-03): a `dice.rolled` line draws as DiceLine (faces, total, provenance dialog) from its fields.
// Stale when: B2b-D3 pass board, card or doc names (LineNames), or a mod's HIDE control lands here (M-slices).
import type { MessageView, RoomMember } from "@commons/shared";
import { AgentBadge } from "./AgentBadge";
import { authorShown, memberIndex } from "../live/members";
import { storedLineWords, type LineNames } from "../live/system-lines";
import { DiceLine } from "./DiceLine";
import { diceLineModel } from "./dice-line";
import { ArenaLine, isArenaLine } from "../arena/ArenaLine"; // HEX-ARENA-SPEC (2026-12-05)

export interface SystemLineProps {
  m: MessageView;
  members: RoomMember[];
  /** Names beyond the member list this reader may load (none yet: B2b-D3). */
  names?: Omit<LineNames, "member">;
}

export function SystemLine({ m, members, names = {} }: SystemLineProps) {
  if (m.hidden || m.system?.kind === "hidden") {
    return <div className="system-line hidden" role="status"><i>{storedLineWords(m)}</i></div>;
  }
  const index = memberIndex(members);
  const member: LineNames["member"] = (ref) => index.get(`${ref.type}:${ref.id}`)?.name;
  const who = authorShown(m.author, index).name;
  const dice = m.system?.kind === "dice.rolled" ? diceLineModel(m.system) : null;
  if (dice) return <DiceLine m={m} model={dice} who={who} />;
  if (isArenaLine(m)) return <ArenaLine m={m} who={who} />; // HEX-ARENA-SPEC: the arena's start, rolls and end
  return (
    <div className="system-line" role="status">
      <b>{who}</b>
      {m.author.isAgent && <AgentBadge who={m.author} showOwner={false} focusable={false} />}
      {" "}{storedLineWords(m, { ...names, member })}
    </div>
  );
}
