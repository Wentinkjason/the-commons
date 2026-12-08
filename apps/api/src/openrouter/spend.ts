// Fixed-point local reservations plus OpenRouter's verified key limit. No text, key or raw error is logged.
import type { Clock } from "../core/clock.js";
import type { PilotInference, PilotLease } from "./pilot.js";

const API = "https://openrouter.ai/api/v1";
const MICRO = 1_000_000;
const OUT = 256;
const MAX_JOB_MICRO = 20_000;
const MAX_BODY = 65_536;
const COOLDOWN = 5_000;
const SYSTEM = "Reply once in plain text to the single pilot-room message. Do not call tools or ask for credentials.";
const MODEL = /^[a-z0-9][a-z0-9._-]*\/[a-z0-9][a-z0-9._-]*$/;
const PROVIDER = /^[a-z0-9][a-z0-9._/-]{0,63}$/;
class Refused extends Error { constructor() { super("OpenRouter request unavailable for this pilot"); } }

export interface PilotModelPolicy {
  model: string; provider: string; promptUsdPerMillion: number; completionUsdPerMillion: number; reviewedUntil: number;
}
export type PilotSpendState = "ready" | "budget" | "throttled" | "credentials" | "unconfirmed" | "unavailable" | "pricing" | "too_large" | "model_mismatch";
export interface PilotSpendStatus {
  state: PilotSpendState; spentUsd: number; reservedUsd: number; retryAt?: string;
}
interface Ledger { spent: number; pending: number; state: PilotSpendState; retryAt?: number; inFlight: boolean }

const rec = (o: unknown): Record<string, unknown> | undefined =>
  o && typeof o === "object" && !Array.isArray(o) ? o as Record<string, unknown> : undefined;
const money = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n) && n >= 0 && n <= 100;
function reviewed(o: unknown): PilotModelPolicy {
  const d = rec(o);
  if (!d || !Object.keys(d).every((k) => ["model", "provider", "promptUsdPerMillion", "completionUsdPerMillion", "reviewedUntil", "textOnlyNoExtraFees"].includes(k)) ||
      typeof d.model !== "string" || d.model.length > 60 || !MODEL.test(d.model) || d.model.startsWith("openrouter/") ||
      typeof d.provider !== "string" || !PROVIDER.test(d.provider) || d.textOnlyNoExtraFees !== true ||
      !money(d.promptUsdPerMillion) || !money(d.completionUsdPerMillion) || typeof d.reviewedUntil !== "string") {
    throw new Error("Invalid reviewed OpenRouter model policy");
  }
  const reviewedUntil = Date.parse(d.reviewedUntil);
  if (!Number.isFinite(reviewedUntil)) throw new Error("Invalid OpenRouter model review expiry");
  return { model: d.model, provider: d.provider, promptUsdPerMillion: d.promptUsdPerMillion,
    completionUsdPerMillion: d.completionUsdPerMillion, reviewedUntil };
}
export function parsePilotModelPolicies(raw: string): PilotModelPolicy[] {
  let parsed: unknown;
  try { parsed = JSON.parse(raw); } catch { throw new Error("Invalid OpenRouter model policy JSON"); }
  if (!Array.isArray(parsed) || parsed.length < 1 || parsed.length > 3) throw new Error("Review one to three pilot model policies");
  const result = parsed.map(reviewed);
  if (new Set(result.map((r) => r.model)).size !== result.length) throw new Error("Use one provider policy per OpenRouter model");
  return result;
}
function retryAt(res: Response, now: number): number {
  const h = res.headers.get("retry-after") ?? "";
  const seconds = /^\d{1,8}$/.test(h) ? Number(h) * 1000 : NaN;
  const absolute = h ? Date.parse(h) : NaN;
  return Math.max(now + COOLDOWN, Number.isFinite(seconds) ? now + seconds : Number.isFinite(absolute) ? absolute : now + 10_000);
}
function centsUp(n: number) { return Math.ceil(n * MICRO - 1e-9); }
function centsDown(n: number) { return Math.floor(n * MICRO + 1e-9); }
function available(body: unknown, lease: PilotLease, now: number): number | undefined {
  const d = rec(rec(body)?.data);
  if (!d || d.is_management_key !== false || d.is_provisioning_key !== false || d.limit_reset !== null || d.organization_id !== null ||
      !money(d.limit) || d.limit <= 0 || d.limit > lease.limit || !money(d.limit_remaining) || d.limit_remaining > d.limit ||
      typeof d.expires_at !== "string") return;
  const expires = Date.parse(d.expires_at);
  if (!Number.isFinite(expires) || expires <= now || expires > now + 3_600_000) return;
  return centsDown(d.limit_remaining);
}
async function read(res: Response): Promise<unknown> {
  if (!res.body) return;
  const reader = res.body.getReader();
  const parts: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_BODY) { await reader.cancel().catch(() => undefined); return; }
      parts.push(value);
    }
    return JSON.parse(Buffer.concat(parts, size).toString("utf8"));
  } catch { return undefined; }
  finally { reader.releaseLock(); }
}

export class PilotSpendGuard {
  readonly #policies: Map<string, PilotModelPolicy>;
  readonly #ledger = new WeakMap<PilotLease, Ledger>();
  constructor(policies: readonly PilotModelPolicy[], private readonly transport: typeof fetch, private readonly clock: Clock) {
    this.#policies = new Map(policies.map((p) => [p.model, p]));
  }
  models() { return [...this.#policies.keys()]; }
  #of(lease: PilotLease) {
    let r = this.#ledger.get(lease);
    if (!r) {
      r = { spent: 0, pending: 0, state: "ready", inFlight: false };
      this.#ledger.set(lease, r);
    }
    return r;
  }
  status(lease: PilotLease): PilotSpendStatus {
    const r = this.#of(lease);
    return { state: r.state, spentUsd: r.spent / MICRO, reservedUsd: r.pending / MICRO,
      ...(r.retryAt ? { retryAt: new Date(r.retryAt).toISOString() } : {}) };
  }

  async run(input: PilotInference): Promise<string> {
    const { lease, model, text, persona, signal } = input;
    const r = this.#of(lease);
    const now = () => this.clock().getTime();
    const usable = () => !signal.aborted && !lease.cancellation.signal.aborted && lease.expiresAt > now();
    if (!usable() || r.inFlight || (r.retryAt !== undefined && r.retryAt > now()) ||
        (r.state !== "ready" && r.state !== "throttled" && r.state !== "unavailable" && r.state !== "too_large")) throw new Refused();
    const policy = this.#policies.get(model);
    if (!policy || policy.reviewedUntil <= now()) { r.state = "pricing"; throw new Refused(); }
    const system = SYSTEM + (persona ? "\nOwner's role description: " + persona : "");
    // One UTF-8 byte per possible token is conservative for text; add a framing/signature allowance.
    // USD per million tokens is also microdollars per token. No tool, plugin, reasoning mode or media fee is requested.
    const inputBound = Buffer.byteLength(system + text, "utf8") + 1024;
    const worst = Math.max(1, Math.ceil(inputBound * policy.promptUsdPerMillion + OUT * policy.completionUsdPerMillion));
    if (worst > MAX_JOB_MICRO) { r.state = "too_large"; throw new Refused(); }
    if (r.spent + r.pending + worst > centsDown(lease.limit)) { r.state = "budget"; throw new Refused(); }

    r.inFlight = true;
    r.pending = worst;
    r.retryAt = undefined;
    let dispatched = false, keep = false;
    try {
      const init = (timeout: number) => ({ redirect: "error" as const, cache: "no-store" as const,
        signal: AbortSignal.any([signal, lease.cancellation.signal, AbortSignal.timeout(timeout)]),
        headers: { authorization: "Bearer " + lease.key, "content-type": "application/json" } });
      const check = await this.transport(API + "/key", { ...init(8000), method: "GET" });
      if (check.status === 401) { r.state = "credentials"; await check.body?.cancel(); throw new Refused(); }
      if (check.status === 402 || check.status === 403) { r.state = "budget"; await check.body?.cancel(); throw new Refused(); }
      if (!check.ok) {
        r.state = check.status === 429 ? "throttled" : "unavailable";
        r.retryAt = retryAt(check, now());
        await check.body?.cancel();
        throw new Refused();
      }
      const left = available(await read(check), lease, now());
      if (left === undefined) { r.state = "credentials"; throw new Refused(); }
      if (left < worst) { r.state = "budget"; throw new Refused(); }
      if (!usable()) throw new Refused();
      if (policy.reviewedUntil <= now()) { r.state = "pricing"; throw new Refused(); }

      dispatched = true;
      const response = await this.transport(API + "/chat/completions", { ...init(20000), method: "POST",
        body: JSON.stringify({ model, stream: false, max_tokens: OUT, messages: [{ role: "system", content: system },
          { role: "user", content: text }], provider: { only: [policy.provider], allow_fallbacks: false,
          data_collection: "deny", zdr: true, require_parameters: true,
          max_price: { prompt: policy.promptUsdPerMillion, completion: policy.completionUsdPerMillion } } }) });
      const data = rec(await read(response));
      const error = rec(data?.error);
      const meta = rec(error?.metadata);
      if (response.status === 401) { r.state = "credentials"; throw new Refused(); }
      if (response.status === 429 || (response.status === 402 && response.headers.has("retry-after") &&
          (meta?.reason === "in_flight_budget_exhausted" || meta?.limit_source === "openrouter_in_flight_budget"))) {
        // No automatic resubmission; honor the wait before a new human mention can spend credits.
        r.state = "throttled";
        r.retryAt = retryAt(response, now());
        throw new Refused();
      }
      if (response.status === 402 || response.status === 403) { r.state = "budget"; throw new Refused(); }
      if (!response.ok) { keep = true; r.state = "unconfirmed"; throw new Refused(); }

      const cost = rec(data?.usage)?.cost;
      if (!money(cost) || rec(data?.usage)?.is_byok === true) { keep = true; r.state = "unconfirmed"; throw new Refused(); }
      const used = centsUp(cost);
      r.spent += used;
      if (used > worst || r.spent >= centsDown(lease.limit)) {
        r.state = "budget";
        throw new Refused();
      }
      // We were charged, but the returned model is not the exact reviewed identity. Pause rather than accept or retry.
      if (data?.model !== model) { r.state = "model_mismatch"; throw new Refused(); }
      r.state = "ready";
      r.retryAt = now() + COOLDOWN;
      const choice = Array.isArray(data?.choices) ? rec(data.choices[0]) : undefined;
      const message = rec(choice?.message);
      if (error || choice?.error || message?.tool_calls || typeof message?.content !== "string" ||
          !message.content.trim() || !usable()) throw new Refused();
      return message.content;
    } catch (err) {
      // Think conservatively after a network failure past dispatch; it could still have used credits.
      if (!(err instanceof Refused)) {
        if (dispatched) { keep = true; r.state = "unconfirmed"; }
        else { r.state = "unavailable"; r.retryAt = now() + 10_000; }
      }
      throw new Refused();
    } finally {
      r.inFlight = false;
      if (!keep) r.pending = 0;
    }
  }
}
