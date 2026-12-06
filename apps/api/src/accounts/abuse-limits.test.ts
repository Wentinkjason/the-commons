// What: outside review 2026-12-02, H2 (unauthenticated login and sign-up abuse). The ip|email rule (accounts.test.ts)
// stays; these pin what was added beside it: a per-IP total across all emails (IPv6 collapsed to its /64), a
// per-account total across all addresses (the same 429, known email or not), a cap on every limiter's entries
// (oldest first out), and a bound on argon2 work at once (503 + Retry-After past a short queue) on login and sign-up.
// Why: before this, one IP could try one password against any number of emails, an account could be tried from any
// number of addresses (or from a whole /64 one address at a time), and every try, unknown emails included, ran a full
// argon2id verify with nothing bounding how many ran at once.
// How to tell it works: all pass under `npm test` (PGlite, app.inject with `remoteAddress` standing in for machines).
// What makes it stale: the limiter moving to Postgres (a second API process), or argon2 work moving off this process.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildApp } from "../app.js";
import type { Db } from "../db/index.js";
import { testDb } from "../testing/db.js";
import { HttpError } from "../errors.js";
import { ipBucket, LoginLimiter, LoginTotals } from "./rate-limit.js";
import { PASSWORD_BUSY, PasswordWork } from "./password.js";

let db: Db;
let close: () => Promise<void>;
beforeAll(async () => {
  ({ db, close } = await testDb());
}, 60_000);
afterAll(async () => close?.());

const H = { "x-commons": "1" };
const PASSWORD = "correct horse battery";
const TOO_MANY = { error: "Too many login attempts, try again later" };
let n = 0;
const freshEmail = () => `h2-${++n}-${Date.now()}@example.com`;

type App = ReturnType<typeof buildApp>;
const login = (app: App, email: string, remoteAddress: string, password = "wrong password here") =>
  app.inject({ method: "POST", url: "/api/v1/auth/login", headers: H, remoteAddress, payload: { email, password } });
async function signup(app: App, email = freshEmail()) {
  const res = await app.inject({
    method: "POST", url: "/api/v1/auth/signup", headers: H,
    payload: { email, password: PASSWORD, displayName: `H2 Person ${++n}` },
  });
  return { res, email };
}

/** A job that holds a PasswordWork slot until release() is called. */
function hold(work: PasswordWork) {
  let release!: () => void;
  const done = work.run(() => new Promise<void>((r) => { release = r; }));
  return { done, release: () => release() };
}

describe("H2 pieces", () => {
  it("ipBucket: IPv4 as is, IPv4-mapped IPv6 as IPv4, IPv6 collapsed to its /64 however it is written", () => {
    expect(ipBucket("203.0.113.7")).toBe("203.0.113.7");
    expect(ipBucket("::ffff:203.0.113.7")).toBe("203.0.113.7");
    const a = ipBucket("2001:db8:1:2::1");
    expect(a).toBe(ipBucket("2001:0db8:0001:0002:ffff:ffff:ffff:ffff"));
    expect(a).toBe(ipBucket("2001:DB8:1:2:0:0:0:9"));
    expect(a).not.toBe(ipBucket("2001:db8:1:3::1"));
    expect(ipBucket("::1")).toBe(ipBucket("::2")); // same /64 (0:0:0:0)
    expect(ipBucket("fe80::1%eth0")).toBe(ipBucket("fe80::2")); // a zone id doesn't make a new bucket
    expect(ipBucket("not an ip")).toBe("not an ip");
  });

  it("LoginLimiter holds at most maxEntries keys; the oldest goes first and a full map keeps counting", () => {
    let t = 0;
    const l = new LoginLimiter(2, 60_000, () => t, 3);
    l.hit("a"); l.hit("a");
    t = 1; l.hit("b");
    t = 2; l.hit("c");
    expect(l.size).toBe(3);
    expect(l.peek("a").allowed).toBe(false);
    t = 3; l.hit("d"); // evicts "a", the oldest
    expect(l.size).toBe(3);
    expect(l.peek("a").allowed).toBe(true);
    expect(l.peek("b").allowed).toBe(true);
    for (let i = 0; i < 100; i++) l.hit(`k${i}`);
    expect(l.size).toBe(3);
    expect(l.hit("k99").allowed).toBe(true); // the newest keys are still counted: 2 of 2
    expect(l.hit("k99").allowed).toBe(false);
  });

  it("PasswordWork runs `concurrency` at once, queues `queue` more, and refuses the rest with 503 + Retry-After", async () => {
    const work = new PasswordWork({ concurrency: 2, queue: 1, retryAfterSec: 3 });
    const a = hold(work);
    const b = hold(work);
    let ranC = false;
    const c = work.run(async () => { ranC = true; });
    expect(work.active).toBe(2);
    expect(work.waiting).toBe(1);
    const refused = await work.run(async () => "never").catch((e: unknown) => e);
    expect(refused).toBeInstanceOf(HttpError);
    expect(refused).toMatchObject({ status: 503, message: PASSWORD_BUSY, headers: { "retry-after": "3" } });
    expect(ranC).toBe(false);
    a.release();
    await a.done;
    await c;
    expect(ranC).toBe(true);
    b.release();
    await b.done;
    expect(work.active).toBe(0);
    expect(work.waiting).toBe(0);
    // A job that throws gives its slot back too.
    await expect(work.run(async () => { throw new Error("boom"); })).rejects.toThrow("boom");
    expect(work.active).toBe(0);
  });
});

describe("H2 login totals", () => {
  // Reproduces the review's first claim: with only the ip|email key, the 4th email from one address was a 401 (a real
  // password check); now the per-IP total answers 429 first.
  it("one IP trying one password against many emails: the per-IP total trips, and a whole IPv6 /64 is one IP", async () => {
    const app = buildApp({ db, loginTotals: new LoginTotals({ perIp: 3, perAccount: 1000 }) });
    for (let i = 0; i < 3; i++) expect((await login(app, freshEmail(), "198.51.100.1")).statusCode).toBe(401);
    const over = await login(app, freshEmail(), "198.51.100.1");
    expect(over.statusCode).toBe(429);
    expect(over.json()).toEqual(TOO_MANY);
    expect(Number(over.headers["retry-after"])).toBeGreaterThan(0);
    expect((await login(app, freshEmail(), "198.51.100.2")).statusCode).toBe(401); // another address is its own

    // IPv6: three addresses in one /64, then a fourth in it is refused; a neighbouring /64 is not.
    for (let i = 1; i <= 3; i++) expect((await login(app, freshEmail(), `2001:db8:aa:1::${i}`)).statusCode).toBe(401);
    expect((await login(app, freshEmail(), "2001:db8:aa:1::4")).statusCode).toBe(429);
    expect((await login(app, freshEmail(), "2001:db8:aa:2::1")).statusCode).toBe(401);
    await app.close();
  });

  it("successful logins give their try back to the per-IP total (people behind one NAT keep signing in)", async () => {
    const app = buildApp({ db, loginTotals: new LoginTotals({ perIp: 2, perAccount: 2 }) });
    const { res, email } = await signup(app);
    expect(res.statusCode).toBe(201);
    for (let i = 0; i < 5; i++) expect((await login(app, email, "198.51.100.20", PASSWORD)).statusCode).toBe(200);
    await app.close();
  });

  // Reproduces the review's second claim: one account tried from many addresses (each under its own ip|email limit).
  it("one account tried from many IPs: the per-account total trips with the same 429 for a real and an unknown email", async () => {
    let t = 1_000_000;
    const now = () => t;
    const app = buildApp({
      db, loginTotals: new LoginTotals({ perIp: 1000, perAccount: 3, windowMs: 15 * 60_000, now }),
      loginLimiter: new LoginLimiter(10, 15 * 60_000, now),
    });
    const { res, email } = await signup(app);
    expect(res.statusCode).toBe(201);
    const unknown = freshEmail();
    for (let i = 1; i <= 3; i++) {
      expect((await login(app, email, `192.0.2.${i}`)).statusCode).toBe(401);
      expect((await login(app, unknown, `192.0.2.${i}`)).statusCode).toBe(401);
    }
    const real = await login(app, email, "192.0.2.50");
    const none = await login(app, unknown, "192.0.2.50");
    expect(real.statusCode).toBe(429);
    expect(none.statusCode).toBe(429);
    expect(real.json()).toEqual(TOO_MANY);
    expect(none.body).toBe(real.body); // no hint whether the account exists
    expect(none.headers["retry-after"]).toBe(real.headers["retry-after"]);

    // The accepted trade: the owner, with the right password from a fresh address, waits out the window too.
    expect((await login(app, email, "192.0.2.99", PASSWORD)).statusCode).toBe(429);
    t += 15 * 60_000;
    expect((await login(app, email, "192.0.2.99", PASSWORD)).statusCode).toBe(200);
    await app.close();
  });

  it("a try refused by the ip|email rule does not count against the totals", async () => {
    const app = buildApp({
      db, loginLimiter: new LoginLimiter(2), loginTotals: new LoginTotals({ perIp: 4, perAccount: 1000 }),
    });
    const email = freshEmail();
    for (let i = 0; i < 2; i++) expect((await login(app, email, "198.51.100.30")).statusCode).toBe(401);
    for (let i = 0; i < 5; i++) expect((await login(app, email, "198.51.100.30")).statusCode).toBe(429);
    // 2 of the per-IP 4 were spent; 2 more emails still get a real answer.
    expect((await login(app, freshEmail(), "198.51.100.30")).statusCode).toBe(401);
    expect((await login(app, freshEmail(), "198.51.100.30")).statusCode).toBe(401);
    expect((await login(app, freshEmail(), "198.51.100.30")).statusCode).toBe(429);
    await app.close();
  });

  it("B-06 (security review): a try the per-IP total refuses never reaches the ip|email limiter (no key, no eviction)", async () => {
    const limiter = new LoginLimiter(10, 15 * 60_000, Date.now, 5);
    const app = buildApp({ db, loginLimiter: limiter, loginTotals: new LoginTotals({ perIp: 2, perAccount: 1000 }) });
    const victim = freshEmail();
    expect((await login(app, victim, "198.51.100.40")).statusCode).toBe(401); // the victim's own counted try
    for (let i = 0; i < 2; i++) expect((await login(app, freshEmail(), "198.51.100.41")).statusCode).toBe(401);
    const held = limiter.size;
    for (let i = 0; i < 10; i++) expect((await login(app, freshEmail(), "198.51.100.41")).statusCode).toBe(429);
    expect(limiter.size).toBe(held); // the refused tries added no keys, so they evicted no one
    expect(limiter.peek(LoginLimiter.key("198.51.100.40", victim))).toMatchObject({ allowed: true });
    for (let i = 0; i < 9; i++) await login(app, victim, "198.51.100.40");
    expect((await login(app, victim, "198.51.100.40")).statusCode).toBe(429); // its 10 tries were all still counted
    await app.close();
  });

  it("B-06: a full LoginLimiter takes a new key in constant time (no scan of every live entry per key)", () => {
    const T0 = Date.parse("2026-12-06T12:00:00Z"); // a real clock's numbers (the old prune's throttle compared to 0)
    let t = T0;
    const l = new LoginLimiter(10, 15 * 60_000, () => t);
    for (let i = 0; i < 50_000; i++) l.hit(`fill-${i}`);
    expect(l.size).toBe(50_000);
    t = T0 + 1;
    const t0 = performance.now();
    for (let i = 0; i < 2_000; i++) l.hit(`new-${i}`);
    const ms = performance.now() - t0;
    expect(ms, `2,000 new keys into a full limiter took ${ms.toFixed(0)} ms`).toBeLessThan(100);
    expect(l.size).toBe(50_000);
    expect(l.peek("fill-0").allowed).toBe(true); // evicted, oldest first
    expect(l.hit("new-1999").allowed).toBe(true);
    t = T0 + 15 * 60_000; // every fill- key's window is over: they go, the new- ones stay
    l.hit("after");
    expect(l.size).toBeLessThanOrEqual(2_001);
  });
});

describe("H2 argon2 work bound", () => {
  it("login (known and unknown email) and sign-up answer 503 + Retry-After while argon2 work is full, then work again", async () => {
    const work = new PasswordWork({ concurrency: 1, queue: 0, retryAfterSec: 2 });
    const app = buildApp({ db, passwordWork: work });
    const { res, email } = await signup(app);
    expect(res.statusCode).toBe(201);

    const busy = hold(work);
    for (const r of [
      await login(app, email, "198.51.100.40", PASSWORD),
      await login(app, freshEmail(), "198.51.100.40"),
      (await signup(app)).res,
    ]) {
      expect(r.statusCode).toBe(503);
      expect(r.json()).toEqual({ error: PASSWORD_BUSY });
      expect(r.headers["retry-after"]).toBe("2");
    }
    busy.release();
    await busy.done;
    expect((await login(app, email, "198.51.100.40", PASSWORD)).statusCode).toBe(200);
    expect((await signup(app)).res.statusCode).toBe(201);
    await app.close();
  });

  it("a burst of parallel logins runs at most `concurrency` argon2 verifies at once", async () => {
    const work = new PasswordWork({ concurrency: 2, queue: 100 });
    let peak = 0;
    const run = work.run.bind(work);
    work.run = <T>(fn: () => Promise<T>) => run(async () => { peak = Math.max(peak, work.active); return fn(); });
    const app = buildApp({ db, passwordWork: work, loginTotals: new LoginTotals({ perIp: 1000, perAccount: 1000 }) });
    const results = await Promise.all(Array.from({ length: 8 }, () => login(app, freshEmail(), "198.51.100.41")));
    expect(results.map((r) => r.statusCode)).toEqual(Array(8).fill(401));
    expect(peak).toBe(2);
    await app.close();
  });
});
