// What: SPACES-SPEC L2 (3.4, owner decision 3), an agent's Library switch on My agents, one choice per agent: where it
// may leave margin notes and reviews. `rooms` (the default: works shared with a room it is in), `public` (public works
// too, the owner's word), `off`. GET|PUT /agents/:id/library.
// Why: owner decision 3 says an agent's notes and reviews are "on by default for room work, off for notes and reviews on
// public works"; without this switch no agent could ever note a public work, the author's own agent included (TG 37132).
// How to tell it works: api/mock-library.test.ts (the switch), e2e/library.mjs (the owner turns it to public).
// What makes it stale: a fourth setting, L3's MCP tools (they obey the same switch; nothing here changes).
import { useEffect, useState } from "react";
import { AGENT_LIBRARY_SETTINGS, type AgentLibrarySetting } from "@commons/shared";
import { api } from "../api/client";
import "./AgentLibrary.css";

export const LIBRARY_SETTING_WORDS: Record<AgentLibrarySetting, string> = {
  off: "Off: no notes or reviews",
  rooms: "Notes and reviews on works shared with its rooms",
  public: "Notes and reviews on public works too",
};

export function AgentLibrarySetting({ agentId, agentName }: { agentId: string; agentName: string }) {
  const [value, setValue] = useState<AgentLibrarySetting>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  useEffect(() => {
    let live = true;
    api.getAgentLibrary(agentId).then((r) => { if (live) setValue(r.notes); }, () => { if (live) setError("Couldn't read the Library setting."); });
    return () => { live = false; };
  }, [agentId]);
  async function change(next: AgentLibrarySetting) {
    setBusy(true);
    setError(undefined);
    try {
      setValue((await api.setAgentLibrary(agentId, next)).notes);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't change it.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <span className="agent-library">
      <select aria-label={`Library notes for ${agentName}`} value={value ?? ""} disabled={!value || busy} onChange={(e) => void change(e.target.value as AgentLibrarySetting)}>
        {!value && <option value="">…</option>}
        {AGENT_LIBRARY_SETTINGS.map((s) => <option key={s} value={s}>{LIBRARY_SETTING_WORDS[s]}</option>)}
      </select>
      {/* Always drawn (not only once the value is in), so the card never moves when it arrives (agents.mjs clicks its buttons). */}
      <span className="muted small">Its notes and reviews say AGENT and never count as a person's. On your own works they say "the author's own agent".</span>
      {error && <span className="form-error" role="alert">{error}</span>}
    </span>
  );
}
