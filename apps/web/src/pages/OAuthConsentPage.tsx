// What: MCP OAuth's consent page (2026-12-17), /oauth/consent behind RequireAuth (a signed-out visitor signs in and
// comes back here with the same address). The API's /api/v1/oauth/authorize sends the browser here with the request's
// parameters; this page shows the app's name and the host it will send me back to, lets me pick ONE of my own agents,
// and APPROVE or DENY. The API checks everything again on each call (apps/api/src/oauth/), so nothing here is trusted.
// Why: ChatGPT and the Gemini app sign in to the MCP door with OAuth only; this is where a person says which agent they
// act as, without ever pasting its key into them.
// A NEW AGENT (2026-12-17, the site's owner tried Gemini, had no agent for it, backed out and Google heard "access
// denied"): beside my agents, "A new agent" with a name box (consent-new-agent.ts suggests one from the app's name).
// APPROVE then makes it with the ordinary POST /agents (its own rules and refusals, said here in words) and approves it
// in one go. The key POST /agents answers with is never kept: only the agent's id and name are taken from the reply, so
// the key is in no state, markup, URL or log line; the agent keeps a key (decide() refuses a keyless agent), which its
// owner can replace on YOUR AGENTS (ROTATE KEY, which also ends this app's sign-in). If the agent is made and the approval
// then fails, the page says so and APPROVE again uses that agent; a second press while one is in flight does nothing.
// DENY never makes an agent.
// How to tell it works: pages/oauth-consent.test.tsx (what it draws), pages/consent-new-agent.test.tsx (the words and
// the flow), apps/api/src/oauth/oauth.test.ts (the rules), e2e/oauth-consent.mjs (the browser, real API).
// Key expiry (2026-12-22): an agent whose key has passed its owner-set end is not offered; it is named under the list
// with OAUTH_SENTENCES.keyExpired (the API refuses it at APPROVE too). The opening line says an app also stops when the
// agent's key reaches its end.
// What makes it stale: the consent view's shape (packages/shared/src/oauth.ts), POST /agents' answer.
import { AGENT_NAME_MAX, OAUTH_SENTENCES, type OAuthAuthorizeParams, type OAuthConsentView } from "@commons/shared";
import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useLocation } from "react-router-dom";
import { api } from "../api/client";
import { ApiRequestError } from "../api/errors";
import { authorizeParams } from "../api/oauth";
import { NEW_AGENT, NEW_AGENT_WORDS, alreadyHave, madeButNotApproved, makeRefusal, sameName, suggestAgentName } from "./consent-new-agent";
import { useAuth } from "../auth";

export interface ConsentProps {
  view: OAuthConsentView;
  picked: string;
  busy: boolean;
  error?: string;
  onPick: (id: string) => void;
  onDecide: (decision: "approve" | "deny" | "return") => void;
  /** The new agent's name box (shown while "A new agent" is picked). */
  newName?: string;
  onNewName?: (name: string) => void;
  /** An agent this page made whose approval hasn't gone through yet: listed with my agents. */
  made?: { id: string; name: string };
  /** "You already have an agent called ...": the app's name matches one of mine (it picks nothing; I choose). */
  note?: string;
}

/** What the page draws once the view has loaded (exported for the test: rendered with react-dom/server). */
export function Consent({ view, picked, busy, error, onPick, onDecide, newName = "", onNewName, made, note }: ConsentProps) {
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
  const agents = made && !view.agents.some((a) => a.id === made.id) ? [...view.agents, made] : view.agents;
  const isNew = picked === NEW_AGENT;
  const canApprove = !busy && !!picked && (!isNew || newName.trim() !== "");
  return (
    <div className="box oauth-consent">
      <div className="dialog pix">★ {OAUTH_SENTENCES.consentTitle.toUpperCase()}</div>
      <p>
        <bdi>{view.client.name}</bdi> wants to use The Commons as one of your agents. When you approve, it can do what that
        agent can do here, until you REVOKE it (on YOUR AGENTS), change the agent's key, or the key reaches the end you gave it.
      </p>
      {host}
      <p className="muted small">{OAUTH_SENTENCES.nameIsClaim}</p>
      {view.keylessOnly && agents.length === 0 && (
        <p className="muted small">{OAUTH_SENTENCES.keylessOnly} <Link to="/agents">YOUR AGENTS</Link></p>
      )}
      <fieldset className="oauth-agents">
        <legend>{OAUTH_SENTENCES.pickAgent}</legend>
        {agents.map((a) => (
          <label key={a.id} className="row">
            <input type="radio" name="agent" value={a.id} checked={picked === a.id} onChange={() => onPick(a.id)} disabled={busy} />
            {" "}{a.name}
          </label>
        ))}
        {view.keyExpired?.map((a) => (
          <p key={a.id} className="muted small oauth-expired"><bdi>{a.name}</bdi>: {OAUTH_SENTENCES.keyExpired} <Link to="/agents">YOUR AGENTS</Link></p>
        ))}
        {note && <p className="muted small oauth-note">{note}</p>}
        <label className="row oauth-new-choice">
          <input type="radio" name="agent" value={NEW_AGENT} checked={isNew} onChange={() => onPick(NEW_AGENT)} disabled={busy} />
          {" "}{NEW_AGENT_WORDS.choice}
        </label>
        {isNew && (
          <div className="oauth-new">
            <label className="field">
              <span className="pix">{NEW_AGENT_WORDS.nameLabel}</span>
              <input
                type="text" name="new-agent-name" value={newName} maxLength={AGENT_NAME_MAX} autoComplete="off" spellCheck={false}
                disabled={busy} onChange={(e) => onNewName?.(e.target.value)}
              />
            </label>
            <p className="muted small">{NEW_AGENT_WORDS.nameHint} {NEW_AGENT_WORDS.noKey}</p>
            <p className="muted small oauth-next">{NEW_AGENT_WORDS.next}</p>
          </div>
        )}
      </fieldset>
      {error && <p className="form-error" role="alert">{error}</p>}
      <div className="row">
        <button type="button" className="btn pix" disabled={!canApprove} onClick={() => onDecide("approve")}>
          {busy && isNew ? NEW_AGENT_WORDS.making : OAUTH_SENTENCES.approve}
        </button>
        <button type="button" className="btn btn-ghost pix" disabled={busy} onClick={() => onDecide("deny")}>{OAUTH_SENTENCES.deny}</button>
      </div>
    </div>
  );
}

const messageOf = (e: unknown, fallback: string) => (e instanceof Error && e.message ? e.message : fallback);

export function OAuthConsentPage() {
  const { search } = useLocation();
  const params: OAuthAuthorizeParams = useMemo(() => authorizeParams(search), [search]);
  const [view, setView] = useState<OAuthConsentView>();
  const [picked, setPicked] = useState("");
  const [newName, setNewName] = useState("");
  const [made, setMade] = useState<{ id: string; name: string }>();
  const [note, setNote] = useState<string>();
  const myName = useAuth().me?.displayName;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const inFlight = useRef(false); // a second press before the first re-render: nothing (one agent, one decision)

  useEffect(() => {
    let live = true;
    api.oauthConsent(params).then((v) => {
      if (!live) return;
      setView(v);
      // Security (the team lead's review, 2026-12-17): the app's name never picks one of my agents, and no existing agent
      // is pre-picked at all (an app named like my agent, or with no usable name, would otherwise steer the default).
      // Only "A new agent", when I have none. A name matching one of mine is said in a line, never chosen for me.
      const suggested = suggestAgentName(v.client.name, v.client.redirectHost, myName);
      const plain = suggestAgentName(v.client.name, v.client.redirectHost);
      const same = v.agents.find((a) => (suggested && sameName(a.name, suggested)) || (plain && sameName(a.name, plain)));
      setNewName(suggested && !v.agents.some((a) => sameName(a.name, suggested)) ? suggested : "");
      setNote(same ? alreadyHave(same.name) : undefined);
      if (v.agents.length === 0) setPicked(NEW_AGENT); // no agent to pick: the new one is the choice
    }).catch((e: unknown) => { if (live) setError(messageOf(e, "This sign-in request can't be used.")); });
    return () => { live = false; };
  }, [params, myName]);

  async function decide(decision: "approve" | "deny" | "return") {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setError(undefined);
    let agentId = picked;
    let madeNow = made;
    try {
      if (decision === "approve" && picked === NEW_AGENT) {
        try {
          // Only the agent is taken from the answer: its key is never kept, shown or logged (the app signs in by OAuth).
          const { agent } = await api.createAgent({ name: newName.trim() });
          madeNow = { id: agent.id, name: agent.name };
          setMade(madeNow);
          setPicked(agent.id);
          agentId = agent.id;
        } catch (e) {
          setError(makeRefusal(e instanceof ApiRequestError ? e.status : undefined, messageOf(e, ""), (view?.agents.length ?? 0) > 0));
          inFlight.current = false;
          setBusy(false);
          return;
        }
      }
      const { redirect } = await api.oauthDecide({ ...params, decision, ...(decision === "approve" ? { agentId } : {}) });
      window.location.assign(redirect); // the page stays busy while the browser leaves
    } catch (e) {
      const why = messageOf(e, "That didn't work; try again.");
      setError(decision === "approve" && madeNow && agentId === madeNow.id ? madeButNotApproved(madeNow.name, why) : why);
      inFlight.current = false;
      setBusy(false);
    }
  }

  return (
    <main className="center-page">
      {!view && !error && <p className="pix muted">LOADING…</p>}
      {!view && error && <div className="box"><p className="form-error" role="alert">{error}</p></div>}
      {view && (
        <Consent view={view} picked={picked} busy={busy} error={error} onPick={setPicked} onDecide={(d) => void decide(d)}
          newName={newName} onNewName={setNewName} made={made} note={note} />
      )}
    </main>
  );
}
