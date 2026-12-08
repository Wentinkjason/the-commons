// User-controlled OpenRouter credentials exist only in this process. No database dependency or logging here.
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import type { Clock } from "../core/clock.js";
import { isUuid } from "../core/common.js";
import { PilotSpendGuard, parsePilotModelPolicies, type PilotModelPolicy, type PilotSpendStatus } from "./spend.js";
import { HttpError } from "../errors.js";

const AUTH = "https://openrouter.ai/auth";
const API = "https://openrouter.ai/api/v1";
export const PILOT_ROOT = "/api/v1/me/openrouter";
export const PILOT_MAX_USD = 1;
const HOUR = 3_600_000;
const LINK_TTL = 8 * 60_000;
const SIZE_LIMIT = 65_536;
const CODE = /^[A-Za-z0-9._~-]{8,512}$/;
const b64 = () => randomBytes(32).toString("base64url");
const digest = (value: string) => createHash("sha256").update(value).digest();
const roomUuid = (v: string | undefined): v is string => typeof v === "string" && isUuid(v);

export interface PilotInference { lease: PilotLease; model: string; text: string; persona?: string; signal: AbortSignal }
export interface OpenRouterPilotOptions {
  roomId: string;
  /** Tests supply an in-process transport; production always uses the fixed OpenRouter origin. */
  fetch?: typeof fetch;
  models?: readonly string[];
  modelPolicies?: readonly PilotModelPolicy[];
  /** Until a real spend-guarded adapter is installed, only an injected test adapter can run the worker. */
  infer?: (input: PilotInference) => Promise<string>;
}
export function openRouterPilotFromEnv(env: Record<string, string | undefined>): OpenRouterPilotOptions | undefined {
  const enabled = env.OPENROUTER_PILOT?.trim();
  if (!enabled || enabled === "0" || enabled === "false") return;
  if (enabled !== "1" && enabled !== "true") throw new Error("OPENROUTER_PILOT must be 0 or 1");
  if (!roomUuid(env.OPENROUTER_PILOT_ROOM_ID)) throw new Error("OPENROUTER_PILOT_ROOM_ID is required when the OpenRouter pilot is on");
  const raw = env.OPENROUTER_PILOT_MODEL_POLICIES?.trim();
  return { roomId: env.OPENROUTER_PILOT_ROOM_ID.toLowerCase(), ...(raw ? { modelPolicies: parsePilotModelPolicies(raw) } : {}) };
}
function callbackFor(origin: string | undefined): string {
  if (!origin) throw new Error("The OpenRouter pilot needs a public HTTPS origin");
  const u = new URL(origin);
  if (u.protocol !== "https:" || u.username || u.password || u.search || u.hash || u.pathname !== "/") {
    throw new Error("The OpenRouter pilot needs a public HTTPS origin");
  }
  return u.origin + PILOT_ROOT + "/callback";
}

interface Attempt { ownerId: string; sessionId: string; verifier: string; stateDigest: Buffer; expiresAt: number; used: boolean }
export interface PilotLease {
  ownerId: string; roomId: string; key: string; limit: number; expiresAt: number; cancellation: AbortController;
}
export type CompleteResult = "connected" | "unsuitable" | "failed" | "invalid" | "cancelled";
export type PilotStatus = { enabled: boolean; connected: false } | {
  enabled: true; connected: true; roomId: string; expiresAt: string; limit: number; manageUrl: string; spend?: PilotSpendStatus;
};

function record(x: unknown): Record<string, unknown> | undefined {
  return x && typeof x === "object" && !Array.isArray(x) ? x as Record<string, unknown> : undefined;
}
function keyFacts(input: unknown, now: number): { limit: number; expiresAt: number } | undefined {
  const d = record(record(input)?.data);
  if (!d || d.is_management_key !== false || d.is_provisioning_key !== false || d.limit_reset !== null ||
      typeof d.limit !== "number" || !Number.isFinite(d.limit) || d.limit <= 0 || d.limit > PILOT_MAX_USD ||
      typeof d.limit_remaining !== "number" || !Number.isFinite(d.limit_remaining) || d.limit_remaining <= 0 ||
      d.limit_remaining > d.limit || typeof d.expires_at !== "string") return;
  const expiresAt = Date.parse(d.expires_at);
  if (!Number.isFinite(expiresAt) || expiresAt <= now || expiresAt > now + HOUR) return;
  return { limit: d.limit, expiresAt };
}
async function readJSON(res: Response): Promise<unknown> {
  if (!res.ok || !res.body) return;
  const reader = res.body.getReader();
  const parts: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const part = await reader.read();
      if (part.done) break;
      size += part.value.byteLength;
      if (size > SIZE_LIMIT) { await reader.cancel().catch(() => undefined); return; }
      parts.push(part.value);
    }
    return JSON.parse(Buffer.concat(parts, size).toString("utf8"));
  } finally {
    reader.releaseLock();
  }
}
export class OpenRouterPilot {
  readonly roomId: string;
  readonly models: readonly string[];
  readonly infer: OpenRouterPilotOptions["infer"];
  readonly #spend: PilotSpendGuard | undefined;
  get requiresIsolatedAccount() { return this.#spend !== undefined; }
  readonly #callback: string;
  readonly #transport: typeof fetch;
  readonly #clock: Clock;
  readonly #attempts = new Map<string, Attempt>();
  readonly #connections = new Map<string, PilotLease>();
  readonly #janitor: ReturnType<typeof setInterval>;

  constructor(opts: OpenRouterPilotOptions, origin: string | undefined, clock: Clock) {
    this.roomId = opts.roomId.toLowerCase();
    if (!roomUuid(this.roomId)) throw new Error("Invalid OpenRouter pilot room");
    this.#callback = callbackFor(origin);
    this.#transport = opts.fetch ?? fetch;
    this.#spend = opts.modelPolicies?.length ? new PilotSpendGuard(opts.modelPolicies, this.#transport, clock) : undefined;
    this.models = Object.freeze([...new Set(this.#spend?.models() ?? opts.models ?? [])]);
    this.infer = opts.infer ?? (this.#spend ? (input) => this.#spend!.run(input) : undefined);
    this.#clock = clock;
    this.#janitor = setInterval(() => this.#prune(), 15_000);
    this.#janitor.unref();
  }
  #prune() {
    const now = this.#clock().getTime();
    for (const [owner, p] of this.#attempts) if (p.expiresAt <= now) this.#attempts.delete(owner);
    for (const [owner, k] of this.#connections) if (k.expiresAt <= now) this.disconnect(owner);
  }
  destroy() { clearInterval(this.#janitor); for (const owner of this.#connections.keys()) this.disconnect(owner); this.#attempts.clear(); }

  begin(ownerId: string, sessionId: string) {
    this.#prune();
    if (this.#connections.has(ownerId)) throw new HttpError(409, "Disconnect your current key before connecting another one");
    const state = b64(), verifier = b64();
    const expiresAt = this.#clock().getTime() + LINK_TTL;
    this.#attempts.set(ownerId, { ownerId, sessionId, verifier, stateDigest: digest(state), expiresAt, used: false });
    const auth = new URL(AUTH);
    auth.search = new URLSearchParams({ callback_url: this.#callback, code_challenge: digest(verifier).toString("base64url"),
      code_challenge_method: "S256", state, limit: String(PILOT_MAX_USD), expiration: "1-hour", key_label: "Commons pilot" }).toString();
    return { authorizationUrl: auth.href, expiresAt: new Date(expiresAt).toISOString() };
  }

  async finish(ownerId: string, sessionId: string, state: unknown, code: unknown, stillOwner: () => Promise<boolean>): Promise<CompleteResult> {
    this.#prune();
    if (code === undefined) return "cancelled";
    const attempt = this.#attempts.get(ownerId);
    if (!attempt || attempt.used || attempt.sessionId !== sessionId || !await stillOwner() ||
        typeof state !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(state) ||
        !timingSafeEqual(attempt.stateDigest, digest(state)) || typeof code !== "string" || !CODE.test(code)) return "invalid";
    // The membership check yielded; a second callback or a disconnect may have won meanwhile.
    const current = () => this.#attempts.get(ownerId) === attempt && attempt.expiresAt > this.#clock().getTime();
    if (attempt.used || !current()) return "invalid";
    attempt.used = true;
    try {
      const init = { redirect: "error" as const, signal: AbortSignal.timeout(8000) };
      const data = record(await readJSON(await this.#transport(API + "/auth/keys", {
        ...init, method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ code, code_verifier: attempt.verifier, code_challenge_method: "S256" }),
      })));
      const key = data?.key;
      if (typeof key !== "string" || !/^[A-Za-z0-9_-]{20,512}$/.test(key)) return "failed";
      if (!current()) return "cancelled";
      const rawFacts = await readJSON(await this.#transport(API + "/key", {
        ...init, signal: AbortSignal.timeout(8000), method: "GET", headers: { authorization: "Bearer " + key },
      }));
      const facts = keyFacts(rawFacts, this.#clock().getTime());
      if (!facts || (this.#spend && record(record(rawFacts)?.data)?.organization_id !== null)) return "unsuitable";
      if (!await stillOwner() || !current()) return "cancelled";
      this.#connections.set(ownerId, { ownerId, roomId: this.roomId, key, cancellation: new AbortController(), ...facts });
      return "connected";
    } catch {
      // An upstream exception can carry the request headers, input or the key. Never log or return it.
      return "failed";
    } finally {
      if (this.#attempts.get(ownerId) === attempt) this.#attempts.delete(ownerId);
    }
  }

  status(ownerId: string): PilotStatus {
    this.#prune();
    const r = this.#connections.get(ownerId);
    if (!r) return { enabled: true, connected: false };
    return { enabled: true, connected: true, roomId: r.roomId, limit: r.limit, expiresAt: new Date(r.expiresAt).toISOString(),
      manageUrl: "https://openrouter.ai/keys/" + digest(r.key).toString("hex"),
      ...(this.#spend ? { spend: this.#spend.status(r) } : {}) };
  }
  lease(ownerId: string): PilotLease | undefined { this.#prune(); return this.#connections.get(ownerId); }
  current(lease: PilotLease) { return this.lease(lease.ownerId) === lease && !lease.cancellation.signal.aborted; }
  disconnect(ownerId: string) {
    this.#attempts.delete(ownerId);
    const r = this.#connections.get(ownerId);
    this.#connections.delete(ownerId);
    r?.cancellation.abort();
  }
}
