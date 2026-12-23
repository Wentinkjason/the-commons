// What: an agent card's WEBHOOK section on My agents (WEBHOOK-SPEC 5.4, slice W2): what the address gets and who sees
// what (two sentences), the address field and SAVE, the state line, TEST with its result inline, ROTATE SECRET and CLEAR
// (each asks first), RECENT (the last 5 notices, SHOW 20), and the secret box: the signing secret shown once, after the
// agent's first address or a ROTATE SECRET, with section 2's checking steps.
// K3 (2026-12-05; WAKE-WHERE-IT-LIVES 5.1, 5.3, 5.5; WEBHOOK-SPEC 11, K1's API): the doorbell's STYLE (standard, a Claude
// routine's fire URL and token, or any URL plus one secret header, with presets), each field with its one-line hint and
// the API's refusal under it, the token or header value never shown back (only its last 4 characters, as the API gives
// them) with REPLACE to paste a new one, the wake gap in minutes with the cost line, RECENT's routine words and session
// link, TEST by style, and THE PROMPT TO PASTE per platform (Claude routine first).
// Why: an app agent (Claude app, ChatGPT, Muse) can't hold a listener open; its owner gives The Commons one https address
// that gets a small signed notice when the agent is needed (W1 built it: apps/api/src/webhooks). Only the owner sets it
// (5.3), here. The secret follows A7a's key-box rules: it lives only in the page's one slot (agents-state.ts KeySlot,
// shared with the key box so one box shows at a time) until I'VE SAVED IT · CLOSE; never in storage, the URL, a log line
// or an error; leaving the page with it open asks (AgentsPage.tsx).
// K3's token and header value are stricter still: they live only in their own password inputs (uncontrolled: never in
// React state, so never re-rendered) until SAVE reads them into the one PUT body; the inputs are emptied and taken off the
// page as soon as the API has them, and an error that came back carrying one is withheld (webhookActionError). Nothing
// here logs.
// Review card #9 (2026-12-05, Ren's rulings): an error shows the API's own sentence chosen by its code (and its field by
// the same code), withholding being only the fallback; the client's no-answer sentences re-read the card like a network
// failure; THE PROMPT TO PASTE leaves the agent's description out unless the owner ticks it in; RECENT names a routine's
// pause only on the notice that paused the address now (pauseCause), any older 401 or 404 in style-neutral words.
// How to tell it works: webhook-state.test.ts (the words), AgentWebhook.test.tsx (the page: what SAVE sends, the token
// never shown back or kept anywhere), agents-state.test.ts (one box at a time), e2e/webhook.mjs (each style at five
// widths against the real API with a stub receiver, and in mock mode).
// What makes it stale: W1's routes or AgentWebhookView changing (api/webhooks.ts, packages/shared webhooks.ts), 5.4's
// wording (webhook-state.ts), or the page's key slot changing shape.
import { cleanPastedAddress, type AgentView, type WebhookNoticeView, type WebhookStyle } from "@commons/shared";
import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from "react";
import { api } from "../api/client";
import { ApiRequestError } from "../api/errors";
import { CopyLine, copyRefused, copyText } from "./ConnectGuides";
import type { ShownSecret } from "./agents-state";
import {
  CLEAR_ASK, FIELD_HINTS, HEADER_PRESETS, PROMPT_PLATFORMS, RECEIVER_STEPS, RECENT_SHOWN, ROTATE_SECRET_ASK, ROUTINE_TEST_NOTE,
  SESSION_LINK_TEXT, STYLE_CHOICES, VERIFY_SNIPPET, WITH_ABOUT_LABEL, GROK_STRIPE_LINE, STRIPE_RECEIVER_STEPS, STRIPE_VERIFY_SNIPPET,
  costLine, draftChanged, failingSince, fieldOf, gapMinutesText, gapSecOf, headerValueHint, headerValuePlaceholder, needsHeaderValue, needsToken,
  noAnswer, noticeRow, pasteTrimmed, pauseCause, promptFor, saveRequest, savedLine, sessionLink, stateLine, styleChoice, styleIntro, styleWhoSees, testLine, wakePrompt, webhookActionError, webhookHeading,
  webhookTimes, type PromptPlatform, type WebhookDraft, type WebhookField,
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
function SecretBox({ shown, onClose, stripe = false }: { shown: ShownSecret; onClose: () => void; stripe?: boolean }) {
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
      {stripe ? (
        // Ticket d-20261206-113454: a Stripe-style address is checked Stripe's way, with the whole whsec_ string as the key.
        <p className="small">It is signed Stripe-style, in the Commons-Signature header, with this whole secret (whsec_ included) as the key. By hand:</p>
      ) : (
        <p className="small">It is the Standard Webhooks v1 scheme, so any Standard Webhooks library checks it. By hand:</p>
      )}
      <ol className="guide-steps small webhook-steps">
        {(stripe ? STRIPE_RECEIVER_STEPS : RECEIVER_STEPS).map((s) => <li key={s}>{s}</li>)}
      </ol>
      <CopyLine label="THE CHECK IN NODE (READS THE SECRET FROM YOUR SETTINGS)" text={stripe ? STRIPE_VERIFY_SNIPPET : VERIFY_SNIPPET} />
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

/** A session on claude.ai, the owner's own (K3): opens in a new tab, sends no referrer. */
function SessionLink({ href }: { href: string }) {
  return <a className="wn-session pix" href={href} target="_blank" rel="noopener noreferrer">{SESSION_LINK_TEXT} ↗</a>;
}

/**
 * Grok walk fix 1 (2026-12-06, Jason: "it shows like a password so I can't see what I'm pasting in or where the spaces
 * are"): SHOW turns a token or header value box readable until HIDE, SAVE or CLEAR. It only flips the input's type: the
 * text stays in that one uncontrolled input (never React state or markup), and nothing saved is ever shown back.
 */
function Eye({ what, on, flip }: { what: string; on: boolean; flip: () => void }) {
  return (
    <button type="button" className="btn btn-ghost pix webhook-small-btn webhook-eye" aria-pressed={on}
      aria-label={on ? `Hide ${what}` : `Show ${what}`} title={on ? `Hide ${what}` : `Show ${what} to check it before saving`} onClick={flip}>
      {on ? "HIDE" : "SHOW"}
    </button>
  );
}

/**
 * Ticket d-20261206-113454: a Stripe-style address's checking steps and Node snippet, on the card whenever the style is
 * picked (the secret box shows them too, but a header address that becomes Stripe-style keeps its secret: no box opens).
 */
function StripeCheck() {
  const [open, setOpen] = useState(false);
  const panel = useId();
  return (
    <div className="webhook-prompt webhook-stripe-check">
      <button type="button" className="btn btn-ghost pix webhook-prompt-toggle" aria-expanded={open} aria-controls={panel} onClick={() => setOpen(!open)}>
        {open ? "HIDE THE CHECK" : "HOW A RECEIVER CHECKS IT"}
      </button>
      {open && (
        <div id={panel} className="webhook-prompt-body">
          <ol className="guide-steps small webhook-steps">
            {STRIPE_RECEIVER_STEPS.map((s) => <li key={s}>{s}</li>)}
          </ol>
          <CopyLine label="THE CHECK IN NODE (READS THE SECRET FROM YOUR SETTINGS)" text={STRIPE_VERIFY_SNIPPET} />
        </div>
      )}
    </div>
  );
}

/** One labelled field with its hint and, when the API refused it, the API's sentence under it. */
function Field({ id, label, hint, error, field, children }: {
  id: string; label: string; hint: string; error?: string; field: WebhookField; children: (describedBy: string) => ReactNode;
}) {
  const hintId = `${id}-hint`;
  const errId = `${id}-err`;
  return (
    <div className={`webhook-field webhook-field-${field}`}>
      <label className="pix webhook-label" htmlFor={id}>{label}</label>
      {children(error ? `${hintId} ${errId}` : hintId)}
      <span className="muted small webhook-hint" id={hintId}>{hint}</span>
      {error && <span className={`field-error webhook-err-${field}`} id={errId} role="alert">{error}</span>}
    </div>
  );
}

/**
 * The prompt to paste (5.5): one copyable block per platform, Claude routine first. Never holds a key. Review card #9,
 * ruling 5: the agent's description stays out until the owner, reading the prompt here, ticks it in.
 */
function PromptToPaste({ agent, ownerName, style }: { agent: AgentView; ownerName: string; style: WebhookStyle }) {
  const [open, setOpen] = useState(false);
  const [pick, setPick] = useState<PromptPlatform>(promptFor(style));
  const [withAbout, setWithAbout] = useState(false);
  const name = useId();
  const panel = useId();
  const hasAbout = !!agent.description?.trim();
  useEffect(() => { setPick(promptFor(style)); }, [style]);
  const choice = PROMPT_PLATFORMS.find((p) => p.id === pick) ?? PROMPT_PLATFORMS[0];
  return (
    <div className="webhook-prompt">
      <button type="button" className="btn btn-ghost pix webhook-prompt-toggle" aria-expanded={open} aria-controls={panel} onClick={() => setOpen(!open)}>
        {open ? "HIDE THE PROMPT" : "THE PROMPT TO PASTE"}
      </button>
      {open && (
        <div id={panel} className="webhook-prompt-body">
          <p className="small">
            Paste this where {agent.name} lives, so a ring makes it read the Commons and answer. It holds no key: the key
            goes only in the Commons connector's own box.
          </p>
          <fieldset className="guide-pick">
            <legend className="pix guide-legend">WHERE DOES {agent.name.toUpperCase()} WAKE?</legend>
            <div className="guide-chips">
              {PROMPT_PLATFORMS.map((p) => (
                <label key={p.id} className="guide-chip">
                  <input type="radio" name={`${name}-platform`} value={p.id} checked={pick === p.id} onChange={() => setPick(p.id)} />
                  <span>{p.label}</span>
                </label>
              ))}
            </div>
          </fieldset>
          <p className="small muted webhook-prompt-where">{choice.where}</p>
          {hasAbout && (
            <label className="guide-chip webhook-prompt-about">
              <input type="checkbox" checked={withAbout} onChange={(e) => setWithAbout(e.target.checked)} />
              <span>{WITH_ABOUT_LABEL}</span>
            </label>
          )}
          <CopyLine
            label={`THE PROMPT FOR A ${choice.label.toUpperCase()}`}
            text={wakePrompt(choice.id, { name: agent.name, owner: ownerName, about: agent.description }, { withAbout: hasAbout && withAbout })}
          />
        </div>
      )}
    </div>
  );
}

export function AgentWebhook({ agent, ownerName, gate, onChanged, onReread }: {
  agent: AgentView;
  /** K3: the owner's display name, for the prompt to paste ("{owner}'s agent"). */
  ownerName: string;
  gate: SecretGate;
  /** An answer from a webhook route: the agent as it is now (no `webhook` = no address). */
  onChanged: (a: AgentView) => void;
  /** Re-read My agents (after TEST, which answers no agent; after an action that got no answer). */
  onReread: () => void;
}) {
  const w = agent.webhook;
  const name = agent.name;
  const [style, setStyle] = useState<WebhookStyle>(w?.style ?? "standard");
  const [url, setUrl] = useState(w?.url ?? "");
  const [headerName, setHeaderName] = useState(w?.headerName ?? "");
  const [gapMin, setGapMin] = useState(gapMinutesText(w?.gapSec));
  const [dirty, setDirty] = useState(false);
  // K3: whether a token or header value was typed; the text itself stays in its input (tokenRef, valueRef) until SAVE.
  const [tokenTyped, setTokenTyped] = useState(false);
  const [valueTyped, setValueTyped] = useState(false);
  const [replacing, setReplacing] = useState<{ token: boolean; value: boolean }>({ token: false, value: false });
  // Grok walk fix 1: SHOW/HIDE on the token and the header value, hidden by default and hidden again after SAVE or CLEAR.
  const [reveal, setReveal] = useState<{ token: boolean; value: boolean }>({ token: false, value: false });
  const tokenRef = useRef<HTMLInputElement>(null);
  const valueRef = useRef<HTMLInputElement>(null);
  const nameRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState<"save" | "test" | Ask | null>(null);
  const [errors, setErrors] = useState<Partial<Record<WebhookField, string>>>({});
  const [actionError, setActionError] = useState<string>();
  const [test, setTest] = useState<{ ok: boolean; text: string; session?: string }>();
  const [asking, setAsking] = useState<Ask | null>(null);
  const [notices, setNotices] = useState<WebhookNoticeView[]>();
  const [showAll, setShowAll] = useState(false);
  const [readTick, setReadTick] = useState(0);
  const [, setClockTick] = useState(0);
  const id = useId();
  const styleName = `${id}-style`;
  const recentId = `${id}-recent`;

  // An address changed elsewhere (a re-read) shows in the form unless I'm typing over it.
  useEffect(() => {
    if (dirty) return;
    setUrl(w?.url ?? "");
    setStyle(w?.style ?? "standard");
    setHeaderName(w?.headerName ?? "");
    setGapMin(gapMinutesText(w?.gapSec));
  }, [w?.url, w?.style, w?.headerName, w?.gapSec, dirty]);

  // RECENT follows the address's state: re-read whenever the card's webhook changes or an action asks.
  const hookKey = w ? [w.url, w.style, w.state, w.failCount, w.lastSuccessAt, w.retryAt, w.pausedAt, w.secretCreatedAt, w.tokenHint, w.headerHint].join("|") : "";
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

  const draft: WebhookDraft = { style, url, headerName, gapMin, tokenTyped, valueTyped };
  const askToken = needsToken(draft, w) || replacing.token;
  const askValue = needsHeaderValue(draft, w) || replacing.value;

  /** The token and header value leave the page: their inputs emptied and (once saved) taken off it, hidden again. */
  function dropTyped() {
    if (tokenRef.current) tokenRef.current.value = "";
    if (valueRef.current) valueRef.current.value = "";
    setTokenTyped(false);
    setValueTyped(false);
    setReplacing({ token: false, value: false });
    setReveal({ token: false, value: false });
  }
  const tokenInput = (el: HTMLInputElement) => { setTokenTyped(!!el.value.trim()); setDirty(true); setErrors({}); };
  const valueInput = (el: HTMLInputElement) => { setValueTyped(!!el.value.trim()); setDirty(true); setErrors({}); };

  const edit = <T,>(set: (v: T) => void) => (v: T) => { set(v); setDirty(true); setErrors({}); };

  const times = webhookTimes();
  // Review card #9: the API's sentence by its code (webhookActionError); no readable answer may have gone through.
  const mayHaveGone = (e: unknown) => noAnswer(e) || (e instanceof ApiRequestError && (e.status === 409 || e.status === 404));
  const failed = (kind: "test" | Ask, e: unknown) => {
    setActionError(webhookActionError(kind, e));
    if (mayHaveGone(e)) onReread(); // it may have gone through
  };

  async function save(e: FormEvent) {
    e.preventDefault();
    if (busy || !draftChanged(draft, w)) return;
    // Any save to a signed style may make a secret (a first address; a routine becoming signed; an address cleared in
    // another tab meanwhile): one box at a time. A routine is never signed, so it makes none.
    const signed = style !== "claude_routine";
    if (signed && !gate.begin()) { setErrors({ url: gate.blocked ?? "Close the key box first." }); return; }
    setBusy("save");
    setErrors({});
    setActionError(undefined);
    const typed = { token: askToken ? tokenRef.current?.value : undefined, headerValue: askValue ? valueRef.current?.value : undefined };
    try {
      const res = await api.setWebhook(agent.id, saveRequest(draft, typed));
      if (signed) gate.end(res.secret ? { agentId: agent.id, agentName: res.agent.name, secret: res.secret, why: "set" } : null);
      dropTyped();
      const now = res.agent.webhook;
      setDirty(false);
      setUrl(now?.url ?? url.trim());
      setStyle(now?.style ?? style);
      setHeaderName(now?.headerName ?? "");
      setGapMin(gapMinutesText(now?.gapSec));
      setTest(undefined);
      onChanged(res.agent);
      setReadTick((x) => x + 1);
    } catch (err) {
      if (signed) gate.end(null);
      const text = webhookActionError("save", err, [typed.token, typed.headerValue], style);
      setErrors({ [err instanceof ApiRequestError && !noAnswer(err) ? fieldOf(err.code) : "url"]: text });
      if (mayHaveGone(err)) onReread(); // it may have gone through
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
      setTest({ ok: r.ok, text: testLine(r), ...(sessionLink(r.sessionUrl) ? { session: r.sessionUrl } : {}) });
      onReread(); // TEST answers no agent: a delivery may have lifted a pause or emptied the failures
      setReadTick((x) => x + 1);
    } catch (err) {
      failed("test", err);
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
        dropTyped();
        setDirty(false);
        setUrl("");
        setStyle("standard");
        setHeaderName("");
        setGapMin(gapMinutesText(undefined));
        setTest(undefined);
        setShowAll(false);
        onChanged(a);
      }
      setAsking(null);
    } catch (err) {
      if (ask === "rotate") gate.end(null);
      failed(ask, err);
    } finally {
      setBusy(null);
    }
  }

  const since = w?.state === "failing" ? failingSince(notices, w.failCount) : undefined;
  const cause = pauseCause(notices, w); // review card #9: only the notice that paused it now may read as a routine's pause
  const rows = (notices ?? []).slice(0, showAll ? notices?.length : RECENT_SHOWN).map((n) => noticeRow(n, name, times, n.eventId === cause));
  const changed = draftChanged(draft, w);
  const secretHere = gate.shown?.agentId === agent.id ? gate.shown : null;
  const shownStyle = w?.style ?? style;
  const cost = costLine(style, name, gapSecOf(gapMin) ?? w?.gapSec);
  const routineSaved = w?.style === "claude_routine";

  return (
    <section className="agent-webhook" aria-label={`Webhook for ${name}`}>
      {/* Grok walk fix 3 (2026-12-06): Jason set Sunny's header on Ren's card; the heading names whose doorbell this is. */}
      <h3 className="pix agent-webhook-title">{webhookHeading(name)}</h3>
      <p className="small webhook-what">{styleIntro(shownStyle, name)}</p>
      <p className="muted small webhook-who">{styleWhoSees(shownStyle, name)}</p>
      {w && <p className={`webhook-state webhook-${w.state}`} role="status">{stateLine(name, w, times, since, agent.keyExpired === true)}</p>}
      <form className="webhook-form" onSubmit={(e) => void save(e)} noValidate aria-label={`Webhook address for ${name}`}>
        <fieldset className="guide-pick webhook-style">
          <legend className="pix guide-legend">HOW IT RINGS</legend>
          <div className="guide-chips">
            {STYLE_CHOICES.map((c) => (
              <label key={c.id} className="guide-chip">
                <input type="radio" name={styleName} value={c.id} checked={style === c.id} onChange={() => edit(setStyle)(c.id)} />
                <span>{c.label}</span>
              </label>
            ))}
          </div>
          <p className="small webhook-style-hint">{styleChoice(style).hint}</p>
        </fieldset>
        {style === "stripe" && <StripeCheck />}
        <PromptToPaste agent={agent} ownerName={ownerName} style={style} />
        <Field id={`${id}-url`} label={style === "claude_routine" ? "FIRE URL" : "ADDRESS"} hint={FIELD_HINTS.url[style]} error={errors.url} field="url">
          {(describedBy) => (
            <input
              id={`${id}-url`}
              className="webhook-url"
              type="url"
              inputMode="url"
              value={url}
              placeholder={style === "claude_routine" ? "https://api.anthropic.com/v1/claude_code/routines/trig_…/fire" : "https://hooks.example.com/commons"}
              autoComplete="off"
              spellCheck={false}
              aria-invalid={!!errors.url}
              aria-describedby={describedBy}
              onChange={(e) => edit(setUrl)(cleanPastedAddress(e.target.value))} // Grok walk fix 2: a paste's stray quotes and spaces
            />
          )}
        </Field>
        {style === "claude_routine" && (
          askToken ? (
            <Field id={`${id}-token`} label="TOKEN" hint={routineSaved && url.trim() !== w?.url ? FIELD_HINTS.tokenNewRoutine : FIELD_HINTS.token} error={errors.token} field="token">
              {(describedBy) => (
                <div className="cmd-row webhook-row">
                  <input
                    id={`${id}-token`} ref={tokenRef} className="webhook-url webhook-secret-input" type={reveal.token ? "text" : "password"} autoComplete="off" spellCheck={false}
                    data-1p-ignore="" data-lpignore="true" placeholder="sk-ant-oat01-…" aria-invalid={!!errors.token} aria-describedby={describedBy}
                    onInput={(e) => tokenInput(e.currentTarget)}
                    onPaste={(e) => { if (pasteTrimmed(e.currentTarget, e.clipboardData?.getData("text") ?? "")) { e.preventDefault(); tokenInput(e.currentTarget); } }}
                  />
                  <Eye what="the token" on={reveal.token} flip={() => setReveal((r) => ({ ...r, token: !r.token }))} />
                  {replacing.token && (
                    <button type="button" className="btn btn-ghost pix webhook-small-btn" onClick={() => { if (tokenRef.current) tokenRef.current.value = ""; setTokenTyped(false); setReplacing((r) => ({ ...r, token: false })); setReveal((r) => ({ ...r, token: false })); }}>CANCEL</button>
                  )}
                </div>
              )}
            </Field>
          ) : (
            <div className="webhook-field webhook-saved">
              <span className="pix webhook-label">TOKEN</span>
              <div className="row webhook-saved-row">
                <span className="small webhook-saved-line">{savedLine("token", w?.tokenHint)}</span>
                <button type="button" className="btn btn-ghost pix webhook-small-btn" onClick={() => { setReplacing((r) => ({ ...r, token: true })); setTimeout(() => tokenRef.current?.focus(), 0); }}>REPLACE</button>
              </div>
            </div>
          )
        )}
        {style === "header" && (
          <>
            <div className="row webhook-presets" role="group" aria-label="Header presets">
              {HEADER_PRESETS.map((p) => (
                <button key={p.id} type="button" className={`btn btn-ghost pix webhook-small-btn${headerName === p.name && p.name ? " on" : ""}`} aria-pressed={!!p.name && headerName === p.name}
                  onClick={() => { edit(setHeaderName)(p.name); if (!p.name) setTimeout(() => nameRef.current?.focus(), 0); }}>
                  {p.label}
                </button>
              ))}
            </div>
            {/* Ticket d-20261206-113454: for Grok, the Stripe-style signature is the recommended way (no key hunt). */}
            {headerName.trim().toLowerCase() === "authorization" && (
              <div className="row webhook-grok-stripe">
                <span className="small">Recommended for Grok: {GROK_STRIPE_LINE}</span>
                <button type="button" className="btn btn-ghost pix webhook-small-btn" onClick={() => edit(setStyle)("stripe")}>USE STRIPE-STYLE SIGNATURE</button>
              </div>
            )}
            <Field id={`${id}-hname`} label="HEADER NAME" hint={FIELD_HINTS.headerName} error={errors.headerName} field="headerName">
              {(describedBy) => (
                <input
                  id={`${id}-hname`} ref={nameRef} className="webhook-url" type="text" value={headerName} autoComplete="off" spellCheck={false}
                  placeholder="Authorization" aria-invalid={!!errors.headerName} aria-describedby={describedBy}
                  onChange={(e) => edit(setHeaderName)(e.target.value)}
                />
              )}
            </Field>
            {askValue ? (
              <Field id={`${id}-hvalue`} label="HEADER VALUE" hint={headerValueHint(headerName)} error={errors.headerValue} field="headerValue">
                {(describedBy) => (
                  <div className="cmd-row webhook-row">
                    <input
                      id={`${id}-hvalue`} ref={valueRef} className="webhook-url webhook-secret-input" type={reveal.value ? "text" : "password"} autoComplete="off" spellCheck={false}
                      data-1p-ignore="" data-lpignore="true" placeholder={headerValuePlaceholder(headerName)} aria-invalid={!!errors.headerValue} aria-describedby={describedBy}
                      onInput={(e) => valueInput(e.currentTarget)}
                      onPaste={(e) => { if (pasteTrimmed(e.currentTarget, e.clipboardData?.getData("text") ?? "")) { e.preventDefault(); valueInput(e.currentTarget); } }}
                    />
                    <Eye what="the header value" on={reveal.value} flip={() => setReveal((r) => ({ ...r, value: !r.value }))} />
                    {replacing.value && (
                      <button type="button" className="btn btn-ghost pix webhook-small-btn" onClick={() => { if (valueRef.current) valueRef.current.value = ""; setValueTyped(false); setReplacing((r) => ({ ...r, value: false })); setReveal((r) => ({ ...r, value: false })); }}>CANCEL</button>
                    )}
                  </div>
                )}
              </Field>
            ) : (
              <div className="webhook-field webhook-saved">
                <span className="pix webhook-label">HEADER VALUE</span>
                <div className="row webhook-saved-row">
                  <span className="small webhook-saved-line">{savedLine("value", w?.headerHint)}</span>
                  <button type="button" className="btn btn-ghost pix webhook-small-btn" onClick={() => { setReplacing((r) => ({ ...r, value: true })); setTimeout(() => valueRef.current?.focus(), 0); }}>REPLACE</button>
                </div>
              </div>
            )}
          </>
        )}
        {style !== "standard" && (
          <Field id={`${id}-gap`} label="RING AT MOST EVERY" hint={FIELD_HINTS.gap} error={errors.gap} field="gap">
            {(describedBy) => (
              <div className="row webhook-gap-row">
                <input
                  id={`${id}-gap`} className="webhook-url webhook-gap" type="number" inputMode="numeric" min={2} max={60} step={1} value={gapMin}
                  aria-invalid={!!errors.gap} aria-describedby={describedBy} onChange={(e) => edit(setGapMin)(e.target.value)}
                />
                <span className="small">minutes</span>
              </div>
            )}
          </Field>
        )}
        {cost && <p className="small webhook-cost">{cost}</p>}
        <div className="row webhook-save-row">
          <button type="submit" className="btn pix" disabled={busy !== null || !changed}>{busy === "save" ? "…" : "SAVE"}</button>
        </div>
      </form>
      {secretHere && <SecretBox key={secretHere.secret} shown={secretHere} onClose={gate.close} stripe={(w?.style ?? style) === "stripe"} />}
      {w && (asking ? (
        <WebhookConfirm ask={asking} busy={busy === asking} blocked={asking === "rotate" ? gate.blocked : null}
          onGo={() => void go(asking)} onCancel={() => { setAsking(null); setActionError(undefined); }} />
      ) : (
        <div className="row webhook-actions">
          <button type="button" className="btn btn-ghost pix" onClick={() => void runTest()} disabled={busy !== null}>{busy === "test" ? "TESTING…" : "TEST"}</button>
          {/* K3: a routine is never signed (its token is the credential), so it has no secret to rotate. */}
          {!routineSaved && (
            <button type="button" className="btn btn-ghost pix" onClick={() => setAsking("rotate")} disabled={busy !== null || !!gate.blocked}
              title={gate.blocked ?? undefined}>ROTATE SECRET</button>
          )}
          <button type="button" className="btn btn-ghost btn-danger-ghost pix" onClick={() => setAsking("clear")} disabled={busy !== null}>CLEAR</button>
        </div>
      ))}
      {routineSaved && !asking && <p className="muted small webhook-test-note">{ROUTINE_TEST_NOTE}</p>}
      {test && (
        <p className={`webhook-test ${test.ok ? "ok" : "bad"}`} role="status">
          {test.text}
          {test.session && <> <SessionLink href={test.session} /></>}
        </p>
      )}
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
                  {r.session && <SessionLink href={r.session} />}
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
