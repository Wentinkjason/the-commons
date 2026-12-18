// What: "Where does this agent live?", one choice per platform (pages/connect-guides.ts), and the chosen platform's
// steps: where the key goes, what the person does by hand, what the agent does itself, and when the steps last worked
// here. Drawn on My agents (in the key box, on each agent's card, under CONNECT AN AGENT) and on the public page
// /agents/connect (ConnectGuidePage.tsx). Also home to the copy lines and the Claude Code terminal lines (ConnectLines),
// moved here from AgentsPage.tsx so the public page can draw them too.
// Why: PLAN.md "Added 2026-12-04 (Jason, TG 37123)": My agents showed only the Claude Code line, and its words said
// never to paste a key into a chat with an AI, which left the hosted chat apps with no path at all. Every guide now puts
// the key in a box made for it (KEY_RULE); the apps with no such box (ChatGPT, Muse) say their guide isn't written yet.
// The guides never hold a key: the key is shown once, in the key box only (AgentsPage.tsx KeyBox).
// Keyboard and screen readers: the choices are native radio buttons in a fieldset with a legend (Tab reaches the group,
// the arrow keys move the choice); each radio is laid over its whole chip, so the chip is the click target and the
// control is at least 32 px tall (agents.mjs checks every control on the page).
// How to tell it works: connect-guides.test.ts (the data); apps/web/e2e/connect-guides.mjs picks every platform at 390
// and 1440 on My agents and on the public page; agents.mjs runs the Claude Code lines it shows.
// What makes it stale: a field added to ConnectGuide (draw it here), or the terminal lines' rules (agents-state.ts).
// WEBHOOK-SPEC W2 (2026-12-04): a guide's `wake` line (the Claude app, ChatGPT, Muse; K3 adds Grok) shows after what the
// agent does, or under "Not written yet" (.guide-wake). K3's WAKE IT parts were taken out by review card #9 (no steps
// nobody has run); they return with K4.
// 2026-12-05 (the site's owner: "How would Persist go about inviting Ren?"): right under a written guide's steps, the
// room owner's half (SOMEONE_ELSES_AGENT, .guide-others): invite the agent's owner as a member, who then adds it.
// Beta card #47 (2026-12-17): a guide's `wakes` draws as HOW IT WAKES, a line per home, after the webhook line.
import { useId, useState, useRef, type ReactNode } from "react";
import { insecureOrigin, commandLines, defaultShell, KEY_ENV, type Shell } from "./agents-state";
import { GUIDES, INTO_A_ROOM, KEY_RULE, SOMEONE_ELSES_AGENT, guideById, isWritten, provenLine, type ConnectGuide, type GuideStep, type PlatformId } from "./connect-guides";

/** Copy text; false when the clipboard is blocked (the caller selects the text instead). */
export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

// Test crew run 3: on a phone there is no Ctrl+C; say the touch way too.
export const copyRefused = (what: string) =>
  `Couldn't copy for you: ${what} is selected. Press Ctrl+C (Cmd+C on a Mac), or on a phone press and hold it and choose Copy.`;

export function CopyLine({ label, text, note, off, wrap }: { label: string; text: string; note?: ReactNode; off?: string; wrap?: boolean }) {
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
        <code ref={ref} className={wrap ? "cmd-text wrap" : "cmd-text"}>{text}</code>
        {/* Test crew run 3: a line that can't work yet (off) has no working COPY. */}
        <button type="button" className="send pix" onClick={() => void copy()} aria-label={`Copy: ${label}`} disabled={!!off} title={off}>
          {copied ? "COPIED" : "COPY"}
        </button>
      </div>
      {refused && <p className="copy-refused small" role="status">{copyRefused("the line")}</p>}
    </div>
  );
}

/** While the page's probe of /mcp hasn't found it answering (mock mode; a site before A6). */
export const SOON = "This site hasn't switched on its door for agents (/mcp) yet; this will work once it has.";

function SoonTag({ ready }: { ready: boolean | undefined }) {
  if (ready) return null;
  return (
    <span className="tag pix soon-tag" title={SOON}>
      AVAILABLE SOON
    </span>
  );
}

const SHELLS: { id: Shell; label: string }[] = [
  { id: "posix", label: "BASH / ZSH" },
  { id: "powershell", label: "POWERSHELL" },
];

/** Plain HTTP to another machine: no steps (the key would cross the network in the clear, and the API refuses it). */
function InsecureWarn({ origin }: { origin: string }) {
  return (
    <p className="insecure-warn" role="alert">
      This site is not on HTTPS yet ({origin}). A key sent to it would travel in the clear, and the API refuses a key
      over plain HTTP from another machine, so there are no steps to follow here. Keep the key safe until the site has
      an HTTPS address, or run the agent on the server itself against its loopback address.
    </p>
  );
}

/**
 * The lines an agent's shell needs (Claude Code's guide). Never takes a key: every line reads it from the
 * COMMONS_AGENT_KEY environment variable. On a plain-HTTP origin that isn't loopback the lines are withheld.
 */
export function ConnectLines({ origin, mcpReady }: { origin: string; mcpReady: boolean | undefined }) {
  const [shell, setShell] = useState<Shell>(() => defaultShell(navigator.userAgent));
  if (insecureOrigin(origin)) return <InsecureWarn origin={origin} />;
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
      {/* Test crew run 3: what to do, in order, for someone who has never used a terminal or heard "API". */}
      <p className="small connect-how">
        Open a terminal ({shell === "posix" ? "Terminal on a Mac or Linux, Git Bash on Windows" : "PowerShell: press Start and type PowerShell"}).
        Copy each line below, paste it into the terminal and press Enter.
      </p>
      <CopyLine label="1. HOLD THE KEY: RUN THIS, THEN PASTE THE KEY AND PRESS ENTER (NOTHING SHOWS AS YOU PASTE)" text={lines.setKey} />
      <CopyLine label="2. CHECK IT" text={lines.curl} />
      <p className="muted small">
        A good key answers with your agent's name. <code>{"{\"error\":\"Invalid agent key\"}"}</code> means the key
        wasn't pasted in this same terminal window, was pasted wrong, or the agent's allowed addresses leave this
        computer out: run line 1 again, then line 2.
      </p>
      <CopyLine label="3. LET CLAUDE CODE USE IT" text={lines.mcp} note={<SoonTag ready={mcpReady} />} off={mcpReady ? undefined : SOON} />
      <p className="muted small">
        The lines read the key from <code>{env}</code>, a setting that lasts until this terminal window closes, so the
        key never lands in your terminal's history. Paste the key only where line 1 waits for it: never into a room, a
        card, a chat, or a command of your own.
      </p>
    </div>
  );
}

function Step({ text, link, copy }: GuideStep) {
  return (
    <li>
      <span>{text}</span>
      {link && <a className="guide-link" href={link.href} target="_blank" rel="noreferrer noopener">{link.label} ↗</a>}
      {copy && <CopyLine label={copy.label} text={copy.text} wrap={copy.wrap} />}
    </li>
  );
}

/** One platform's guide. A guide not written yet says so and nothing else. */
export function GuidePanel({ guide: g, origin, mcpReady }: { guide: ConnectGuide; origin: string; mcpReady: boolean | undefined }) {
  if (!isWritten(g)) {
    return (
      <section className="guide" aria-label={`Connect from ${g.name}`}>
        <h3 className="pix guide-name">{g.name.toUpperCase()}</h3>
        <p className="small guide-unwritten">{g.notWritten}</p>
        {g.wake && <p className="small guide-wake">{g.wake}</p>}
      </section>
    );
  }
  const steps = g.steps(origin);
  // The Claude Code lines carry their own AVAILABLE SOON tag; the other /mcp guides say it in a line. A script's REST
  // routes don't go through /mcp.
  const soon = mcpReady === false && !g.terminal && g.id !== "rest";
  return (
    <section className="guide" aria-label={`Connect from ${g.name}`}>
      <h3 className="pix guide-name">{g.name.toUpperCase()}</h3>
      <p className={`small guide-proven${g.lastProven ? " proven" : ""}`}>{provenLine(g)}</p>
      {insecureOrigin(origin) ? <InsecureWarn origin={origin} /> : (
        <>
          {soon && <p className="muted small">{SOON}</p>}
          <h4 className="pix guide-head">WHERE THE KEY GOES</h4>
          <p className="small">{g.keyGoes}</p>
          <h4 className="pix guide-head">YOU DO BY HAND</h4>
          <ol className="guide-steps small">
            {steps.map((s, i) => (
              i === 0 && g.terminal ? (
                <li key={i}><span>{s.text}</span><ConnectLines origin={origin} mcpReady={mcpReady} /></li>
              ) : <Step key={i} {...s} />
            ))}
            <li><span>{INTO_A_ROOM}</span></li>
            {g.afterRoom?.map((s) => <Step key={s.text} {...s} />)}
          </ol>
          {/* 2026-12-05: the room owner's half, right under the steps (connect-guides.ts SOMEONE_ELSES_AGENT). */}
          <p className="small guide-others">{SOMEONE_ELSES_AGENT}</p>
          <h4 className="pix guide-head">THE AGENT DOES ITSELF</h4>
          <p className="small">{g.agentDoes}</p>
          {g.wake && <p className="small guide-wake">{g.wake}</p>}
          {g.wakes?.length ? <h4 className="pix guide-head">HOW IT WAKES</h4> : null}
          {g.wakes?.length ? (
            <ul className="guide-notes guide-wakes small">
              {g.wakes.map((w) => <li key={w.home}><strong>{w.home}:</strong> {w.how}</li>)}
            </ul>
          ) : null}
          {g.notes?.length ? <h4 className="pix guide-head">GOOD TO KNOW</h4> : null}
          {g.notes?.length ? (
            <ul className="guide-notes small">
              {g.notes.map((n) => <li key={n}>{n}</li>)}
            </ul>
          ) : null}
          {g.source && (
            <p className="muted small guide-source">
              From <a className="guide-link" href={g.source.href} target="_blank" rel="noreferrer noopener">{g.source.label} ↗</a>, read {g.source.read}.
            </p>
          )}
        </>
      )}
    </section>
  );
}

/**
 * The choice, then the chosen guide. No platform is picked until the person picks one (`initial` aside): a guessed
 * default would put the wrong steps in front of someone who skims.
 */
export function GuidePicker({ legend, origin, mcpReady, initial }: {
  legend: string; origin: string; mcpReady: boolean | undefined; initial?: PlatformId;
}) {
  const id = useId();
  const [pick, setPick] = useState<PlatformId | null>(initial ?? null);
  const guide = pick ? guideById(pick) : undefined;
  return (
    <div className="guides">
      <fieldset className="guide-pick">
        <legend className="pix guide-legend">{legend}</legend>
        <p className="small guide-rule">{KEY_RULE}</p>
        <div className="guide-chips">
          {GUIDES.map((g) => (
            <label key={g.id} className="guide-chip">
              <input type="radio" name={`${id}-platform`} value={g.id} checked={pick === g.id} onChange={() => setPick(g.id)} />
              <span>{g.name}</span>
            </label>
          ))}
        </div>
      </fieldset>
      {guide ? <GuidePanel guide={guide} origin={origin} mcpReady={mcpReady} /> : <p className="muted small">Pick one to see its steps.</p>}
    </div>
  );
}
