// argon2id via @node-rs/argon2 (prebuilt binaries, no node-gyp). The library's defaults ARE argon2id at
// OWASP's recommended cost (m=19 MiB, t=2, p=1), so we pass nothing; a test asserts the "$argon2id$" prefix.
// (Algorithm is a const enum in its typings, which esbuild/vitest can't inline, another reason to lean on the default.)
import { hash, verify } from "@node-rs/argon2";
import { HttpError } from "../errors.js";

export const MIN_PASSWORD_LENGTH = 10;

export function hashPassword(password: string): Promise<string> {
  return hash(password);
}

export async function verifyPassword(stored: string, password: string): Promise<boolean> {
  try {
    return await verify(stored, password);
  } catch {
    return false; // malformed hash in the row: treat as a wrong password, never a 500
  }
}

// Verified against when the email is unknown, so "no such user" costs the same time as "wrong password".
let dummyHash: Promise<string> | undefined;
export async function burnVerify(password: string): Promise<false> {
  dummyHash ??= hash("commons-dummy-password-for-timing");
  await verifyPassword(await dummyHash, password);
  return false;
}

export const PASSWORD_BUSY = "The server is busy checking passwords, try again in a moment";

/**
 * Outside review 2026-12-02, H2: every login (unknown emails too, burnVerify) and every sign-up runs one argon2id at
 * ~19 MiB, before anyone is signed in, and nothing bounded how many ran at once, so a flood of them could take this
 * process's CPU and memory. PasswordWork lets `concurrency` run at once (default 4), queues `queue` more (default 32,
 * a second or two of work), and refuses the rest at once with 503 + Retry-After (HttpError's headers; core/edge.ts
 * sends them). Login and sign-up take the same instance (sharedPasswordWork unless buildApp is handed one), so known
 * and unknown emails wait and refuse alike. In memory, per process, like the limiters.
 */
export class PasswordWork {
  private running = 0;
  private readonly waiters: (() => void)[] = [];
  private readonly concurrency: number;
  private readonly queue: number;
  private readonly retryAfterSec: number;

  constructor(o: { concurrency?: number; queue?: number; retryAfterSec?: number } = {}) {
    this.concurrency = o.concurrency ?? 4;
    this.queue = o.queue ?? 32;
    this.retryAfterSec = o.retryAfterSec ?? 2;
  }

  get active(): number {
    return this.running;
  }

  get waiting(): number {
    return this.waiters.length;
  }

  async run<T>(job: () => Promise<T>): Promise<T> {
    if (this.running >= this.concurrency) {
      if (this.waiters.length >= this.queue) {
        throw new HttpError(503, PASSWORD_BUSY, { "retry-after": String(this.retryAfterSec) });
      }
      await new Promise<void>((resolve) => this.waiters.push(resolve));
      // The slot was handed over by the job that finished (running was not decremented), so nothing can jump the queue.
    } else {
      this.running++;
    }
    try {
      return await job();
    } finally {
      const next = this.waiters.shift();
      if (next) next();
      else this.running--;
    }
  }
}

/** H2: the process-wide default; argon2's cost is the process's, so every app in it shares one bound. */
export const sharedPasswordWork = new PasswordWork();
