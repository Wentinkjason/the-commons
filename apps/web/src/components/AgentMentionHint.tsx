// What: the one line under the message box when an agent is named by hand instead of picked from the @ list (test crew
// run 3, 2026-12-02). Logic: agent-mention-hint.ts. Mounted by Composer.tsx with one line.
// Why: an agent hears only a mention picked from the list (PHASE2-SPEC "A3 mentions by id"); say so before Enter.
// How to tell it works: agent-mention-hint.test.ts; e2e/agents-in-rooms.mjs types an agent's name by hand.
// What makes it stale: agent-mention-hint.ts's rule, or the composer's markup around .compose.
import type { RoomMember } from "@commons/shared";
import { handTypedAgents, handTypedLine } from "./agent-mention-hint";
import type { Picked } from "./mention-picks";
import "./RoomAgents.css";

export function AgentMentionHint({ text, picked, members }: { text: string; picked: Picked[]; members: RoomMember[] }) {
  const line = handTypedLine(handTypedAgents(text, picked, members));
  if (!line) return null;
  return <p className="agent-mention-hint" role="status">{line}</p>;
}
