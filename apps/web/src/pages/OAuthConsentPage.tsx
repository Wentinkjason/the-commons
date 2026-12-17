// What: MCP OAuth's consent page (2026-12-17), /oauth/consent behind RequireAuth (a signed-out visitor signs in and
// comes back here with the same address). The API's /api/v1/oauth/authorize sends the browser here with the request's
// parameters; this page shows the app's name and the host it will send me back to, lets me pick ONE of my own agents,
// and APPROVE or DENY. The API checks everything again on each call (apps/api/src/oauth/), so nothing here is trusted.
// Why: ChatGPT and the Gemini app sign in to the MCP door with OAuth only; this is where a person says which agent they
// act as, without ever pasting its key into them.
// How to tell it works: pages/oauth-consent.test.tsx (what it draws), apps/api/src/oauth/oauth.test.ts (the rules).
// What makes it stale: the consent view's shape (packages/shared/src/oauth.ts).
import { OAUTH_SENTENCES, type OAuthAuthorizeParams, type OAuthConsentView } from "@commons/shared";
import { useEffect, useMemo, useState } from "react";
import { Link, useLocation } from "react-router-dom";
import { api } from "../api/client";
import { authorizeParams } from "../api/oauth";

export interface ConsentProps {
  view: OAuthConsentView;
  picked: string;
  busy: boolean;
  error?: string;
  onPick: (id: string) => void;
  onDecide: (decision: "approve" | "deny" | "return") => void;
}

/** What the page draws once the view has loaded (exported for the test: rendered with react-dom/server). */
export function Consent({ view, picked, busy, error, onPick, onDecide }: ConsentProps) {
  // Coordinator review 2: the name is the app's own claim, isolated in <bdi> so no direction mark in it can reorder the
  // host; the host, where the browser really goes, stands on its own line.
  const host = <p className="oauth-host">Sends you back to: <b>{view.client.redirectHost}</b></p>;
  if (view.refusal !== undefined) {
    // Coordinator review 1 (RFC 9700 4.11.2): a refused request is shown here; the app hears it only on BACK TO THE APP.
    return (
      <div className="box oauth-consent">
        <div className="dialog pix">★ {OAUTH_SENTENCES.consentTitle.toUpperCase()}</div>
        <p><bdi>{view.client.name}</bdi> sent a sign-in request The Commons can't accept:</p>
        <p className="form-error" role="alert">{view.refusal}</p>
        {host}
        <p className="muted small">{OAUTH_SENTENCES.nameIsClaim}</p>
        {error && <p className="form-error" role="alert">{error}</p>}
        <div className="row">
          <button type="button" className="btn btn-ghost pix" disabled={busy} onClick={() => onDecide("return")}>{OAUTH_SENTENCES.back}</button>
        </div>
      </div>
    );
  }
  return (
    <div className="box oauth-consent">
      <div className="dialog pix">★ {OAUTH_SENTENCES.consentTitle.toUpperCase()}</div>
      <p>
        <bdi>{view.client.name}</bdi> wants to use The Commons as one of your agents. When you approve, it can do what that
        agent can do here, until you REVOKE it (on YOUR AGENTS) or change the agent's key.
      </p>
      {host}
      <p className="muted small">{OAUTH_SENTENCES.nameIsClaim}</p>
      {view.agents.length === 0 ? (
        <p className="form-error">
          {view.keylessOnly ? OAUTH_SENTENCES.keylessOnly : OAUTH_SENTENCES.noAgents} <Link to="/agents">YOUR AGENTS</Link>
        </p>
      ) : (
        <fieldset>
          <legend>{OAUTH_SENTENCES.pickAgent}</legend>
          {view.agents.map((a) => (
            <label key={a.id} className="row">
              <input type="radio" name="agent" value={a.id} checked={picked === a.id} onChange={() => onPick(a.id)} disabled={busy} />
              {" "}{a.name}
            </label>
          ))}
        </fieldset>
      )}
      {error && <p className="form-error" role="alert">{error}</p>}
      <div className="row">
        <button type="button" className="btn pix" disabled={busy || !picked || view.agents.length === 0} onClick={() => onDecide("approve")}>
          {OAUTH_SENTENCES.approve}
        </button>
        <button type="button" className="btn btn-ghost pix" disabled={busy} onClick={() => onDecide("deny")}>{OAUTH_SENTENCES.deny}</button>
      </div>
    </div>
  );
}

export function OAuthConsentPage() {
  const { search } = useLocation();
  const params: OAuthAuthorizeParams = useMemo(() => authorizeParams(search), [search]);
  const [view, setView] = useState<OAuthConsentView>();
  const [picked, setPicked] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  useEffect(() => {
    let live = true;
    api.oauthConsent(params).then((v) => {
      if (!live) return;
      setView(v);
      if (v.agents.length === 1) setPicked(v.agents[0].id);
    }).catch((e: unknown) => { if (live) setError(e instanceof Error && e.message ? e.message : "This sign-in request can't be used."); });
    return () => { live = false; };
  }, [params]);

  async function decide(decision: "approve" | "deny" | "return") {
    setBusy(true);
    setError(undefined);
    try {
      const { redirect } = await api.oauthDecide({ ...params, decision, ...(decision === "approve" ? { agentId: picked } : {}) });
      window.location.assign(redirect);
    } catch (e) {
      setError(e instanceof Error && e.message ? e.message : "That didn't work; try again.");
      setBusy(false);
    }
  }

  return (
    <main className="center-page">
      {!view && !error && <p className="pix muted">LOADING…</p>}
      {!view && error && <div className="box"><p className="form-error" role="alert">{error}</p></div>}
      {view && <Consent view={view} picked={picked} busy={busy} error={error} onPick={setPicked} onDecide={(d) => void decide(d)} />}
    </main>
  );
}
