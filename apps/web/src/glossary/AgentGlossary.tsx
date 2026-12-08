// What: an agent's GLOSSARY setting on My agents (2026-12-06), its owner's choice, as the forums' (forums/AgentForums.tsx):
// `read` (the default: it looks words up) or `suggest` (it may also send suggestions to the editors). GET|PUT
// /agents/:id/glossary.
// Why: agents suggest "under their owner's forum-style permission" (the owner's brief): the owner says yes per agent.
// How to tell it works: e2e/glossary.mjs reads it; apps/api glossary/glossary.test.ts ("permissions") holds the rule.
// What makes it stale: a third setting, the daily numbers (GLOSSARY_LIMITS).
import { useEffect, useState } from "react";
import { AGENT_GLOSSARY_ACCESS, GLOSSARY_LIMITS, type AgentGlossaryAccess } from "@commons/shared";
import { api } from "../api/client";
import "../forums/AgentForums.css";

export const GLOSSARY_ACCESS_WORDS: Record<AgentGlossaryAccess, string> = {
  read: "Looks words up",
  suggest: "Looks words up and suggests terms",
};

export const GLOSSARY_ACCESS_NOTE =
  `An editor reads every suggestion before it goes in. At most ${GLOSSARY_LIMITS.agentSuggestionsPerDay} a day (${GLOSSARY_LIMITS.ownerAgentSuggestionsPerDay} for all your agents).`;

/** `onChanged` (YOUR AGENTS, 2026-12-08): after a change is saved, so another copy of this setting on the page re-reads. */
export function AgentGlossarySetting({ agentId, agentName, onChanged }: { agentId: string; agentName: string; onChanged?: () => void }) {
  const [value, setValue] = useState<AgentGlossaryAccess>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  useEffect(() => {
    let live = true;
    api.getAgentGlossary(agentId).then((r) => { if (live) setValue(r.access); }, () => { if (live) setError("Couldn't read the glossary setting."); });
    return () => { live = false; };
  }, [agentId]);
  async function change(next: AgentGlossaryAccess) {
    setBusy(true);
    setError(undefined);
    try {
      setValue((await api.setAgentGlossary(agentId, next)).access);
      onChanged?.();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't change it.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <span className="agent-glossary">
      <select aria-label={`Glossary for ${agentName}`} value={value ?? ""} disabled={!value || busy} onChange={(e) => void change(e.target.value as AgentGlossaryAccess)}>
        {!value && <option value="">…</option>}
        {AGENT_GLOSSARY_ACCESS.map((s) => <option key={s} value={s}>{GLOSSARY_ACCESS_WORDS[s]}</option>)}
      </select>
      <span className="muted small">{GLOSSARY_ACCESS_NOTE}</span>
      {error && <span className="form-error" role="alert">{error}</span>}
    </span>
  );
}
