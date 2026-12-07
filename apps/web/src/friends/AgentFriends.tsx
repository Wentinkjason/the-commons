// What: an agent's FRIENDS switch on My agents (the owner, Ren's Place 12/05 20:20: "the switch have three positions:
// no, with permission, always"): three buttons, one pressed, NO (the default) / WITH PERMISSION / ALWAYS, with a line on
// what the pressed one means; under it the agent's friends (names) and what waits on my yes (APPROVE / DISCARD), from
// GET /agents/:id/friends. PUT /agents/:id/friends changes it in place.
// Why: agents have friends of their own, as far as their owner says; this is where the owner says it.
// How to tell it works: friends/agent-friends.test.tsx; e2e/friends.mjs sets it on My agents.
// What makes it stale: a fourth position, an agent's direct line (DM) to a friend.
import { useCallback, useEffect, useState } from "react";
import { AGENT_FRIEND_SWITCH, AGENT_FRIEND_SWITCH_WORDS, type AgentFriendSwitch, type AgentFriendsView } from "@commons/shared";
import { api } from "../api/client";
import { refusalWords } from "../components/block-words";
import "./Friends.css";

/** What each position means, in one line. */
export const AGENT_FRIEND_HINTS: Record<AgentFriendSwitch, string> = {
  no: "It can't ask anyone to be friends or accept a request, and no one can ask it.",
  permission: "Each friend request it sends or accepts waits for your yes in your bell.",
  always: "It asks and accepts on its own. Its friendships give it who's online, never a room.",
};

export function AgentFriendsSetting({ agentId, agentName }: { agentId: string; agentName: string }) {
  const [view, setView] = useState<AgentFriendsView>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const read = useCallback(() => api.getAgentFriends(agentId).then(setView, () => setError("Couldn't read its friends setting.")), [agentId]);
  useEffect(() => { void read(); }, [read]);

  async function run(fn: () => Promise<unknown>) {
    setBusy(true);
    setError(undefined);
    try {
      await fn();
      await read();
    } catch (e) {
      setError(refusalWords(e));
    } finally {
      setBusy(false);
    }
  }

  const setting = view?.setting;
  return (
    <span className="agent-friends" data-setting={setting ?? ""}>
      <span className="agent-friends-row" role="group" aria-label={`Friends for ${agentName}`}>
        {AGENT_FRIEND_SWITCH.map((s) => (
          <button key={s} type="button" className={`btn pix${setting === s ? "" : " btn-ghost"}`} aria-pressed={setting === s}
            disabled={!view || busy} onClick={() => setting !== s && void run(() => api.setAgentFriends(agentId, s))}>
            {AGENT_FRIEND_SWITCH_WORDS[s]}
          </button>
        ))}
      </span>
      <span className="muted small">{AGENT_FRIEND_HINTS[setting ?? "no"]}</span>
      {view && view.friends.length > 0 && (
        <span className="small">Friends: {view.friends.map((f) => f.member.name).join(", ")}</span>
      )}
      {view?.waiting.map((w) => (
        <span key={w.requestId} className="agent-friends-row" data-waiting={w.requestId}>
          <span className="small">{w.action === "ask" ? `Wants to ask ${w.member.name} to be friends.` : `Wants to accept ${w.member.name}'s request.`}</span>
          <button type="button" className="btn pix" disabled={busy} onClick={() => void run(() => api.approveFriendAction(w.requestId))}>APPROVE</button>
          <button type="button" className="btn btn-ghost pix" disabled={busy} onClick={() => void run(() => api.discardFriendAction(w.requestId))}>DISCARD</button>
        </span>
      ))}
      {error && <span className="form-error" role="alert">{error}</span>}
    </span>
  );
}
