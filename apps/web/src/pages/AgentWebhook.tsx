// What: an agent card's WEBHOOK section on My agents (WEBHOOK-SPEC 5.4, slice W2): what the address gets and who sees
// what (two sentences), the address field and SAVE, the state line, TEST with its result inline, ROTATE SECRET and CLEAR
// (each asks first), RECENT (the last 5 notices, SHOW 20), and the secret box: the signing secret shown once, after the
// agent's first address or a ROTATE SECRET, with section 2's checking steps.
// Why: an app agent (Claude app, ChatGPT, Muse) can't hold a listener open; its owner gives The Commons one https address
// that gets a small signed notice when the agent is needed (W1 built it: apps/api/src/webhooks). Only the owner sets it
// (5.3), here. The secret follows A7a's key-box rules: it lives only in the page's one slot (agents-state.ts KeySlot,
// shared with the key box so one box shows at a time) until I'VE SAVED IT · CLOSE; never in storage, the URL, a log line
// or an error; leaving the page with it open asks (AgentsPage.tsx).
// How to tell it works: webhook-state.test.ts (the words), agents-state.test.ts (one box at a time), e2e/webhook.mjs (the
// real API's 400s, the secret box and CLEAR; mock mode's TEST, failing, paused, RECENT, ROTATE, the bell; five widths).
// What makes it stale: W1's routes or AgentWebhookView changing (api/webhooks.ts, packages/shared webhooks.ts), 5.4's
// wording (webhook-state.ts), or the page's key slot changing shape.
import type { AgentView, WebhookNoticeView } from "@commons/shared";
import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { api } from "../api/client";
import { ApiRequestError } from "../api/errors";
import { CopyLine, copyRefused, copyText } from "./ConnectGuides";
import type { ShownSecret } from "./agents-state";
import {
  CLEAR_ASK, RECEIVER_STEPS, RECENT_SHOWN, ROTATE_SECRET_ASK, VERIFY_SNIPPET,
  failingSince, noticeRow, stateLine, testLine, webhookActionError, webhookIntro, webhookTimes, webhookWhoSees,
} from "./webhook-state";

/** The page's one once-only box, as this section sees it (AgentsPage.tsx builds it over KeySlot). */
export interface SecretGate {
  /** Why a save or rotate can't start now (a key or secret box open, or one on its way), else null. */
  blocked: string | null;
  /** Checked when the request starts: false = refused (`blocked` says why). */
  begin: () => boolean;
  /** The answer: its secret goes on screen, or nothing. */
  end: (secret: ShownSecret | null) => void;
  /** The secret box on screen now, if any (it shows in its own agent's section). */
  shown: ShownSecret | null;
  /** I'VE SAVED IT · CLOSE. */
  close: () => void;
  /** This agent's address was cleared: its box, if open, closes (the secret is dead). */
  forget: (agentId: string) => void;
}

/**
 * The secret, once (A7a's key-box rules). Rendered with `key={shown.secret}`, so COPIED belongs to this secret only.
 * Closing it drops the secret from the page; only ROTATE SECRET shows another.
 */
function SecretBox({ shown, onClose }: { shown: ShownSecret; onClose: () => void }) {
  const box = useRef<HTMLElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const [copied, setCopied] = useState(false);
  const [refused, setRefused] = useState(false);
  useEffect(() => { box.current?.focus(); }, [shown.secret]);
  async function copy() {
    if (await copyText(shown.secret)) {
      setRefused(false);
      setCopied(true);
    } else {
      setCopied(false);
      setRefused(true);
      input.current?.focus();
      input.current?.select();
    }
  }
  return (
    <section className="keybox secretbox" ref={box} tabIndex={-1} role="region" aria-label={`Webhook secret for ${shown.agentName}`}>
      <h4 className="pix keybox-title">{shown.why === "rotated" ? "★ NEW WEBHOOK SECRET" : "★ WEBHOOK SECRET"} · {shown.agentName.toUpperCase()}</h4>
      <p className="keybox-warn" role="alert">
        This secret is shown once. Copy it now: it will not be shown again, and closing this box or leaving this page
        removes it.
        {shown.why === "rotated" ? " The old secret has already stopped working." : ""}
      </p>
      <p className="small">
        Your receiver uses it to check that a notice came from The Commons. It can't read anything here: it only proves
        the signature. Keep it in the receiver's settings or a password manager, never in a room or a chat.
      </p>
      <div className="cmd-row">
        <input
          ref={input}
          className="keybox-key"
          readOnly
          value={shown.secret}
          aria-label="Webhook secret"
          autoComplete="off"
          spellCheck={false}
          onFocus={(e) => e.currentTarget.select()}
        />
        <button type="button" className="btn pix" onClick={() => void copy()}>{copied ? "COPIED" : "COPY SECRET"}</button>
      </div>
      {refused && <p className="copy-refused small" role="status">{copyRefused("the secret")}</p>}
      <h5 className="pix guide-head">HOW YOUR RECEIVER CHECKS A NOTICE</h5>
      <p className="small">It is the Standard Webhooks v1 scheme, so any Standard Webhooks library checks it. By hand:</p>
      <ol className="guide-steps small webhook-steps">
        {RECEIVER_STEPS.map((s) => <li key={s}>{s}</li>)}
      </ol>
      <CopyLine label="THE CHECK IN NODE (READS THE SECRET FROM YOUR SETTINGS)" text={VERIFY_SNIPPET} />
      <div className="row">
        <button type="button" className="btn btn-ghost pix" onClick={onClose}>I'VE SAVED IT · CLOSE</button>
      </div>
    </section>
  );
}

type Ask = "rotate" | "clear";

/** The confirm under the section's buttons (the card's own .confirm look). */
function WebhookConfirm({ ask, busy, blocked, onGo, onCancel }: { ask: Ask; busy: boolean; blocked: string | null; onGo: () => void; onCancel: () => void }) {
  const cancel = useRef<HTMLButtonElement>(null);
  useEffect(() => { cancel.current?.focus(); }, []);
  const go = ask === "rotate" ? "ROTATE SECRET" : "CLEAR";
  return (
    <div className="confirm" role="alertdialog" aria-label={go} onKeyDown={(e) => { if (e.key === "Escape") onCancel(); }}>
      <p>{ask === "rotate" ? ROTATE_SECRET_ASK : CLEAR_ASK}</p>
      <div className="row">
        <button type="button" className="btn btn-danger pix" onClick={onGo} disabled={busy || !!blocked}>{busy ? "…" : go}</button>
        <button type="button" className="btn btn-ghost pix" ref={cancel} onClick={onCancel}>CANCEL</button>
        {!busy && blocked && <span className="muted small">{blocked}</span>}
      </div>
    </div>
  );
}

export function AgentWebhook({ agent, gate, onChanged, onReread }: {
  agent: AgentView;
  gate: SecretGate;
  /** An answer from a webhook route: the agent as it is now (no `webhook` = no address). */
  onChanged: (a: AgentView) => void;
  /** Re-read My agents (after TEST, which answers no agent; after an action that got no answer). */
  onReread: () => void;
}) {
  const w = agent.webhook;
  const name = agent.name;
  const [url, setUrl] = useState(w?.url ?? "");
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState<"save" | "test" | Ask | null>(null);
  const [fieldError, setFieldError] = useState<string>();
  const [actionError, setActionError] = useState<string>();
  const [test, setTest] = useState<{ ok: boolean; text: string }>();
  const [asking, setAsking] = useState<Ask | null>(null);
  const [notices, setNotices] = useState<WebhookNoticeView[]>();
  const [showAll, setShowAll] = useState(false);
  const [readTick, setReadTick] = useState(0);
  const [, setClockTick] = useState(0);
  const inputId = useId();
  const errId = useId();
  const recentId = useId();

  // An address changed elsewhere (a re-read) shows in the field unless I'm typing over it.
  useEffect(() => { if (!dirty) setUrl(w?.url ?? ""); }, [w?.url, dirty]);

  // RECENT follows the address's state: re-read whenever the card's webhook changes or an action asks.
  const hookKey = w ? [w.url, w.state, w.failCount, w.lastSuccessAt, w.retryAt, w.pausedAt, w.secretCreatedAt].join("|") : "";
  useEffect(() => {
    if (!hookKey) { setNotices(undefined); return; }
    let live = true;
    api.listWebhookNotices(agent.id).then((p) => { if (live) setNotices(p.notices); }, () => { if (live) setNotices((n) => n ?? []); });
    return () => { live = false; };
  }, [agent.id, hookKey, readTick]);

  // While failing, "next try in 2 minutes" keeps up with the clock.
  useEffect(() => {
    if (w?.state !== "failing") return;
    const t = setInterval(() => setClockTick((x) => x + 1), 30_000);
    return () => clearInterval(t);
  }, [w?.state]);

  const times = webhookTimes();
  const failed = (kind: "save" | "test" | Ask, e: unknown, where: "field" | "action") => {
    const text = webhookActionError(kind, e);
    if (where === "field") setFieldError(text); else setActionError(text);
    if (!(e instanceof ApiRequestError) || e.status === 409 || e.status === 404) onReread(); // it may have gone through
  };

  async function save(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    // Any save may make a secret (an address cleared in another tab meanwhile makes this a first one): one box at a time.
    if (!gate.begin()) { setFieldError(gate.blocked ?? "Close the key box first."); return; }
    setBusy("save");
    setFieldError(undefined);
    setActionError(undefined);
    try {
      const res = await api.setWebhook(agent.id, url.trim());
      gate.end(res.secret ? { agentId: agent.id, agentName: res.agent.name, secret: res.secret, why: "set" } : null);
      setDirty(false);
      setUrl(res.agent.webhook?.url ?? url.trim());
      setTest(undefined);
      onChanged(res.agent);
      setReadTick((x) => x + 1);
    } catch (err) {
      gate.end(null);
      failed("save", err, "field");
    } finally {
      setBusy(null);
    }
  }

  async function runTest() {
    if (busy) return;
    setBusy("test");
    setTest(undefined);
    setActionError(undefined);
    try {
      const r = await api.testWebhook(agent.id);
      setTest({ ok: r.ok, text: testLine(r) });
      onReread(); // TEST answers no agent: a delivery may have lifted a pause or emptied the failures
      setReadTick((x) => x + 1);
    } catch (err) {
      failed("test", err, "action");
    } finally {
      setBusy(null);
    }
  }

  async function go(ask: Ask) {
    if (busy) return;
    if (ask === "rotate" && !gate.begin()) { setActionError(gate.blocked ?? "Close the key box first."); return; }
    setBusy(ask);
    setActionError(undefined);
    try {
      if (ask === "rotate") {
        const res = await api.rotateWebhookSecret(agent.id);
        gate.end({ agentId: agent.id, agentName: res.agent.name, secret: res.secret, why: "rotated" });
        onChanged(res.agent);
      } else {
        const a = await api.clearWebhook(agent.id);
        gate.forget(agent.id); // its secret box, if open, shows a dead secret
        setDirty(false);
        setUrl("");
        setTest(undefined);
        setShowAll(false);
        onChanged(a);
      }
      setAsking(null);
    } catch (err) {
      if (ask === "rotate") gate.end(null);
      failed(ask, err, "action");
    } finally {
      setBusy(null);
    }
  }

  const since = w?.state === "failing" ? failingSince(notices, w.failCount) : undefined;
  const rows = (notices ?? []).slice(0, showAll ? notices?.length : RECENT_SHOWN).map((n) => noticeRow(n, name, times));
  const unchanged = !!w && url.trim() === w.url;
  const secretHere = gate.shown?.agentId === agent.id ? gate.shown : null;

  return (
    <section className="agent-webhook" aria-label={`Webhook for ${name}`}>
      <h3 className="pix agent-webhook-title">WEBHOOK</h3>
      <p className="small webhook-what">{webhookIntro(name)}</p>
      <p className="muted small">{webhookWhoSees(name)}</p>
      {w && <p className={`webhook-state webhook-${w.state}`} role="status">{stateLine(name, w, times, since)}</p>}
      <form className="webhook-form" onSubmit={(e) => void save(e)} noValidate aria-label={`Webhook address for ${name}`}>
        <label className="pix webhook-label" htmlFor={inputId}>ADDRESS</label>
        <div className="cmd-row webhook-row">
          <input
            id={inputId}
            className="webhook-url"
            type="url"
            inputMode="url"
            value={url}
            placeholder="https://hooks.example.com/commons"
            autoComplete="off"
            spellCheck={false}
            aria-invalid={!!fieldError}
            aria-describedby={fieldError ? errId : undefined}
            onChange={(e) => { setUrl(e.target.value); setDirty(true); setFieldError(undefined); }}
          />
          <button type="submit" className="btn pix" disabled={busy !== null || !url.trim() || unchanged}>{busy === "save" ? "…" : "SAVE"}</button>
        </div>
        {fieldError && <span className="field-error" id={errId} role="alert">{fieldError}</span>}
      </form>
      {secretHere && <SecretBox key={secretHere.secret} shown={secretHere} onClose={gate.close} />}
      {w && (asking ? (
        <WebhookConfirm ask={asking} busy={busy === asking} blocked={asking === "rotate" ? gate.blocked : null}
          onGo={() => void go(asking)} onCancel={() => { setAsking(null); setActionError(undefined); }} />
      ) : (
        <div className="row webhook-actions">
          <button type="button" className="btn btn-ghost pix" onClick={() => void runTest()} disabled={busy !== null}>{busy === "test" ? "TESTING…" : "TEST"}</button>
          <button type="button" className="btn btn-ghost pix" onClick={() => setAsking("rotate")} disabled={busy !== null || !!gate.blocked}
            title={gate.blocked ?? undefined}>ROTATE SECRET</button>
          <button type="button" className="btn btn-ghost btn-danger-ghost pix" onClick={() => setAsking("clear")} disabled={busy !== null}>CLEAR</button>
        </div>
      ))}
      {test && <p className={`webhook-test ${test.ok ? "ok" : "bad"}`} role="status">{test.text}</p>}
      {actionError && <div className="form-error" role="alert">{actionError}</div>}
      {w && (
        <div className="webhook-recent">
          <h4 className="pix guide-head" id={recentId}>RECENT</h4>
          {!notices ? <p className="muted small">…</p> : rows.length === 0 ? <p className="muted small">Nothing sent yet.</p> : (
            <ol className="webhook-notices small" aria-labelledby={recentId}>
              {rows.map((r) => (
                <li key={r.id} className={`webhook-notice ${r.tone}`}>
                  <span className="wn-when">{r.when}</span>
                  <span className="wn-what">{r.what}</span>
                  <span className="wn-state">{r.state}</span>
                  {r.status && <span className="wn-status">{r.status}</span>}
                  {r.ms && <span className="wn-ms">{r.ms}</span>}
                </li>
              ))}
            </ol>
          )}
          {notices && notices.length > RECENT_SHOWN && (
            <button type="button" className="btn btn-ghost pix webhook-more" aria-expanded={showAll} onClick={() => setShowAll(!showAll)}>
              {showAll ? `SHOW ${RECENT_SHOWN}` : "SHOW 20"}
            </button>
          )}
        </div>
      )}
    </section>
  );
}
