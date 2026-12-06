// Login rate limit (PHASE1-SPEC S1): 10 tries / 15 min per IP+email. In-memory, so it is per API process;
// it moves to Postgres (the planned rate_limits table) when we run more than one process.
// Decision: every attempt counts; a successful login clears the key (so someone who finally types it right
// isn't locked out by their own earlier typos). The 11th attempt inside the window gets 429.
// Outside review 2026-12-02, H2: the ip|email key alone let one IP try a password against any number of emails and
// let one account be tried from any number of addresses (a whole IPv6 /64 is 2^64 of them), and the Map had no bound.
// So every LoginLimiter now holds at most `maxEntries` keys (oldest out first), and LoginTotals adds a per-IP total
// (IPv6 by /64, ipBucket) and a per-account total beside the ip|email rule. Still in memory, per process.
import { isIP } from "node:net";

/**
 * H2 (outside review 2026-12-02): the most keys one limiter holds. Past it the oldest entry goes first, so memory is
 * bounded whatever an attacker sends; an evicted key simply starts again from zero.
 */
export const LIMITER_MAX_ENTRIES = 50_000;

export class LoginLimiter {
  private hits = new Map<string, { count: number; resetAt: number }>();

  constructor(
    private readonly max = 10,
    private readonly windowMs = 15 * 60 * 1000,
    private readonly now: () => number = Date.now,
    private readonly maxEntries = LIMITER_MAX_ENTRIES,
  ) {}

  static key(ip: string, email: string): string {
    return `${ip}|${email}`;
  }

  /** Keys held now (H2: tests check the cap). */
  get size(): number {
    return this.hits.size;
  }

  /** Records an attempt. allowed=false when this attempt is over the limit. */
  hit(key: string): { allowed: boolean; retryAfterSec: number } {
    const t = this.now();
    this.prune(t);
    let entry = this.hits.get(key);
    if (!entry || entry.resetAt <= t) {
      // H2: re-inserted, so the Map's order stays oldest window first and eviction below takes the oldest.
      this.hits.delete(key);
      this.evictFor(t);
      entry = { count: 0, resetAt: t + this.windowMs };
      this.hits.set(key, entry);
    }
    entry.count += 1;
    return { allowed: entry.count <= this.max, retryAfterSec: Math.ceil((entry.resetAt - t) / 1000) };
  }

  /**
   * Phase 2 A1b (bad agent keys): would one more attempt be allowed, without counting one? Used where only failures
   * count: peek before the work, hit() after a failure.
   */
  peek(key: string): { allowed: boolean; retryAfterSec: number } {
    const t = this.now();
    const entry = this.hits.get(key);
    if (!entry || entry.resetAt <= t) return { allowed: true, retryAfterSec: 0 };
    return { allowed: entry.count < this.max, retryAfterSec: Math.ceil((entry.resetAt - t) / 1000) };
  }

  /**
   * Outside review 2026-12-02, M4: tries under way for `key` that only count once they fail (a bad agent key). peek()
   * before the work and hit() after a failure let a parallel burst all pass the peek before any of them had failed, so
   * every one reached the database. reserve() refuses as peek() does, and also when `atOnce` tries for the key are
   * already under way; settle() ends a try and counts it when it failed. So one burst does at most `atOnce` lookups,
   * and once they fail the window refuses the rest. A refusal for tries under way says retry in 1 s (the window's end
   * would be a long wait for keys that may be good); good keys are never counted, only held to `atOnce` at a time.
   */
  reserve(key: string, atOnce: number): { allowed: boolean; retryAfterSec: number } {
    const done = this.peek(key);
    if (!done.allowed) return done;
    const under = this.underWay.get(key) ?? 0;
    if (under >= atOnce) return { allowed: false, retryAfterSec: 1 };
    this.underWay.set(key, under + 1);
    return { allowed: true, retryAfterSec: 0 };
  }

  /** M4: a reserve()d try is over; `failed` counts it as one hit. Call exactly once per allowed reserve(). */
  settle(key: string, failed: boolean): void {
    const under = (this.underWay.get(key) ?? 1) - 1;
    if (under > 0) this.underWay.set(key, under); else this.underWay.delete(key);
    if (failed) this.hit(key);
  }

  /** M4: reserve()d tries not yet settled, per key (empty when none: entries go at zero). */
  private underWay = new Map<string, number>();

  reset(key: string): void {
    this.hits.delete(key);
  }

  /**
   * Closed beta gate (2026-12-02): give back one attempt hit() counted. Invite-mode sign-up counts every attempt up
   * front (so a burst of parallel guesses can't all pass a peek before any is counted) and refunds the ones that turn
   * out not to be refusals of the code: a sign-up that worked, or a form error.
   */
  refund(key: string): void {
    const entry = this.hits.get(key);
    if (entry && entry.count > 0) entry.count -= 1;
  }

  /**
   * Expired entries go from the head of the Map. Security review B-06 (2026-12-06): every window here is the same
   * length and an entry is re-inserted when its window starts, so the Map's order is resetAt order and the expired ones
   * are all at the head: walking from the head until a live entry is O(entries removed), never a scan of every live key
   * (the old full scan ran on every new key once the Map was full, a stall per unauthenticated login).
   */
  private prune(t: number): void {
    for (const [k, v] of this.hits) {
      if (v.resetAt > t) break;
      this.hits.delete(k);
    }
  }

  /** H2: make room for one new key: expired entries first, then the oldest live one (the head): O(1) a key. */
  private evictFor(t: number): void {
    if (this.hits.size < this.maxEntries) return;
    this.prune(t);
    if (this.hits.size < this.maxEntries) return;
    const oldest = this.hits.keys().next();
    if (!oldest.done) this.hits.delete(oldest.value);
  }
}

/**
 * H2 (outside review 2026-12-02): the address a per-IP limit counts by. IPv4 (and IPv4-mapped IPv6) as is; IPv6 cut to
 * its /64, because one subscriber is routinely handed a whole /64 and could otherwise take a fresh address per try.
 * Anything that isn't an address is returned unchanged (it is still a key).
 */
export function ipBucket(ip: string): string {
  const bare = ip.split("%")[0]; // a zone id ("fe80::1%eth0") names an interface, not another machine
  const lower = bare.toLowerCase();
  if (lower.startsWith("::ffff:") && isIP(lower.slice(7)) === 4) return lower.slice(7);
  if (isIP(bare) !== 6) return ip;
  const [head, tail = ""] = lower.split("::");
  const left = head ? head.split(":") : [];
  const right = lower.includes("::") ? (tail ? tail.split(":") : []) : [];
  // An embedded IPv4 tail ("::1.2.3.4") only touches the low 32 bits, never the /64.
  const groups = lower.includes("::") ? [...left, ...Array(8 - left.length - right.length).fill("0"), ...right] : left;
  return `${groups.slice(0, 4).map((g) => parseInt(g, 16).toString(16)).join(":")}::/64`;
}

/**
 * H2 (outside review 2026-12-02): the two login totals beside the ip|email rule. Defaults: 30 tries per IP (its /64 for
 * IPv6) across all emails, and 50 tries per account across all addresses, each per 15 minutes; tests shrink them.
 * Only a try that all three rules allow is counted here (a refused try spends nothing), and a successful login gives
 * its own try back (refund), so people signing in behind one NAT, or an owner signing in, don't use the totals up.
 * The per-account total is keyed by the normalized email whether or not an account has it, and trips with the same 429
 * as the other rules, so it says nothing about which emails exist.
 * The accepted trade: anyone can spend an account's 50 tries from many addresses, and then its real owner, right
 * password and all, gets 429 until that window ends. That is a lockout of at most 15 minutes, in exchange for no
 * account being guessable at more than 50 tries per 15 minutes however many addresses the guesser has.
 */
export class LoginTotals {
  private readonly ips: LoginLimiter;
  private readonly accounts: LoginLimiter;

  constructor(o: { perIp?: number; perAccount?: number; windowMs?: number; now?: () => number; maxEntries?: number } = {}) {
    const windowMs = o.windowMs ?? 15 * 60 * 1000;
    this.ips = new LoginLimiter(o.perIp ?? 30, windowMs, o.now ?? Date.now, o.maxEntries);
    this.accounts = new LoginLimiter(o.perAccount ?? 50, windowMs, o.now ?? Date.now, o.maxEntries);
  }

  /**
   * Would both totals allow one more try, counting nothing (security review B-06: asked before the ip|email limiter is
   * touched, so a try the totals refuse adds no key there and evicts no one's counter).
   */
  check(ip: string, email: string): { allowed: boolean; retryAfterSec: number } {
    const byIp = this.ips.peek(ipBucket(ip));
    const byAccount = this.accounts.peek(email);
    if (byIp.allowed && byAccount.allowed) return { allowed: true, retryAfterSec: 0 };
    const waits = [byIp, byAccount].filter((g) => !g.allowed).map((g) => g.retryAfterSec);
    return { allowed: false, retryAfterSec: Math.max(...waits) };
  }

  /** One try from `ip` at `email`: counted against both totals only when both allow it. */
  take(ip: string, email: string): { allowed: boolean; retryAfterSec: number } {
    const ok = this.check(ip, email);
    if (!ok.allowed) return ok;
    this.ips.hit(ipBucket(ip));
    this.accounts.hit(email);
    return { allowed: true, retryAfterSec: 0 };
  }

  /** A login that worked gives its try back to both totals. */
  refund(ip: string, email: string): void {
    this.ips.refund(ipBucket(ip));
    this.accounts.refund(email);
  }
}
