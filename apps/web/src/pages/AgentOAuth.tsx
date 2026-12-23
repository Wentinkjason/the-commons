// What: MCP OAuth (2026-12-17), an agent card's list of apps signed in as it through OAuth, each with REVOKE. Drawn
// only when there is at least one. With MCP_OAUTH off (my Me has no `mcpOAuth`) it asks for nothing: the route is a 404.
// Why: the owner must be able to see and end what acts as their agent without rotating its key.
// How to tell it works: pages/oauth-consent.test.tsx (the list as drawn); apps/api/src/oauth/oauth.test.ts (REVOKE's rule).
// Key expiry (2026-12-22): on an agent whose key has expired, a line over the list says those apps have stopped.
// What makes it stale: OAuthConnectionView (packages/shared/src/oauth.ts) changing.
import { OAUTH_SENTENCES, type OAuthConnectionView } from "@commons/shared";
import { useEffect, useState } from "react";
import { api } from "../api/client";
import { useAuth } from "../auth";

export function ConnectionsList({ list, busy, onRevoke, keyExpired = false }: {
  list: OAuthConnectionView[]; busy: string | null; onRevoke: (id: string) => void;
  /** Key expiry (2026-12-22): the agent's key has passed its end, so every app listed has stopped. */
  keyExpired?: boolean;
}) {
  if (!list.length) return null;
  return (
    <div className="agent-oauth">
      <p className="muted small">{OAUTH_SENTENCES.connections}</p>
      {keyExpired && <p className="agent-addr-warn" role="status">{OAUTH_SENTENCES.stoppedWithKey}</p>}
      <ul>
        {list.map((c) => (
          <li key={c.id} className="row">
            <span>{c.clientName} · {c.redirectHost} · since {c.createdAt.slice(0, 10)}{c.lastUsedAt ? ` · last used ${c.lastUsedAt.slice(0, 10)}` : ""}</span>
            <button type="button" className="btn btn-ghost pix" disabled={busy !== null} onClick={() => onRevoke(c.id)}>
              {busy === c.id ? "…" : OAUTH_SENTENCES.revoke}
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

export function AgentOAuth({ agentId, rev, keyExpired }: { agentId: string; rev?: number; keyExpired?: boolean }) {
  const on = useAuth().me?.mcpOAuth === true;
  const [list, setList] = useState<OAuthConnectionView[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  useEffect(() => {
    if (!on) return setList([]);
    let live = true;
    api.listAgentOAuth(agentId).then((l) => { if (live) setList(l); }).catch(() => { if (live) setList([]); });
    return () => { live = false; };
  }, [agentId, rev, on]);
  async function revoke(id: string) {
    setBusy(id);
    try {
      await api.revokeAgentOAuth(agentId, id);
      setList((l) => l.filter((c) => c.id !== id));
    } catch {
      /* the list is read again on the next change; nothing else to say here */
    } finally {
      setBusy(null);
    }
  }
  return <ConnectionsList list={list} busy={busy} onRevoke={(id) => void revoke(id)} keyExpired={keyExpired} />;
}
