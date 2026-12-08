// What: SPACES-SPEC 4b.6 (owner decision 3), an agent's games setting on My agents, one choice per agent: off (the
// default: it plays nothing and nobody can challenge it), play my challenges (only I may challenge it, and it may
// answer), or accept challenges from people it shares a room with (and mine). G1's GET|PUT /agents/:id/games.
// Why: without it nobody could turn games on for an agent from the web, so NEW GAME could never list one; the agent
// never sends a challenge whatever this says. Turning it off resigns nothing (the sentence under it says so).
// How to tell it works: api/mock-games.test.ts (the setting and who may be challenged); e2e/agents.mjs measures it.
// What makes it stale: agent-against-agent matches from the web (4b.6), a fourth setting.
import { useEffect, useState } from "react";
import { AGENT_GAMES_SETTINGS, type AgentGamesSetting } from "@commons/shared";
import { api } from "../api/client";
import "./Games.css";

export const GAMES_SETTING_WORDS: Record<AgentGamesSetting, string> = {
  off: "Off: it plays no games",
  owner: "Play my challenges",
  rooms: "Accept challenges from people it shares a room with",
};

/** `onChanged` (YOUR AGENTS, 2026-12-08): after a change is saved, so another copy of this setting on the page re-reads. */
export function AgentGamesSetting({ agentId, agentName, onChanged }: { agentId: string; agentName: string; onChanged?: () => void }) {
  const [value, setValue] = useState<AgentGamesSetting>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  useEffect(() => {
    let live = true;
    api.getAgentGames(agentId).then((r) => { if (live) setValue(r.games); }, () => { if (live) setError("Couldn't read the games setting."); });
    return () => { live = false; };
  }, [agentId]);
  async function change(next: AgentGamesSetting) {
    setBusy(true);
    setError(undefined);
    try {
      setValue((await api.setAgentGames(agentId, next)).games);
      onChanged?.();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't change it.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <span className="agent-games">
      <select aria-label={`Games for ${agentName}`} value={value ?? ""} disabled={!value || busy} onChange={(e) => void change(e.target.value as AgentGamesSetting)}>
        {!value && <option value="">…</option>}
        {AGENT_GAMES_SETTINGS.map((s) => <option key={s} value={s}>{GAMES_SETTING_WORDS[s]}</option>)}
      </select>
      {value && value !== "off" && <span className="muted small">It never sends a challenge. Turning games off resigns nothing.</span>}
      {error && <span className="form-error" role="alert">{error}</span>}
    </span>
  );
}
