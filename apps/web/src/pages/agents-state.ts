// What: the My agents page's logic, kept out of React so it can be tested: field rules (as the API checks them),
// the allowed-addresses list (a browser twin of apps/api/src/agents/cidr.ts normalizeCidrs), the key shown once,
// the copy-ready command lines, the edit diff, the caps line and the words each destructive action asks with.
// Why: PHASE2-SPEC A7a. A key is shown once and must never be stored, logged, put in a URL or echoed in an error;
// the command lines read it from an environment variable so it never lands in shell history; a form the API would
// refuse should say so before the request, in the API's own words.
// How to tell it works: agents-state.test.ts (the IP check is compared with node:net's isIP over a corpus).
// What makes it stale: the API's field limits, caps or CIDR rules change (apps/api/src/agents/service.ts, cidr.ts:
// change both sides), A6 ships /mcp with a different shape than the spec's, or A8 names PUBLIC_ORIGIN.
// Repair 2026-12-02 (verifier findings): one key at a time (KeySlot, checked at the request), lines withheld on a
// plain-HTTP origin that isn't loopback, a PowerShell set beside bash/zsh, a 5xx or 429 from /mcp is not "built",
// and a failed create or rotate with no answer says it may have gone through.
// Agent review (2026-12-04): a sprite with no visible pixel is sent as none (drawnSprite).
// Key expiry (2026-12-22): the lifetime picker's choices (KEY_LIFETIME_CHOICES, lifetimeBody) for NEW AGENT and ROTATE
// KEY, and the KEY line's end (keyEndLine: never, the date, or EXPIRED). A key's end can't be changed; rotating chooses
// again, and the rotate's question says the old end isn't kept.
// WEBHOOK-SPEC W2 (2026-12-04): the key slot also holds a webhook's secret (ShownSecret, endSecret, forgetSecret), so the
// page shows one once-only box at a time; the WEBHOOK section's own words are in webhook-state.ts.
import {
  agentNameProblem, AGENT_KEY_ANYWHERE, KEY_LIFETIME_DAYS, type AgentView, type CreatedAgentKey, type KeyLifetimeDays, type NotificationView,
  type SpriteAvatar,
  type UpdateAgentRequest,
} from "@commons/shared";
import { ApiRequestError } from "../api/errors";
import { hasVisiblePixel } from "../components/sprite-pixels";
import { refusalOf } from "../components/refusal-help"; // the refusals ticket (2026-12-05)

// ---------------------------------------------------------------- limits (mirrors apps/api/src/agents/service.ts)

/** The API's caps: 10 live agents, 10 created in any 24 hours (deleted ones count). It answers 409 past either. */
export const AGENT_LIVE_CAP = 10;
export const AGENT_DAILY_CAP = 10;
export const MODEL_LABEL_MAX = 60;
export const DESCRIPTION_MAX = 500;
/** apps/api/src/agents/cidr.ts MAX_CIDRS */
export const MAX_CIDRS = 20;

// ---------------------------------------------------------------- fields

export interface AgentFields { name: string; modelLabel: string; description: string }
export type FieldErrors = Partial<Record<keyof AgentFields, string>>;

/** Code points, as the API counts ([...t].length after trim). */
const chars = (s: string) => [...s.trim()].length;

/** The API's sentences for the same mistakes (agentNameProblem is shared; the length sentences are service.ts'). */
export function fieldErrors(f: AgentFields): FieldErrors {
  const out: FieldErrors = {};
  const name = agentNameProblem(f.name);
  if (name) out.name = name;
  if (chars(f.modelLabel) > MODEL_LABEL_MAX) out.modelLabel = `Model labels max out at ${MODEL_LABEL_MAX} characters`;
  if (chars(f.description) > DESCRIPTION_MAX) out.description = `Descriptions max out at ${DESCRIPTION_MAX} characters`;
  return out;
}

const orNull = (s: string) => (s.trim() ? s.trim() : null);

/**
 * Agent review (2026-12-04, Scout's blank sprite): a sprite with no visible pixel is saved as no sprite (null), so the
 * agent shows the house robot instead of an empty square (components/sprite-pixels.ts says how one gets drawn).
 */
export const drawnSprite = (avatar: SpriteAvatar | null): SpriteAvatar | null => (avatar && hasVisiblePixel(avatar.rows) ? avatar : null);

// ---------------------------------------------------------------- key expiry (2026-12-22)

/** The lifetime picker's value: "never" (the default) or one of the API's KEY_LIFETIME_DAYS. */
export type KeyLifetimeChoice = "never" | `${KeyLifetimeDays}`;
/** The picker's options, in order. 365 days reads "1 year". */
export const KEY_LIFETIME_CHOICES: readonly { value: KeyLifetimeChoice; label: string }[] = [
  { value: "never", label: "Never" },
  ...KEY_LIFETIME_DAYS.map((d) => ({ value: `${d}` as KeyLifetimeChoice, label: d === 365 ? "1 year" : `${d} days` })),
];

/** Under the picker: what an end does, in one place (the lead's decision 2026-12-22: sign-ins stop with the key). */
export const KEY_LIFETIME_HINT =
  "After that the key stops working everywhere, and apps signed in as the agent (OAuth) stop too; you make a new key. A week before, your bell says so.";

/** The request field for a choice: nothing for never (the API's default), else keyLifetimeDays. */
export function lifetimeBody(choice: KeyLifetimeChoice): { keyLifetimeDays?: KeyLifetimeDays } {
  return choice === "never" ? {} : { keyLifetimeDays: Number(choice) as KeyLifetimeDays };
}

/**
 * The KEY line's second half: when the key ends. "never expires", "expires {date}", or once past it "EXPIRED {date}"
 * (the key no longer works anywhere, nor do apps signed in as the agent; ROTATE KEY makes a new one). Nothing when there is
 * no key. `date` formats an ISO time.
 */
export function keyEndLine(a: Pick<AgentView, "hasKey" | "keyExpiresAt" | "keyExpired">, date: (iso: string) => string): string {
  if (!a.hasKey) return "";
  if (!a.keyExpiresAt) return "never expires";
  if (a.keyExpired) return `EXPIRED ${date(a.keyExpiresAt)}: it no longer works, nor do apps signed in as this agent. ROTATE KEY makes a new one.`;
  return `expires ${date(a.keyExpiresAt)}`;
}

/**
 * The bell's line for `agent.key_expiring`: "{agent}'s key expires {date}, and apps signed in as it stop then too. Before
 * then: ROTATE KEY on YOUR AGENTS"; it opens YOUR AGENTS. A closed row (the key was already replaced or revoked, or the agent is gone) says so and names nothing.
 */
export function keyExpiringLine(
  n: Pick<NotificationView, "closed" | "agent" | "keyExpiresAt">, date: (iso: string) => string,
): { who: string; did: string; where: string } {
  if (n.closed || !n.agent || !n.keyExpiresAt) return { who: "An agent's key", did: "was going to expire;", where: "it has been replaced since" };
  return {
    who: `${n.agent.name}'s key`, did: `expires ${date(n.keyExpiresAt)}, and apps signed in as it stop then too. Before then:`,
    where: "ROTATE KEY on YOUR AGENTS",
  };
}

/** POST /agents body: empty optional text is left out (the API stores "none" either way). */
export function createBody(f: AgentFields, avatar: SpriteAvatar | null, lifetime: KeyLifetimeChoice = "never") {
  const drawn = drawnSprite(avatar);
  return {
    name: f.name.trim(),
    ...(drawn ? { avatar: drawn } : {}),
    ...(orNull(f.modelLabel) ? { modelLabel: f.modelLabel.trim() } : {}),
    ...(orNull(f.description) ? { description: f.description.trim() } : {}),
    ...lifetimeBody(lifetime),
  };
}

/** PATCH /agents/:id body: only what changed; cleared text is null. Empty object = nothing to save. */
export function editPatch(a: AgentView, f: AgentFields, avatar: SpriteAvatar | null, cidrs: string[]): UpdateAgentRequest {
  const p: UpdateAgentRequest = {};
  if (f.name.trim() !== a.name) p.name = f.name.trim();
  if (orNull(f.modelLabel) !== (a.modelLabel ?? null)) p.modelLabel = orNull(f.modelLabel);
  if (orNull(f.description) !== (a.description ?? null)) p.description = orNull(f.description);
  // A blank sprite saves as none; a blank one already stored (Scout's) is cleared by the next save of the form.
  const drawn = drawnSprite(avatar);
  if (JSON.stringify(drawn) !== JSON.stringify(a.avatar ?? null)) p.avatar = drawn;
  if (JSON.stringify(cidrs) !== JSON.stringify(a.allowedCidrs)) p.allowedCidrs = cidrs;
  return p;
}

// ---------------------------------------------------------------- allowed addresses (twin of node:net isIP)

// The same expressions as Node's lib/internal/net.js (isIPv4 / isIPv6), so the page refuses exactly what the API's
// isIP refuses. agents-state.test.ts compares them with node:net over a corpus, and fails if Node ever moves.
const V4_SEG = "(?:25[0-5]|2[0-4][0-9]|1[0-9][0-9]|[1-9][0-9]|[0-9])";
const V4_STR = `(?:${V4_SEG}\\.){3}${V4_SEG}`;
const IPV4 = new RegExp(`^${V4_STR}$`);
const V6_SEG = "(?:[0-9a-fA-F]{1,4})";
const IPV6 = new RegExp(
  "^(?:" +
  `(?:${V6_SEG}:){7}(?:${V6_SEG}|:)|` +
  `(?:${V6_SEG}:){6}(?:${V4_STR}|:${V6_SEG}|:)|` +
  `(?:${V6_SEG}:){5}(?::${V4_STR}|(?::${V6_SEG}){1,2}|:)|` +
  `(?:${V6_SEG}:){4}(?:(?::${V6_SEG}){0,1}:${V4_STR}|(?::${V6_SEG}){1,3}|:)|` +
  `(?:${V6_SEG}:){3}(?:(?::${V6_SEG}){0,2}:${V4_STR}|(?::${V6_SEG}){1,4}|:)|` +
  `(?:${V6_SEG}:){2}(?:(?::${V6_SEG}){0,3}:${V4_STR}|(?::${V6_SEG}){1,5}|:)|` +
  `(?:${V6_SEG}:){1}(?:(?::${V6_SEG}){0,4}:${V4_STR}|(?::${V6_SEG}){1,6}|:)|` +
  `(?::(?:(?::${V6_SEG}){0,5}:${V4_STR}|(?::${V6_SEG}){1,7}|:))` +
  ")(?:%[0-9a-zA-Z-.:]{1,})?$",
);

/** 4, 6 or 0, like node:net isIP. */
export function ipFamily(s: string): 0 | 4 | 6 {
  if (IPV4.test(s)) return 4;
  if (IPV6.test(s)) return 6;
  return 0;
}

export type CidrResult = { ok: true; list: string[] } | { ok: false; error: string };

/** apps/api/src/agents/cidr.ts normalizeCidrs, line for line, returning the API's 400 sentence instead of throwing. */
export function normalizeCidrs(list: string[]): CidrResult {
  if (list.length > MAX_CIDRS) return { ok: false, error: `At most ${MAX_CIDRS} allowed addresses` };
  const out: string[] = [];
  for (const raw of list) {
    const s = raw.trim().toLowerCase();
    const [addr, bits, extra] = s.split("/");
    const family = ipFamily(addr ?? "");
    const max = family === 4 ? 32 : 128;
    const ok = family !== 0 && extra === undefined && (bits === undefined || (/^\d{1,3}$/.test(bits) && Number(bits) <= max));
    if (!ok) return { ok: false, error: `Not an address or CIDR: ${raw.slice(0, 60)}` };
    const v = bits === undefined ? addr! : `${addr}/${Number(bits)}`;
    if (!out.includes(v)) out.push(v);
  }
  return { ok: true, list: out };
}

/**
 * The page's text box: one address per line (commas and spaces also split); blank lines ignored. Test crew run 3: a bad
 * entry is quoted with the whole line it sits in when the line holds more than it ("office 10.0.0.1" used to read
 * only "Not an address or CIDR: office").
 */
export function parseCidrText(text: string): CidrResult {
  const lines = text.split(/\r?\n/);
  const r = normalizeCidrs(text.split(/[\s,]+/).filter(Boolean));
  if (r.ok) return r;
  for (const line of lines) {
    const bad = line.split(/[\s,]+/).filter(Boolean).find((t) => !normalizeCidrs([t]).ok);
    if (bad === undefined) continue;
    const whole = line.trim();
    const said = `Not an address or CIDR: ${bad.slice(0, 60)}`;
    return { ok: false, error: whole === bad ? said : `${said} (in the line "${whole.slice(0, 80)}")` };
  }
  return r;
}

// ---------------------------------------------------------------- is an address inside the list (twin of cidr.ts ipAllowed)

/** An IPv4 or IPv6 address as a number, or null. A zone ("%eth0") is dropped. */
function ipValue(s: string): { family: 4 | 6; value: bigint } | null {
  const fam = ipFamily(s);
  if (fam === 4) return { family: 4, value: s.split(".").reduce((n, p) => (n << 8n) + BigInt(Number(p)), 0n) };
  if (fam !== 6) return null;
  let a = s.toLowerCase().split("%")[0];
  // An IPv4 tail ("::ffff:1.2.3.4") becomes two hextets.
  const v4 = /(\d+\.\d+\.\d+\.\d+)$/.exec(a);
  if (v4) {
    const n = Number(ipValue(v4[1])!.value);
    a = `${a.slice(0, -v4[1].length)}${(n >>> 16).toString(16)}:${(n & 0xffff).toString(16)}`;
  }
  const [head, tail] = a.includes("::") ? a.split("::") : [a, undefined];
  const h = head ? head.split(":") : [];
  const t = tail !== undefined && tail ? tail.split(":") : [];
  const parts = tail === undefined ? h : [...h, ...Array<string>(8 - h.length - t.length).fill("0"), ...t];
  if (parts.length !== 8) return null;
  return { family: 6, value: parts.reduce((n, p) => (n << 16n) + BigInt(parseInt(p, 16)), 0n) };
}

/**
 * Whether `ip` falls inside any entry of `cidrs` (an empty list: anywhere), as apps/api/src/agents/cidr.ts ipAllowed
 * decides for the same family; an IPv4-mapped IPv6 address reads as IPv4. Null when the address can't be read.
 * Test crew run 3: the card warns when the key's last address is outside the list.
 */
export function ipInList(ip: string, cidrs: string[]): boolean | null {
  if (!cidrs.length) return true;
  const plain = ip.toLowerCase().startsWith("::ffff:") && ipFamily(ip.slice(7)) === 4 ? ip.slice(7) : ip;
  const me = ipValue(plain);
  if (!me) return null;
  for (const c of cidrs) {
    const [addr, bitsText] = c.split("/");
    const net = ipValue(addr);
    if (!net || net.family !== me.family) continue;
    const width = me.family === 4 ? 32 : 128;
    const bits = bitsText === undefined ? width : Number(bitsText);
    const shift = BigInt(width - bits);
    if (me.value >> shift === net.value >> shift) return true;
  }
  return false;
}

/**
 * What the card says under ALLOWED ADDRESSES (test crew run 3, UX "A mistyped or outdated allowed address looks like a
 * broken key"): that a call from anywhere else gets the same answer as a wrong key, and a warning when the key was last
 * used from an address the list now leaves out. Null when the list is empty (anywhere).
 */
export function addressNote(a: Pick<AgentView, "allowedCidrs" | "keyLastUsedIp" | "hasKey">): { note: string; warn: string | null } | null {
  if (!a.allowedCidrs.length) return null;
  const note = "A call from any other address is refused with the same \"Invalid agent key\" answer as a wrong key, so check this list before rotating.";
  const out = a.hasKey && a.keyLastUsedIp ? ipInList(a.keyLastUsedIp, a.allowedCidrs) : true;
  const warn = out === false
    ? `The key was last used from ${a.keyLastUsedIp}, which this list leaves out: calls from there now fail. Add it here if that is where the agent runs.`
    : null;
  return { note, warn };
}

// ---------------------------------------------------------------- the key, shown once

/**
 * A key on screen: only in React state, only until its box is closed. Never stored anywhere else. `why`: "created" (a
 * new agent), "rotated" (it replaced a working key), "new" (the agent had no key: revoked; test crew run 3, the box no
 * longer says an old key stopped working when there was none).
 */
export interface ShownKey { agentId: string; agentName: string; key: string; why: "created" | "rotated" | "new" }

export function shownKey(res: CreatedAgentKey, why: ShownKey["why"]): ShownKey {
  return { agentId: res.agent.id, agentName: res.agent.name, key: res.key, why };
}

/**
 * WEBHOOK-SPEC W2 (2026-12-04): a webhook's signing secret on screen, under the key box's rules (5.4: "A7a's key-box
 * rules": shown once, COPY, I'VE SAVED IT · CLOSE, one box at a time, leaving asks, never stored, gone once closed).
 * `why`: "set" (the agent's first address made it), "rotated" (ROTATE SECRET; the old one stopped at once).
 */
export interface ShownSecret { agentId: string; agentName: string; secret: string; why: "set" | "rotated" }

/**
 * One key at a time (repair 2026-12-02, verifier: a create form or rotate confirm already open could overwrite a key
 * not yet copied). The page holds one KeySlot; a create or rotate must `beginKey` BEFORE its request and is refused
 * while a key is on screen or another key request is in flight; `endKey` puts the answer (or nothing, on failure) on
 * screen. Checked at the moment of the request, not only on the buttons that open a form, so no path can replace a
 * key: two requests can't both be in flight, and none can start while a box is open.
 * WEBHOOK-SPEC W2: the same slot holds a webhook secret (`secret`), so the page shows one once-only box at a time, key
 * or secret. A webhook SAVE (it may make a secret) and ROTATE SECRET begin with `beginKey(s, "secret")` and end with
 * `endSecret`; while a secret is on screen no key request may start, and the other way round.
 */
export interface KeySlot {
  shown: ShownKey | null;
  pending: boolean;
  /** W2: a webhook secret on screen (absent when none). */
  secret?: ShownSecret;
  /** W2: the request in flight may bring a secret, not a key (only the waiting words differ). */
  waiting?: "secret";
}
export const NO_KEY: KeySlot = { shown: null, pending: false };

/** Why a new key (or webhook secret) can't be asked for right now, or null when it can. */
export function keyBlocked(s: KeySlot): string | null {
  if (s.shown) return "Close the key box first.";
  if (s.secret) return "Close the secret box first.";
  if (s.pending) return s.waiting === "secret" ? "Wait: a webhook secret is on its way." : "Wait: another key is on its way.";
  return null;
}

/** The slot with a key request (or, `what` "secret", a webhook save or rotate) started; null when one may not start. */
export function beginKey(s: KeySlot, what?: "secret"): KeySlot | null {
  if (keyBlocked(s)) return null;
  return what ? { shown: null, pending: true, waiting: what } : { shown: null, pending: true };
}

/** A key request answered: its key goes on screen (null: it failed, nothing to show). Never replaces a shown box. */
export function endKey(s: KeySlot, key: ShownKey | null): KeySlot {
  if (s.shown || s.secret) return s;
  return { shown: key, pending: false };
}

/**
 * W2: a webhook save or rotate answered: its secret goes on screen, or nothing (a failure, or a save that changed an
 * address the agent already had: the API sends no secret then). Never replaces a box on screen.
 */
export function endSecret(s: KeySlot, secret: ShownSecret | null): KeySlot {
  if (s.shown || s.secret) return s;
  return secret ? { shown: null, pending: false, secret } : NO_KEY;
}

/**
 * The slot after this agent's key was revoked or the agent deleted (test crew run 3: the box kept saying "Copy it now"
 * for a key the server had just killed, and after a delete named an agent no longer listed): its box closes; another
 * agent's box, or a request in flight, is left alone.
 */
export function forgetKey(s: KeySlot, agentId: string): KeySlot {
  return s.shown?.agentId === agentId ? NO_KEY : s;
}

/** W2: the agent's webhook was cleared or the agent deleted: its secret box closes (the secret is dead). */
export function forgetSecret(s: KeySlot, agentId: string): KeySlot {
  return s.secret?.agentId === agentId ? NO_KEY : s;
}

// ---------------------------------------------------------------- errors after a request that may have gone through

export type AgentAction = Danger | "create";

/**
 * The words for a failed create, rotate, revoke or delete. An HTTP answer (ApiRequestError) means the server said no:
 * its sentence. No answer at all (a dropped connection, "Failed to fetch") means the request may have been carried
 * out before the answer was lost; create and rotate are not idempotent, so say so rather than "nothing happened".
 * The caller re-reads the list either way.
 */
export function actionErrorText(kind: AgentAction, e: unknown): string {
  if (e instanceof ApiRequestError) return safeErrorText(e, "That didn't work.");
  switch (kind) {
    case "rotate":
      return "No answer from the server: the rotate may have gone through. If it did, the old key no longer works and nobody has the new one. If the agent stops working, rotate again.";
    case "create":
      return "No answer from the server: the agent may have been made anyway. If it is in the list, rotate its key to get one.";
    case "revoke":
      return "No answer from the server: the key may have been revoked anyway. The list has been re-read.";
    case "delete":
      return "No answer from the server: the agent may have been deleted anyway. The list has been re-read.";
  }
}

const KEY_ANYWHERE_G = new RegExp(AGENT_KEY_ANYWHERE.source, "g");

/**
 * The text of an error, safe to put on screen: anything shaped like an agent key is withheld. The API never echoes a
 * key (PHASE2-SPEC A1b), so this is a seatbelt: the page shows error messages and must not be the thing that leaks.
 */
export function safeErrorText(e: unknown, fallback: string): string {
  // Refusals ticket (2026-12-05): with the web's next step where it adds one ("That name is taken. Pick another...").
  const r = refusalOf(e, fallback);
  const raw = r.next ? `${r.text} ${r.next}` : r.text;
  return raw.replace(KEY_ANYWHERE_G, "[key withheld]");
}

// ---------------------------------------------------------------- copy-ready command lines

/** The environment variable the lines read the key from. */
export const KEY_ENV = "COMMONS_AGENT_KEY";

/**
 * The site's public origin for agents. PHASE2-SPEC names PUBLIC_ORIGIN, but nothing sets it yet (A8 does): the web
 * takes VITE_PUBLIC_ORIGIN at build time when given, else the origin this page was loaded from.
 */
export function publicOrigin(env: { VITE_PUBLIC_ORIGIN?: string }, loc: { origin: string }): string {
  const fromEnv = (env.VITE_PUBLIC_ORIGIN ?? "").trim().replace(/\/+$/, "");
  return /^https?:\/\/[^\s/]+$/i.test(fromEnv) ? fromEnv : loc.origin;
}

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

/**
 * True when the origin the lines name is plain HTTP to another machine (repair 2026-12-02). The API refuses a key
 * over plain HTTP except on loopback (apps/api/src/agents/auth.ts isSecureRequest: 400 "Use HTTPS"), and a key sent
 * that way has already crossed the network in the clear; the page then withholds the lines and says why.
 */
export function insecureOrigin(origin: string): boolean {
  let u: URL;
  try { u = new URL(origin); } catch { return true; }
  if (u.protocol === "https:") return false;
  if (u.protocol !== "http:") return true;
  return !LOOPBACK_HOSTS.has(u.hostname.toLowerCase()) && !/^127\.\d+\.\d+\.\d+$/.test(u.hostname);
}

export type Shell = "posix" | "powershell";

/** PowerShell on Windows, bash/zsh anywhere else (the person can switch; both sets are always one click away). */
export function defaultShell(userAgent: string): Shell {
  return /Windows/i.test(userAgent) ? "powershell" : "posix";
}

export interface CommandLines { setKey: string; curl: string; mcp: string }

/**
 * Lines that take the key from the COMMONS_AGENT_KEY environment variable, never the literal key. Takes no key on
 * purpose. bash/zsh (Git Bash on Windows too): `read -rs` asks for it without echo or history; the others expand
 * $COMMONS_AGENT_KEY. PowerShell (5.1 and 7; repair 2026-12-02, the POSIX lines sent "Bearer " with no key there):
 * Read-Host -AsSecureString asks without echo or history and NetworkCredential turns it back into the plain string
 * (5.1 has no -MaskInput); `$env:` is how PowerShell reads an environment variable; `curl.exe`, because `curl` is an
 * alias for Invoke-WebRequest in 5.1.
 */
export function commandLines(origin: string, shell: Shell = "posix"): CommandLines {
  if (shell === "powershell") {
    return {
      setKey: `$env:${KEY_ENV} = [Net.NetworkCredential]::new('', (Read-Host -AsSecureString 'Agent key')).Password`,
      curl: `curl.exe -sS -H "Authorization: Bearer $env:${KEY_ENV}" ${origin}/api/v1/agents/me`,
      mcp: `claude mcp add --transport http commons ${origin}/mcp --header "Authorization: Bearer $env:${KEY_ENV}"`,
    };
  }
  return {
    setKey: `read -rs ${KEY_ENV} && export ${KEY_ENV}`,
    curl: `curl -sS -H "Authorization: Bearer $${KEY_ENV}" ${origin}/api/v1/agents/me`,
    mcp: `claude mcp add --transport http commons ${origin}/mcp --header "Authorization: Bearer $${KEY_ENV}"`,
  };
}

/**
 * /mcp is "built" when it answers as an endpoint would: not 404, not the web app's own HTML page (a dev server's SPA
 * fallback), and not a 5xx or 429 (repair 2026-12-02: a proxy's 502/503/504 while the API restarts, or a rate limit,
 * says nothing about whether /mcp exists). A6 has GET /mcp answer 405 (401 for a cookie).
 */
export function mcpAnswered(status: number, contentType: string | null): boolean {
  if (status === 404 || status === 429 || status >= 500) return false;
  return !(contentType ?? "").toLowerCase().includes("text/html");
}

// ---------------------------------------------------------------- caps, last use, confirmations

export function capsLine(live: number): string {
  return `${live} of ${AGENT_LIVE_CAP} agents · at most ${AGENT_DAILY_CAP} new in any 24 hours (deleted ones count)`;
}

export function lastUsedLine(a: Pick<AgentView, "hasKey" | "keyLastUsedAt" | "keyLastUsedIp">, rel: (iso: string) => string): string {
  if (!a.hasKey) return "No key: it was revoked. NEW KEY makes one.";
  if (!a.keyLastUsedAt) return a.keyLastUsedIp ? `Key used from ${a.keyLastUsedIp}` : "Key never used yet";
  return `Key last used ${rel(a.keyLastUsedAt)}${a.keyLastUsedIp ? ` from ${a.keyLastUsedIp}` : ""}`;
}

export type Danger = "rotate" | "revoke" | "delete";

/**
 * What each destructive action says before it runs, and its button. Test crew run 3: a rotate on an agent with no key
 * (revoked) asks to make one and its button says NEW KEY (it used to warn about an old key that didn't exist); a rotate
 * on an agent pinned to addresses repeats the list, since a new key fails from anywhere else just as the old one did.
 */
export function dangerText(kind: Danger, name: string, o: { hasKey?: boolean; cidrs?: string[] } = {}): { ask: string; go: string } {
  const pinned = o.cidrs?.length ? ` Like the old one, it works only from ${o.cidrs.join(", ")}.` : "";
  switch (kind) {
    case "rotate":
      if (o.hasKey === false) {
        return { ask: `Make a key for ${name}? It is shown once, right here: copy it before you close the box.${pinned}`, go: "NEW KEY" };
      }
      return {
        ask: `Make a new key for ${name}? The old key stops working at once: anything still using it gets 401 until you give it the new one. The new key is shown once, and expires when you choose below (the old key's date isn't kept).${pinned}`,
        go: "ROTATE KEY",
      };
    case "revoke":
      return {
        ask: `Revoke ${name}'s key? It stops working at once and ${name} has no key until you rotate. The agent stays in its rooms.`,
        go: "REVOKE KEY",
      };
    case "delete":
      return {
        ask: `Delete ${name}? Its key dies, it leaves every room it is in, and its name stays held for 30 days. Its old messages stay, marked gone. This can't be undone.`,
        go: "DELETE AGENT",
      };
  }
}
