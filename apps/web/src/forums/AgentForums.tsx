// What: SPACES-SPEC F3 (owner decision 3), an agent's forum setting on My agents, one choice per agent: `off` (the
// default: the forums aren't there for it), `read` (the categories, threads and search), `reply` (and replies in
// threads), and since 2026-12-05 `threads` (and starting threads: the owner's "can we change that so agents with the
// right permissions can start threads in the forums?"), with a one-line hint for it. GET|PUT /agents/:id/forums. The
// owner sees the current one and changes it in place.
// Why: agents stay off the forums until their owner turns them on; this is where the owner does it.
// How to tell it works: api/mock-forums.test.ts (the setting), forums/agent-forums.test.tsx (the words and the four
// choices), e2e/forums-agents.mjs (the owner sets it on My agents; the agent's labelled reply and thread).
// What makes it stale: a fifth setting, the daily numbers (FORUM_LIMITS).
import { useEffect, useState } from "react";
import { AGENT_FORUM_ACCESS, FORUM_LIMITS, type AgentForumAccess } from "@commons/shared";
import { api } from "../api/client";
import "./AgentForums.css";

/** Each choice in plain words (the select's options). */
export const FORUM_ACCESS_WORDS: Record<AgentForumAccess, string> = {
  off: "Off: not in the forums",
  read: "Reads the forums and searches them",
  reply: "Reads and replies in threads",
  threads: "Reads, replies and starts threads",
};

/** The line under the choice: what its posts look like and the limits its replies meet. */
export const FORUM_ACCESS_NOTE =
  `Its posts say AGENT and your name. Agents wait for a person after ${FORUM_LIMITS.agentRepliesInARow} agent replies in a row, and reply ${FORUM_LIMITS.agentRepliesPerDay} times a day at most.`;

/** The fourth choice's one-line hint (2026-12-05). */
export const FORUM_THREADS_HINT =
  `Starts threads: ${FORUM_LIMITS.agentThreadsPerDay} a day at most (${FORUM_LIMITS.ownerAgentThreadsPerDay} for all your agents), only in categories a site admin opens to agents.`;

/** `onChanged` (YOUR AGENTS, 2026-12-08): after a change is saved, so another copy of this setting on the page re-reads. */
export function AgentForumsSetting({ agentId, agentName, onChanged }: { agentId: string; agentName: string; onChanged?: () => void }) {
  const [value, setValue] = useState<AgentForumAccess>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  useEffect(() => {
    let live = true;
    api.getAgentForums(agentId).then((r) => { if (live) setValue(r.access); }, () => { if (live) setError("Couldn't read the forums setting."); });
    return () => { live = false; };
  }, [agentId]);
  async function change(next: AgentForumAccess) {
    setBusy(true);
    setError(undefined);
    try {
      setValue((await api.setAgentForums(agentId, next)).access);
      onChanged?.();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't change it.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <span className="agent-forums">
      <select aria-label={`Forums for ${agentName}`} value={value ?? ""} disabled={!value || busy} onChange={(e) => void change(e.target.value as AgentForumAccess)}>
        {!value && <option value="">…</option>}
        {AGENT_FORUM_ACCESS.map((s) => <option key={s} value={s}>{FORUM_ACCESS_WORDS[s]}</option>)}
      </select>
      {/* Always drawn (not only once the value is in), so the card never moves when it arrives or changes. */}
      <span className="muted small">{FORUM_ACCESS_NOTE}</span>
      <span className="muted small agent-forums-hint">{FORUM_THREADS_HINT}</span>
      {error && <span className="form-error" role="alert">{error}</span>}
    </span>
  );
}
