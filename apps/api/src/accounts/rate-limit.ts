// Login rate limit (PHASE1-SPEC S1): 10 tries / 15 min per IP+email. In-memory, so it is per API process;
// it moves to Postgres (the planned rate_limits table) when we run more than one process.
// Decision: every attempt counts; a successful login clears the key (so someone who finally types it right
// isn't locked out by their own earlier typos). The 11th attempt inside the window gets 429.
export class LoginLimiter {
  private hits = new Map<string, { count: number; resetAt: number }>();
  private lastPrune = 0;

  constructor(
    private readonly max = 10,
    private readonly windowMs = 15 * 60 * 1000,
    private readonly now: () => number = Date.now,
  ) {}

  static key(ip: string, email: string): string {
    return `${ip}|${email}`;
  }

  /** Records an attempt. allowed=false when this attempt is over the limit. */
  hit(key: string): { allowed: boolean; retryAfterSec: number } {
    const t = this.now();
    this.prune(t);
    let entry = this.hits.get(key);
    if (!entry || entry.resetAt <= t) {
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

  private prune(t: number): void {
    if (t - this.lastPrune < 60_000) return;
    this.lastPrune = t;
    for (const [k, v] of this.hits) if (v.resetAt <= t) this.hits.delete(k);
  }
}
