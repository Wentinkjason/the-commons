import { useEffect, useRef, useState, type FormEvent } from "react";
import { useSearchParams } from "react-router-dom";
import type { OpenRouterPilotSpend, OpenRouterPilotView } from "@commons/shared";
import { api } from "../api/client";
import "./OpenRouterPilot.css";

const KEYS = "https://openrouter.ai/keys";
const CALLBACK: Record<string, string> = {
  connected: "Commons holds the capped key only in server memory.",
  unsuitable: "Revoke the unsuitable key at OpenRouter. Commons did not keep it. Then try connecting with a lower limit and shorter expiry.",
  invalid: "The connection attempt was invalid or expired. Start again in the same signed-in tab.",
  failed: "Couldn't finish connecting. If OpenRouter created a key, revoke it there before trying again.",
  cancelled: "Connection cancelled. If OpenRouter created a key, revoke it there.",
};

function authUrl(raw: string): string {
  const u = new URL(raw);
  if (u.origin !== "https://openrouter.ai" || u.pathname !== "/auth" || u.username || u.password || u.hash) {
    throw new Error("Couldn't verify the OpenRouter authorization address.");
  }
  return u.href;
}
function manageUrl(raw: string | undefined) {
  return raw && /^https:\/\/openrouter\.ai\/keys\/[a-f0-9]{64}$/.test(raw) ? raw : KEYS;
}
function words(e: unknown, fallback: string) { return e instanceof Error && e.message ? e.message : fallback; }
function time(raw: string) { return new Date(raw).toLocaleString(); }

function Spend({ spend }: { spend: OpenRouterPilotSpend }) {
  const note: Record<OpenRouterPilotSpend["state"], string> = {
    ready: "Ready for an explicit mention.",
    budget: "Paused: the available credits or pilot limit won't cover another reply.",
    throttled: "OpenRouter asked the pilot to slow down. It won’t replay your old mention.",
    credentials: "This key is no longer usable. Disconnect and check it at OpenRouter.",
    unconfirmed: "Paused: OpenRouter couldn’t confirm the cost. Check your account before reconnecting.",
    unavailable: "OpenRouter is unavailable. The pilot won’t retry the old mention.",
    pricing: "Paused: the model’s price or provider review needs renewing.",
    too_large: "That request is too large for this pilot. A shorter new message may fit.",
    model_mismatch: "Paused: OpenRouter returned a different model. The reply wasn’t posted or retried. Review the charge before reconnecting.",
  };
  return <div className="openrouter-spend" role="status">
    <p>{note[spend.state]}</p>
    <p className="small">Confirmed usage: ${spend.spentUsd.toFixed(6)}{spend.reservedUsd ? ` · reserved: $${spend.reservedUsd.toFixed(6)}` : ""}
      {spend.retryAt && spend.state !== "ready" ? ` · wait until ${time(spend.retryAt)}` : ""}</p>
  </div>;
}

export function OpenRouterPilot({ onCreated, disabled = false }: { onCreated: () => void; disabled?: boolean }) {
  const [view, setView] = useState<OpenRouterPilotView>();
  const [search, setSearch] = useSearchParams();
  const [notice, setNotice] = useState("");
  const [revokeHint, setRevokeHint] = useState(false);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const mounted = useRef(false);
  const [consent, setConsent] = useState(false);
  const [isolated, setIsolated] = useState(false);
  const [name, setName] = useState("");
  const [model, setModel] = useState("");
  const [persona, setPersona] = useState("");

  useEffect(() => {
    mounted.current = true;
    let live = true, reading = false;
    const load = async () => {
      if (!live || reading || busyRef.current || document.visibilityState === "hidden") return;
      reading = true;
      try {
        const next = await api.getOpenRouterPilot();
        if (live) setView(next);
      } catch { if (live) setView(undefined); }
      finally { reading = false; }
    };
    void load();
    window.addEventListener("focus", load);
    const timer = window.setInterval(load, 20_000);
    return () => { live = false; mounted.current = false; window.clearInterval(timer); window.removeEventListener("focus", load); };
  }, []);
  useEffect(() => {
    const state = search.get("openrouter");
    if (state === null) return;
    if (Object.hasOwn(CALLBACK, state)) {
      setNotice(CALLBACK[state]);
      setRevokeHint(state === "unsuitable" || state === "failed" || state === "cancelled");
    }
    const next = new URLSearchParams(search);
    next.delete("openrouter");
    setSearch(next, { replace: true });
  }, [search, setSearch]);

  // Finish cleaning the OAuth return URL before opening any editable fields.
  if (!view?.enabled || search.has("openrouter")) return null;
  const pilot = view;
  const modelId = pilot.models.includes(model) ? model : pilot.models[0] ?? "";
  const actionAllowed = !busy && !disabled;
  async function act(action: () => Promise<void>, fallback: string) {
    if (busyRef.current || disabled) return;
    busyRef.current = true; setBusy(true); setNotice("");
    try { await action(); }
    catch (e) { if (mounted.current) setNotice(words(e, fallback)); }
    finally { busyRef.current = false; if (mounted.current) setBusy(false); }
  }
  function connect() {
    if (!consent || (pilot.isolatedRequired && !isolated) || !pilot.models.length) return;
    void act(async () => {
      const out = await api.startOpenRouterPilot({ roomId: pilot.roomId, consent, isolatedAccount: isolated });
      if (mounted.current) window.location.assign(authUrl(out.authorizationUrl));
    }, "Couldn't start the OpenRouter connection.");
  }
  function create(e: FormEvent) {
    e.preventDefault();
    if (!name.trim() || !modelId) return;
    void act(async () => {
      await api.createOpenRouterAgent({ name: name.trim(), model: modelId, ...(persona.trim() ? { persona: persona.trim() } : {}) });
      const next = await api.getOpenRouterPilot();
      if (mounted.current) { setView(next); setNotice("Your house agent is ready for your explicit mention in the test room."); onCreated(); }
    }, "Couldn't create the house agent.");
  }
  function disconnect() {
    void act(async () => {
      await api.disconnectOpenRouter();
      setView(await api.getOpenRouterPilot()); setConsent(false); setIsolated(false); setRevokeHint(true);
      setNotice("Disconnected from Commons and discarded the key. Revoke it separately at OpenRouter.");
    }, "Couldn't confirm the disconnect. Reopen this page to check.");
  }

  return <section className="openrouter-pilot box" aria-labelledby="openrouter-title">
    <h2 id="openrouter-title">OpenRouter pilot</h2>
    <p className="small">Private test room: <strong>{pilot.roomName}</strong>. The agent answers only your explicit mentions there.</p>
    <p className="small">OpenRouter and the reviewed provider receive that single message, not room history or attachments.
      You pay OpenRouter with your own credits. Commons never asks for your password or stores your key on disk.</p>
    <p className="small openrouter-links"><a href="https://openrouter.ai/terms" rel="noreferrer">OpenRouter terms</a>
      <a href="https://openrouter.ai/privacy" rel="noreferrer">OpenRouter privacy</a></p>
    {notice && <p role="status">{notice}</p>}
    {pilot.connected ? <>
      <p>Connected.{pilot.limit !== undefined ? ` Credit cap: $${pilot.limit.toFixed(2)}.` : ""}
        {pilot.expiresAt ? ` Expires ${time(pilot.expiresAt)}.` : ""}</p>
      {pilot.spend && <Spend spend={pilot.spend} />}
      {pilot.agent ? <p><strong>{pilot.agent.name}</strong> · {pilot.agent.model}{pilot.agent.suspended ? " · Suspended" : ""}</p>
        : <form onSubmit={create} className="openrouter-form">
          <label>House agent name<input value={name} onChange={(e) => setName(e.target.value)} maxLength={100} /></label>
          <label>Reviewed model<select value={modelId} onChange={(e) => setModel(e.target.value)} aria-label="Reviewed model">
            {pilot.models.map((id) => <option key={id} value={id}>{id}</option>)}</select></label>
          <label>House agent persona<textarea value={persona} onChange={(e) => setPersona(e.target.value)} maxLength={500} rows={2} /></label>
          <p className="small">Optional persona is sent with the mention. Don’t put a password or key here.</p>
          <button type="submit" className="btn" disabled={!actionAllowed || !name.trim() || !modelId}>Create house agent</button>
        </form>}
      <div className="openrouter-links">
        <button type="button" className="btn btn-ghost" disabled={!actionAllowed} onClick={disconnect}>Disconnect</button>
        <a href={manageUrl(pilot.manageUrl)} rel="noreferrer">Manage or revoke the key at OpenRouter</a>
      </div>
    </> : <>
      <p className="small">The pilot asks for an OpenRouter key capped at $1 and expiring in one hour. You can revoke it at OpenRouter.
        You’ll reconnect if Commons restarts or the key expires.</p>
      {!pilot.models.length && <p>The reviewed models aren’t configured yet. You can’t connect from this page.</p>}
      <fieldset disabled={!actionAllowed || !pilot.models.length} className="openrouter-fieldset">
        <legend>Before connecting</legend>
        <label><input type="checkbox" checked={consent} onChange={(e) => setConsent(e.target.checked)} />
          I agree to send my explicit pilot-room mention and the persona I set to OpenRouter and the reviewed model provider.</label>
        {pilot.isolatedRequired && <label><input type="checkbox" checked={isolated} onChange={(e) => setIsolated(e.target.checked)} />
          I’m using a separate personal test account with no attached provider keys, auto top-up, or prompt logging, set to ZDR only.</label>}
        <button type="button" className="btn" disabled={!actionAllowed || !consent || (pilot.isolatedRequired && !isolated) || !pilot.models.length}
          onClick={connect}>Connect OpenRouter</button>
      </fieldset>
      {revokeHint && <a href={KEYS} rel="noreferrer">Manage keys at OpenRouter</a>}
    </>}
  </section>;
}
