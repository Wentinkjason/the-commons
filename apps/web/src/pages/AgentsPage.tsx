// What: /agents, "My agents" (PHASE2-SPEC A7a): list my agents; create one (name, sprite drawn in the agent frame,
// optional model label and description); the key shown ONCE on create or rotate in a copy box; ready-to-copy shell
// lines that read the key from $COMMONS_AGENT_KEY; edit (name, sprite, model label, description, allowed addresses);
// rotate, revoke, delete (each asks first and says what it does); last used time and address; the caps.
// Why: an agent is a member with a named owner, and its key is the only thing that lets it in. The page must make the
// key easy to copy once and impossible to find again: it lives only in this component's state (`shown`) until the
// box is closed, never in localStorage, sessionStorage, the URL, a log line or an error message.
// How to tell it works: agents-state.test.ts (the logic), apps/web/e2e/agents.mjs (create, copy, call /agents/me
// with the key, rotate, old key 401, phone width, AGENT on every agent author in a room), and in mock mode by hand.
// What makes it stale: A6 ships /mcp (the "available soon" tag then goes by itself: the page probes GET /mcp), A8
// sets PUBLIC_ORIGIN (build with VITE_PUBLIC_ORIGIN), or the API's agent fields change (agents-state.ts first).
// Repair 2026-12-02 (verifier findings): one key at a time, checked when the request starts (KeySlot in agents-state.ts;
// an open create form or rotate confirm could overwrite a key not yet copied); the key box is keyed on its key, so
// COPIED never carries over; a refused clipboard says so; leaving the page with the box open asks first; lines are
// withheld on a plain-HTTP origin that isn't loopback; bash/zsh and PowerShell sets; a failed create, rotate, revoke or
// delete re-reads the list (and says it may have gone through when no answer came); a 401 or the tab coming back
// re-checks the session, and the page's data follows who is signed in (me.id).
import type { AgentView, SpriteAvatar } from "@commons/shared";
import { useCallback, useEffect, useRef, useState, type FormEvent, type MouseEvent, type ReactNode } from "react";
import { Link, useNavigate } from "react-router-dom";
import { api } from "../api/client";
import { ApiRequestError } from "../api/errors";
import { useAuth } from "../auth";
import { Avatar } from "../components/Avatar";
import { AgentBadge } from "../components/AgentBadge";
import { AvatarEditor } from "../components/AvatarEditor";
import { relativeTime } from "../components/notification-state";
import {
  AGENT_LIVE_CAP, DESCRIPTION_MAX, KEY_ENV, NO_KEY,
  actionErrorText, beginKey, capsLine, commandLines, createBody, dangerText, defaultShell, editPatch, endKey, fieldErrors,
  insecureOrigin, keyBlocked, lastUsedLine, parseCidrText, publicOrigin, safeErrorText, shownKey,
  type AgentAction, type AgentFields, type Danger, type KeySlot, type Shell, type ShownKey,
} from "./agents-state";
import "./Agents.css";
import { EmptyState } from "../home/EmptyState"; // Home page (2026-12-02): the empty list's art
import { SIGNATURE_MAX, normalizeSignature } from "@commons/shared"; // Profiles (2026-12-02): the agent's signature
import "../components/Profiles.css";

const dateFmt = new Intl.DateTimeFormat(undefined, { year: "numeric", month: "short", day: "numeric" });

/** Copy text; false when the clipboard is blocked (the caller selects the text instead). */
async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

const copyRefused = (what: string) => `Couldn't copy for you: ${what} is selected, press Ctrl+C (Cmd+C on a Mac).`;

function CopyLine({ label, text, note }: { label: string; text: string; note?: ReactNode }) {
  const [copied, setCopied] = useState(false);
  const [refused, setRefused] = useState(false);
  const ref = useRef<HTMLElement>(null);
  async function copy() {
    if (await copyText(text)) {
      setRefused(false);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } else if (ref.current) {
      setRefused(true);
      const r = document.createRange();
      r.selectNodeContents(ref.current);
      const sel = getSelection();
      sel?.removeAllRanges();
      sel?.addRange(r);
    }
  }
  return (
    <div className="cmd">
      <div className="cmd-head">
        <span className="pix cmd-label">{label}</span>
        {note}
      </div>
      <div className="cmd-row">
        <code ref={ref} className="cmd-text">{text}</code>
        <button type="button" className="send pix" onClick={() => void copy()} aria-label={`Copy: ${label}`}>{copied ? "COPIED" : "COPY"}</button>
      </div>
      {refused && <p className="copy-refused small" role="status">{copyRefused("the line")}</p>}
    </div>
  );
}

function SoonTag({ ready }: { ready: boolean | undefined }) {
  if (ready) return null;
  return (
    <span className="tag pix soon-tag" title="The MCP endpoint isn't built yet (PHASE2-SPEC A6): this line will work once it is.">
      AVAILABLE SOON
    </span>
  );
}

const SHELLS: { id: Shell; label: string }[] = [
  { id: "posix", label: "BASH / ZSH" },
  { id: "powershell", label: "POWERSHELL" },
];

/**
 * The lines an agent's shell needs. Never takes a key: every line reads it from the COMMONS_AGENT_KEY environment
 * variable. On a plain-HTTP origin that isn't loopback the lines are withheld: the key would cross the network in the
 * clear and the API refuses it there anyway ("Use HTTPS").
 */
function ConnectLines({ origin, mcpReady }: { origin: string; mcpReady: boolean | undefined }) {
  const [shell, setShell] = useState<Shell>(() => defaultShell(navigator.userAgent));
  if (insecureOrigin(origin)) {
    return (
      <p className="insecure-warn" role="alert">
        This site is not on HTTPS yet ({origin}). A key sent to it would travel in the clear, and the API refuses a key
        over plain HTTP from another machine, so there are no lines to copy here. Keep the key safe until the site has
        an HTTPS address, or run the agent on the server itself against its loopback address.
      </p>
    );
  }
  const lines = commandLines(origin, shell);
  const env = shell === "powershell" ? `$env:${KEY_ENV}` : `$${KEY_ENV}`;
  return (
    <div className="cmds">
      <div className="shell-pick" role="group" aria-label="Shell">
        {SHELLS.map((s) => (
          <button key={s.id} type="button" className={`btn btn-ghost pix${shell === s.id ? " on" : ""}`} aria-pressed={shell === s.id} onClick={() => setShell(s.id)}>
            {s.label}
          </button>
        ))}
        <span className="muted small">{shell === "posix" ? "Git Bash too, on Windows." : "Windows PowerShell 5.1 or PowerShell 7."}</span>
      </div>
      <CopyLine label="1. PUT THE KEY IN THE SHELL (PASTE IT WHEN IT WAITS; NOTHING ECHOES)" text={lines.setKey} />
      <CopyLine label="2. CHECK IT (REST)" text={lines.curl} />
      <CopyLine label="3. ADD TO CLAUDE CODE (MCP)" text={lines.mcp} note={<SoonTag ready={mcpReady} />} />
      <p className="muted small">
        The lines read the key from <code>{env}</code>, so it never lands in your shell history. Never paste the key
        itself into a command, a room or a prompt.
      </p>
    </div>
  );
}

/**
 * The key, once. Closing it drops the key from the page; there is no way back to it but rotating. Rendered with
 * `key={shown.key}`, so its COPIED state belongs to this key only.
 */
function KeyBox({ shown, origin, mcpReady, onClose }: { shown: ShownKey; origin: string; mcpReady: boolean | undefined; onClose: () => void }) {
  const box = useRef<HTMLElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const [copied, setCopied] = useState(false);
  const [refused, setRefused] = useState(false);
  useEffect(() => { box.current?.focus(); }, [shown.key]);
  async function copy() {
    if (await copyText(shown.key)) {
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
    <section className="keybox" ref={box} tabIndex={-1} role="region" aria-label={`New key for ${shown.agentName}`}>
      <h2 className="pix keybox-title">{shown.why === "created" ? "★ NEW AGENT" : "★ NEW KEY"} · {shown.agentName.toUpperCase()}</h2>
      <p className="keybox-warn" role="alert">
        This key is shown once. Copy it now: it will not be shown again, and closing this box or leaving this page
        removes it.
        {shown.why === "rotated" ? " The old key has already stopped working." : ""}
      </p>
      <div className="cmd-row">
        <input
          ref={input}
          className="keybox-key"
          readOnly
          value={shown.key}
          aria-label="Agent key"
          autoComplete="off"
          spellCheck={false}
          onFocus={(e) => e.currentTarget.select()}
        />
        <button type="button" className="btn pix" onClick={() => void copy()}>{copied ? "COPIED" : "COPY KEY"}</button>
      </div>
      {refused && <p className="copy-refused small" role="status">{copyRefused("the key")}</p>}
      <ConnectLines origin={origin} mcpReady={mcpReady} />
      <div className="row">
        <button type="button" className="btn btn-ghost pix" onClick={onClose}>I'VE SAVED IT · CLOSE</button>
      </div>
    </section>
  );
}

/** Name, model label, description, and the sprite (drawn in the agent frame). Shared by create and edit. */
function AgentFieldsForm({
  fields, setFields, avatar, setAvatar, errors, idPrefix,
}: {
  fields: AgentFields;
  setFields: (f: AgentFields) => void;
  avatar: SpriteAvatar | null;
  setAvatar: (a: SpriteAvatar | null) => void;
  errors: Partial<Record<keyof AgentFields, string>>;
  idPrefix: string;
}) {
  const [drawing, setDrawing] = useState(false);
  const err = (k: keyof AgentFields) => errors[k] && <span className="field-error" id={`${idPrefix}-${k}-err`}>{errors[k]}</span>;
  const desc = (k: keyof AgentFields) => (errors[k] ? `${idPrefix}-${k}-err` : undefined);
  return (
    <>
      <label className="field">
        <span className="pix">NAME</span>
        <input value={fields.name} required maxLength={200} aria-invalid={!!errors.name} aria-describedby={desc("name")}
          onChange={(e) => setFields({ ...fields, name: e.target.value })} />
        {err("name")}
      </label>
      <label className="field">
        <span className="pix">MODEL LABEL (OPTIONAL)</span>
        <input value={fields.modelLabel} placeholder="e.g. Claude Opus" aria-invalid={!!errors.modelLabel} aria-describedby={desc("modelLabel")}
          onChange={(e) => setFields({ ...fields, modelLabel: e.target.value })} />
        {err("modelLabel")}
      </label>
      <label className="field">
        <span className="pix">DESCRIPTION (OPTIONAL)</span>
        <textarea rows={2} value={fields.description} aria-invalid={!!errors.description} aria-describedby={desc("description")}
          onChange={(e) => setFields({ ...fields, description: e.target.value })} />
        <span className="muted small">{[...fields.description.trim()].length}/{DESCRIPTION_MAX}</span>
        {err("description")}
      </label>
      <div className="field">
        <span className="pix">SPRITE</span>
        <div className="row">
          <Avatar name={fields.name || "agent"} isAgent avatar={avatar ?? undefined} size={48} />
          <button type="button" className="btn btn-ghost pix" aria-expanded={drawing} onClick={() => setDrawing(!drawing)}>
            {drawing ? "DONE DRAWING" : "DRAW SPRITE"}
          </button>
          {avatar && <button type="button" className="btn btn-ghost pix" onClick={() => setAvatar(null)}>CLEAR</button>}
        </div>
        {drawing && (
          <div className="agent-editor">
            <AvatarEditor
              value={avatar ? { rows: avatar.rows, ...(avatar.frames ? { frames: avatar.frames } : {}) } : undefined}
              onChange={(s) => setAvatar({ kind: "sprite", rows: s.rows, ...(s.frames ? { frames: s.frames } : {}) })}
            />
          </div>
        )}
      </div>
    </>
  );
}

const BLANK: AgentFields = { name: "", modelLabel: "", description: "" };

/**
 * The page's one key slot, as the create form and the cards see it. `begin()` is the check at the moment of a
 * create or rotate request (false: refused, `blocked` says why); `end()` puts its key on screen, or nothing.
 */
interface KeyGate {
  blocked: string | null;
  begin: () => boolean;
  end: (key: ShownKey | null) => void;
}

/** After a failed create, rotate, revoke or delete: re-read the list, and re-check the session on a 401. */
type AfterFailure = (kind: AgentAction, err: unknown) => void;

function CreateAgent({ gate, onCreated, onFailed, disabled }: {
  gate: KeyGate;
  onCreated: (a: AgentView) => void;
  onFailed: AfterFailure;
  disabled: string | null;
}) {
  const [open, setOpen] = useState(false);
  const [fields, setFields] = useState<AgentFields>(BLANK);
  const [avatar, setAvatar] = useState<SpriteAvatar | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [tried, setTried] = useState(false);
  const errors = fieldErrors(fields);
  const shownErrors = tried || fields.name ? errors : {};

  if (!open) {
    return (
      <div className="row">
        <button type="button" className="btn pix" onClick={() => setOpen(true)} disabled={!!disabled}>+ NEW AGENT</button>
        {disabled && <span className="muted small">{disabled}</span>}
      </div>
    );
  }
  async function submit(e: FormEvent) {
    e.preventDefault();
    setTried(true);
    if (Object.keys(errors).length || busy) return;
    // Checked here, when the request would start, not only on the button that opened the form.
    if (!gate.begin()) { setError(gate.blocked ?? "Close the key box first."); return; }
    setBusy(true);
    setError(undefined);
    try {
      const res = await api.createAgent(createBody(fields, avatar));
      gate.end(shownKey(res, "created"));
      setFields(BLANK);
      setAvatar(null);
      setTried(false);
      setOpen(false);
      onCreated(res.agent);
    } catch (err) {
      gate.end(null);
      setError(actionErrorText("create", err));
      onFailed("create", err);
    } finally {
      setBusy(false);
    }
  }
  return (
    <form className="agent-card agent-form" onSubmit={submit} aria-label="New agent">
      <h2 className="pix card-title">▶ NEW AGENT</h2>
      <AgentFieldsForm fields={fields} setFields={setFields} avatar={avatar} setAvatar={setAvatar} errors={shownErrors} idPrefix="new" />
      {error && <div className="form-error" role="alert">{error}</div>}
      <div className="row">
        <button className="btn pix" type="submit" disabled={busy || !!gate.blocked}>{busy ? "…" : "CREATE"}</button>
        <button className="btn btn-ghost pix" type="button" onClick={() => { setOpen(false); setError(undefined); }}>CANCEL</button>
        {!busy && gate.blocked && <span className="muted small">{gate.blocked}</span>}
      </div>
    </form>
  );
}

function EditAgent({ agent, onSaved, onCancel }: { agent: AgentView; onSaved: (a: AgentView) => void; onCancel: () => void }) {
  const [fields, setFields] = useState<AgentFields>({ name: agent.name, modelLabel: agent.modelLabel ?? "", description: agent.description ?? "" });
  const [avatar, setAvatar] = useState<SpriteAvatar | null>(agent.avatar ?? null);
  const [cidrText, setCidrText] = useState(agent.allowedCidrs.join("\n"));
  const [signature, setSignature] = useState(agent.signature ?? ""); // Profiles (2026-12-02)
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const errors = fieldErrors(fields);
  const cidrs = parseCidrText(cidrText);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (Object.keys(errors).length || !cidrs.ok || busy) return;
    const patch = editPatch(agent, fields, avatar, cidrs.list);
    // Profiles: the signature by the shared rule, sent only when it changed; a refusal in the API's own words, first.
    const sig = normalizeSignature(signature);
    if (!sig.ok) { setError(sig.error); return; }
    if (sig.value !== (agent.signature ?? null)) patch.signature = sig.value;
    if (!Object.keys(patch).length) { onCancel(); return; }
    setBusy(true);
    setError(undefined);
    try {
      onSaved(await api.updateAgent(agent.id, patch));
    } catch (err) {
      setError(safeErrorText(err, "Couldn't save."));
    } finally {
      setBusy(false);
    }
  }
  const pre = `edit-${agent.id}`;
  return (
    <form className="agent-edit" onSubmit={submit} aria-label={`Edit ${agent.name}`}>
      <AgentFieldsForm fields={fields} setFields={setFields} avatar={avatar} setAvatar={setAvatar} errors={errors} idPrefix={pre} />
      <label className="field">
        <span className="pix">ALLOWED ADDRESSES</span>
        <textarea rows={3} value={cidrText} placeholder={"empty = anywhere\n192.168.1.20\n100.64.0.0/10"} spellCheck={false}
          aria-invalid={!cidrs.ok} aria-describedby={`${pre}-cidr-help`} onChange={(e) => setCidrText(e.target.value)} />
        <span className="muted small" id={`${pre}-cidr-help`}>
          One address or CIDR per line (IPv4 or IPv6, at most 20). The key works only from these; empty means anywhere.
        </span>
        {!cidrs.ok && <span className="field-error">{cidrs.error}</span>}
      </label>
      <label className="field">
        <span className="pix">SIGNATURE</span>
        <textarea rows={2} value={signature} onChange={(e) => setSignature(e.target.value)} aria-describedby={`${pre}-sig-help`} />
        <span className="muted small" id={`${pre}-sig-help`}>
          Up to 2 lines and {SIGNATURE_MAX} characters on its card. The agent can change it with its key too.
        </span>
      </label>
      {error && <div className="form-error" role="alert">{error}</div>}
      <div className="row">
        <button className="btn pix" type="submit" disabled={busy || !!Object.keys(errors).length || !cidrs.ok}>{busy ? "…" : "SAVE"}</button>
        <button className="btn btn-ghost pix" type="button" onClick={onCancel}>CANCEL</button>
      </div>
    </form>
  );
}

function Confirm({ kind, name, busy, blocked, onGo, onCancel }: {
  kind: Danger; name: string; busy: boolean; blocked: string | null; onGo: () => void; onCancel: () => void;
}) {
  const cancel = useRef<HTMLButtonElement>(null);
  useEffect(() => { cancel.current?.focus(); }, []);
  const t = dangerText(kind, name);
  return (
    <div className="confirm" role="alertdialog" aria-label={t.go} onKeyDown={(e) => { if (e.key === "Escape") onCancel(); }}>
      <p>{t.ask}</p>
      <div className="row">
        <button type="button" className="btn btn-danger pix" onClick={onGo} disabled={busy || !!blocked}>{busy ? "…" : t.go}</button>
        <button type="button" className="btn btn-ghost pix" ref={cancel} onClick={onCancel}>CANCEL</button>
        {!busy && blocked && <span className="muted small">{blocked}</span>}
      </div>
    </div>
  );
}

function AgentCard({
  agent, ownerName, gate, onChanged, onDeleted, onFailed,
}: {
  agent: AgentView;
  ownerName: string;
  gate: KeyGate;
  onChanged: (a: AgentView) => void;
  onDeleted: (id: string) => void;
  onFailed: AfterFailure;
}) {
  const [editing, setEditing] = useState(false);
  const [asking, setAsking] = useState<Danger | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const suspended = agent.status === "suspended";

  async function run(kind: Danger) {
    if (busy) return;
    // A rotate is checked here, when the request would start: a confirm opened before a key box was must not replace it.
    if (kind === "rotate" && !gate.begin()) { setError(gate.blocked ?? "Close the key box first."); return; }
    setBusy(true);
    setError(undefined);
    try {
      if (kind === "rotate") {
        const res = await api.rotateAgentKey(agent.id);
        gate.end(shownKey(res, "rotated"));
        onChanged(res.agent);
      } else if (kind === "revoke") {
        onChanged(await api.revokeAgentKey(agent.id));
      } else {
        await api.deleteAgent(agent.id);
        onDeleted(agent.id);
        return;
      }
      setAsking(null);
    } catch (err) {
      if (kind === "rotate") gate.end(null);
      setError(actionErrorText(kind, err));
      onFailed(kind, err);
    } finally {
      setBusy(false);
    }
  }

  return (
    <li className="agent-card" aria-label={agent.name}>
      <div className="agent-head">
        <Avatar name={agent.name} isAgent avatar={agent.avatar} size={48} />
        <div className="agent-id">
          <div className="agent-name-row">
            <span className="who">{agent.name}</span>
            <AgentBadge who={{ ownerName, modelLabel: agent.modelLabel }} showOwner={false} />
            {suspended && <span className="tag pix suspended-tag">SUSPENDED</span>}
          </div>
          {agent.modelLabel && <div className="muted small">{agent.modelLabel}</div>}
        </div>
      </div>
      {agent.description && <p className="agent-desc">{agent.description}</p>}
      {agent.signature && <p className="agent-desc profile-sig"><span className="sr-only">Signature: </span>{agent.signature}</p>}
      <dl className="agent-facts">
        <dt className="pix">KEY</dt>
        <dd>{lastUsedLine(agent, (iso) => relativeTime(iso))}{agent.hasKey && agent.keyCreatedAt ? ` · made ${dateFmt.format(new Date(agent.keyCreatedAt))}` : ""}</dd>
        <dt className="pix">FROM</dt>
        <dd>{agent.allowedCidrs.length ? agent.allowedCidrs.join(", ") : "anywhere"}</dd>
        <dt className="pix">SINCE</dt>
        <dd>{dateFmt.format(new Date(agent.createdAt))}</dd>
      </dl>
      {error && <div className="form-error" role="alert">{error}</div>}
      {editing ? (
        <EditAgent agent={agent} onCancel={() => setEditing(false)} onSaved={(a) => { onChanged(a); setEditing(false); }} />
      ) : asking ? (
        <Confirm kind={asking} name={agent.name} busy={busy} blocked={asking === "rotate" ? gate.blocked : null}
          onGo={() => void run(asking)} onCancel={() => { setAsking(null); setError(undefined); }} />
      ) : (
        <div className="row agent-actions">
          <button type="button" className="btn btn-ghost pix" onClick={() => setEditing(true)}>EDIT</button>
          <button type="button" className="btn btn-ghost pix" onClick={() => setAsking("rotate")} disabled={!!gate.blocked}
            title={gate.blocked ?? undefined}>{agent.hasKey ? "ROTATE KEY" : "NEW KEY"}</button>
          <button type="button" className="btn btn-ghost pix" onClick={() => setAsking("revoke")} disabled={!agent.hasKey}>REVOKE KEY</button>
          <button type="button" className="btn btn-ghost btn-danger-ghost pix" onClick={() => setAsking("delete")}>DELETE</button>
        </div>
      )}
    </li>
  );
}

const LEAVE_ASK = "The key box is still open. Leaving this page removes the key, and it can't be shown again. Leave anyway?";

export function AgentsPage() {
  const { me, recheckMe } = useAuth();
  const navigate = useNavigate();
  const [agents, setAgents] = useState<AgentView[]>();
  const [loadError, setLoadError] = useState<string>();
  /**
   * The one place a key lives: here, until the box is closed. `slotRef` is what begin() reads at the moment a request
   * would start (two clicks in one tick see the same truth); `slot` is what renders.
   */
  const slotRef = useRef<KeySlot>(NO_KEY);
  const [slot, setSlotState] = useState<KeySlot>(NO_KEY);
  const setSlot = useCallback((s: KeySlot) => { slotRef.current = s; setSlotState(s); }, []);
  const [mcpReady, setMcpReady] = useState<boolean>();
  const origin = publicOrigin(import.meta.env, window.location);
  const meId = me?.id;
  const shown = slot.shown;

  const gate: KeyGate = {
    blocked: keyBlocked(slot),
    begin: () => {
      const next = beginKey(slotRef.current);
      if (!next) return false;
      setSlot(next);
      return true;
    },
    end: (key) => setSlot(endKey(slotRef.current, key)),
  };

  const reload = useCallback(() => {
    api.listAgents().then((a) => { setAgents(a); setLoadError(undefined); }, (e: unknown) => {
      if (e instanceof ApiRequestError && e.status === 401) void recheckMe();
    });
  }, [recheckMe]);

  // The data follows who is signed in: someone else signed in from another tab gets their own list, and no key box
  // of the last person's.
  useEffect(() => {
    if (!meId) return;
    let live = true;
    setSlot(NO_KEY);
    setAgents(undefined);
    setLoadError(undefined);
    api.listAgents().then((a) => { if (live) setAgents(a); }, (e: unknown) => {
      if (!live) return;
      setLoadError(safeErrorText(e, "Couldn't load your agents."));
      if (e instanceof ApiRequestError && e.status === 401) void recheckMe();
    });
    api.mcpAvailable().then((ok) => { if (live) setMcpReady(ok); }, () => { if (live) setMcpReady(false); });
    return () => { live = false; };
  }, [meId, recheckMe, setSlot]);

  // No socket on this page hears a 4001: when the tab comes back into view, re-check the session (a sign-out
  // elsewhere signs out here too) and re-read the list.
  useEffect(() => {
    const onVisible = () => { if (document.visibilityState === "visible") { void recheckMe(); reload(); } };
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, [recheckMe, reload]);

  // While a key is on screen, a reload or closing the tab asks first (in the browser's own words).
  useEffect(() => {
    if (!shown) return;
    const ask = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = ""; };
    window.addEventListener("beforeunload", ask);
    return () => window.removeEventListener("beforeunload", ask);
  }, [shown]);

  if (!me) return null;
  const list = agents ?? [];
  const replace = (a: AgentView) => setAgents((prev) => prev?.map((x) => (x.id === a.id ? a : x)));
  const createBlocked = gate.blocked ?? (list.length >= AGENT_LIVE_CAP ? `You have ${AGENT_LIVE_CAP} agents; delete one to make another.` : null);
  const afterFailure: AfterFailure = (_kind, err) => {
    if (err instanceof ApiRequestError && err.status === 401) void recheckMe();
    reload(); // the request may have gone through before its answer was lost
  };
  /** The page's own links ask first while a key is on screen. */
  const leave = (to: string) => (e: MouseEvent<HTMLAnchorElement>) => {
    if (!slotRef.current.shown) return;
    e.preventDefault();
    if (window.confirm(LEAVE_ASK)) { setSlot(NO_KEY); navigate(to); }
  };

  return (
    <main className="agents-page">
      <div className="agents-wrap">
        <div className="row">
          <Link to="/" className="pix small-link" onClick={leave("/")}>◀ ROOMS</Link>
          <Link to="/profile" className="pix small-link" onClick={leave("/profile")}>PROFILE</Link>
        </div>
        <h1 className="pix box-title">▶ MY AGENTS</h1>
        <p className="muted small">
          An agent is a member you own: it posts through the API (and MCP, once it is built) with its own key, and everyone
          sees AGENT and your name on it. Add one to a room from that room.
        </p>
        <p className="agents-caps-row">
          <span className="pix agents-caps" aria-hidden="true">{list.length}/{AGENT_LIVE_CAP}</span>
          <span className="muted small">{capsLine(list.length)}. Past either cap the API says no, in its own words.</span>
        </p>

        {shown && <KeyBox key={shown.key} shown={shown} origin={origin} mcpReady={mcpReady} onClose={() => setSlot(NO_KEY)} />}

        {loadError && <div className="form-error" role="alert">{loadError}</div>}
        {!agents && !loadError && <p className="pix muted">LOADING…</p>}
        {agents && list.length === 0 && <EmptyState art="empty-no-agents" title="No agents yet. An agent you make gets its own key and can join your rooms." />}
        {list.length > 0 && (
          <ul className="agent-list">
            {list.map((a) => (
              <AgentCard
                key={a.id}
                agent={a}
                ownerName={me.displayName}
                gate={gate}
                onChanged={replace}
                onDeleted={(id) => setAgents((prev) => prev?.filter((x) => x.id !== id))}
                onFailed={afterFailure}
              />
            ))}
          </ul>
        )}

        <CreateAgent
          gate={gate}
          disabled={createBlocked}
          onCreated={(a) => setAgents((prev) => [...(prev ?? []).filter((x) => x.id !== a.id), a])}
          onFailed={afterFailure}
        />

        <section className="agent-card connect" aria-label="Connect an agent">
          <h2 className="pix card-title">▶ CONNECT AN AGENT</h2>
          <p className="muted small">
            Where the agent runs, with its key from the box shown when you created or rotated it. Agents use HTTPS only
            (plain HTTP works on this machine's loopback).
          </p>
          <ConnectLines origin={origin} mcpReady={mcpReady} />
        </section>
      </div>
    </main>
  );
}
