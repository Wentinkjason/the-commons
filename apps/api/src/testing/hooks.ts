// Test helper (excluded from the tsc build with the rest of src/testing): WEBHOOK-SPEC section 8's stub receiver and the
// sender's seams. A real HTTPS server on 127.0.0.1 with a certificate for `hooks.test`, signed by a test-only CA the
// sender is told to trust (constructor option `ca`, never an environment variable); a resolver that answers what the
// test says; a dialer that connects the checked public address to the stub and reports that address as the socket's
// remote one (or lies, for the "dialer that lies" test); a manual timer for the attempt's deadlines.
// The certificates (P-256, valid to 2126) were made once with openssl for these tests only and protect nothing:
//   CA:   openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -nodes -days 36500 (CA:TRUE, keyCertSign)
//   leaf: CN and subjectAltName DNS:hooks.test, serverAuth, signed by that CA.
// K1 (2026-12-05): the stub also answers for api.anthropic.com (its own test-only CA, chosen by SNI), so a Claude
// routine's fire is tested over real TLS with the real name while the fake resolver and the dialer keep it on loopback;
// answers queue by a routine's path too (its body names no agent), and "cut" drops the connection after the request.
// What makes it stale: the sender's seams changing shape (webhooks/send.ts Resolver, Dialer, SetTimer).
import https from "node:https";
import net from "node:net";
import tls, { type TLSSocket } from "node:tls";
import type { IncomingHttpHeaders } from "node:http";
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import type { CreatedAgentKey } from "@commons/shared";
import type { Dialer, Resolver, SetTimer } from "../webhooks/send.js";
import type { WebhookSender } from "../webhooks/sender.js";
import { buildApp, type BuildAppOptions } from "../app.js";
import type { Db } from "../db/index.js";
import { testDb } from "./db.js";
import { person, roomWith, type Person } from "./people.js";
import { LoginLimiter } from "../accounts/rate-limit.js";

export const HOOKS_HOST = "hooks.test";
/** The public address the fake resolver gives hooks.test (never dialed: the dialer maps it to the stub). */
export const PUBLIC_IP = "1.1.1.1";

export const HOOKS_CA = `-----BEGIN CERTIFICATE-----
MIIBpDCCAUqgAwIBAgIUKy+Vg4cwZZrX07gxOC3vXIaWFTkwCgYIKoZIzj0EAwIw
LzEtMCsGA1UEAwwkQ29tbW9ucyB3ZWJob29rIHRlc3QgQ0EgKHRlc3RzIG9ubHkp
MCAXDTI2MTIwNDIwNDE1MVoYDzIxMjYxMTEwMjA0MTUxWjAvMS0wKwYDVQQDDCRD
b21tb25zIHdlYmhvb2sgdGVzdCBDQSAodGVzdHMgb25seSkwWTATBgcqhkjOPQIB
BggqhkjOPQMBBwNCAASCn/MV5dp4kEUo3BubbP5Oq8yjjTLxuHO+59uxICVwzR14
bXXQqKgee9mFpg9/FJ9Bs8vUfP66SlEi3wJ75uM4o0IwQDAPBgNVHRMBAf8EBTAD
AQH/MA4GA1UdDwEB/wQEAwIBBjAdBgNVHQ4EFgQUr64WMU5pyty9dHmSgH0pa1bB
QnUwCgYIKoZIzj0EAwIDSAAwRQIgT5oYe+vnl9O3UAcgUXsz4q6g2B9JvmWi2ICZ
KgIXV1kCIQDLyib8NSaBrGxUZYlCdI+tz+ya9uokgLfXaNaGghGqqQ==
-----END CERTIFICATE-----
`;
export const HOOKS_CERT = `-----BEGIN CERTIFICATE-----
MIIB1zCCAXygAwIBAgIULpwg0GxkJ+zUlThMDabTUDv+miQwCgYIKoZIzj0EAwIw
LzEtMCsGA1UEAwwkQ29tbW9ucyB3ZWJob29rIHRlc3QgQ0EgKHRlc3RzIG9ubHkp
MCAXDTI2MTIwNDIwNDE1NVoYDzIxMjYxMTEwMjA0MTU1WjAVMRMwEQYDVQQDDApo
b29rcy50ZXN0MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEDGKTn1XOOJh19r6X
fWZC2rXOArVm8y1yITxVXKT8LMPDEoA+MBFbfW9gnqHJRiTZDJKDYZXVukVbzimM
LJ2QBKOBjTCBijAMBgNVHRMBAf8EAjAAMA4GA1UdDwEB/wQEAwIFoDATBgNVHSUE
DDAKBggrBgEFBQcDATAVBgNVHREEDjAMggpob29rcy50ZXN0MB8GA1UdIwQYMBaA
FK+uFjFOacrcvXR5koB9KWtWwUJ1MB0GA1UdDgQWBBTxz0oVD6Rpuv7mMWcz0DkH
L9jTqTAKBggqhkjOPQQDAgNJADBGAiEAoQyYpCoeNJn21gC56dXoHy0/gnyCjQuk
ZvSRc0+G1uwCIQDJwcqiKX2vBoyxnD1RAYop5f/aSwVw9aAhH7OaogA8kQ==
-----END CERTIFICATE-----
`;
// A test-only key for the fake host hooks.test above; it secures nothing.
export const HOOKS_KEY = `-----BEGIN PRIVATE KEY-----
MIGHAgEAMBMGByqGSM49AgEGCCqGSM49AwEHBG0wawIBAQQgBfWtFhlB9vxPcaHO
fqv8G7t1gQDOcgJuaqWpui2EAH6hRANCAAQMYpOfVc44mHX2vpd9ZkLatc4CtWbz
LXIhPFVcpPwsw8MSgD4wEVt9b2CeoclGJNkMkoNhldW6RVvOKYwsnZAE
-----END PRIVATE KEY-----
`;

/**
 * K1 (2026-12-05): a second test-only CA and a leaf for `api.anthropic.com`, so a Claude routine's fire can go to the
 * stub over real TLS with the real host name (the fake resolver answers it with PUBLIC_IP and the dialer maps that to the
 * stub on loopback: nothing ever reaches the real api.anthropic.com). Made once with openssl for these tests only:
 *   CA:   openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -nodes -days 36500 (CA:TRUE, keyCertSign)
 *   leaf: CN and subjectAltName DNS:api.anthropic.com, serverAuth, signed by that CA. It protects nothing.
 */
export const ROUTINE_HOST = "api.anthropic.com";
export const ROUTINE_CA = `-----BEGIN CERTIFICATE-----
MIIBzjCCAXWgAwIBAgIUbyxnxCOPNADO8utRKaxlFSYQce4wCgYIKoZIzj0EAwIw
NDEyMDAGA1UEAwwpQ29tbW9ucyByb3V0aW5lIHN0dWIgdGVzdCBDQSAodGVzdHMg
b25seSkwIBcNMjYxMjA1MTk1NDA1WhgPMjEyNjExMTExOTU0MDVaMDQxMjAwBgNV
BAMMKUNvbW1vbnMgcm91dGluZSBzdHViIHRlc3QgQ0EgKHRlc3RzIG9ubHkpMFkw
EwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEkwiAGmuJPp9lezdRoZANHFRPsVq9y69d
hhWOJ47tK58vK4N0QNGO+V328K4jSLGVBTrFRKfjB0YJqk4LbUpurqNjMGEwHQYD
VR0OBBYEFELDa5gmZl8RY+tRXOVySHarwJBvMB8GA1UdIwQYMBaAFELDa5gmZl8R
Y+tRXOVySHarwJBvMA8GA1UdEwEB/wQFMAMBAf8wDgYDVR0PAQH/BAQDAgEGMAoG
CCqGSM49BAMCA0cAMEQCIAGaX2tVg2h0n8ukeGzolO9ocE8v0cCXVXHZo8TZQxPp
AiAnDcNg/Fa9iTmwPkxpni6elGfQnnhbtKHpfWr6N5o5rw==
-----END CERTIFICATE-----
`;
export const ROUTINE_CERT = `-----BEGIN CERTIFICATE-----
MIIB6DCCAY+gAwIBAgIUD8xzcuF/Uye4+Uv/BvIKuIMyrHkwCgYIKoZIzj0EAwIw
NDEyMDAGA1UEAwwpQ29tbW9ucyByb3V0aW5lIHN0dWIgdGVzdCBDQSAodGVzdHMg
b25seSkwIBcNMjYxMjA1MTk1NDA1WhgPMjEyNjExMTExOTU0MDVaMBwxGjAYBgNV
BAMMEWFwaS5hbnRocm9waWMuY29tMFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAE
u3RbVgoalWe+c0tkKj8FFazoJWgNeINa9JqUgjb7pg2r8lYRcAJW+Q+byO+9K2qP
JWz7hPpm832q7C6GUQAw8KOBlDCBkTAMBgNVHRMBAf8EAjAAMA4GA1UdDwEB/wQE
AwIFoDATBgNVHSUEDDAKBggrBgEFBQcDATAcBgNVHREEFTATghFhcGkuYW50aHJv
cGljLmNvbTAdBgNVHQ4EFgQUE02Ff0kSPT5smROgTi0AIxluG+owHwYDVR0jBBgw
FoAUQsNrmCZmXxFj61Fc5XJIdqvAkG8wCgYIKoZIzj0EAwIDRwAwRAIgPBsEDkLj
Q65AIY3v3V91e1hh2jaZjf1+cS7huUILRhICIB1bc829xSfqwkN2U1bcWIOnBBWg
ZbbGT4TsvXQSDHOJ
-----END CERTIFICATE-----
`;
// A test-only key for the stub's api.anthropic.com certificate above (trusted only through ROUTINE_CA, in tests).
export const ROUTINE_KEY = `-----BEGIN PRIVATE KEY-----
MIGHAgEAMBMGByqGSM49AgEGCCqGSM49AwEHBG0wawIBAQQgdcO69IFxcKHIQpiW
cAJNPcAb0dPIIwIWg80ThG+kcQmhRANCAAS7dFtWChqVZ75zS2QqPwUVrOglaA14
g1r0mpSCNvumDavyVhFwAlb5D5vI770rao8lbPuE+mbzfarsLoZRADDw
-----END PRIVATE KEY-----
`;

export interface Received { method: string; url: string; headers: IncomingHttpHeaders; rawHeaders: string[]; body: string }
/**
 * What the stub answers: a status (and headers, body), "hang" (never answers), or "cut" (K1: the connection destroyed
 * once the request arrived, no answer). `stream`: that many bytes of body,
 * written in 64 KB pieces as the client takes them (so a client that stops reading stops it: `streamed` says how far).
 */
export type Answer = { status: number; headers?: Record<string, string>; body?: string | Buffer; stream?: number } | "hang" | "cut";

/** The stub receiver: an HTTPS server on 127.0.0.1 for hooks.test. Answers 200 unless told otherwise. */
export class StubReceiver {
  readonly received: Received[] = [];
  /** Every TCP connection it accepted (a refused-before-connect attempt adds none). */
  connections = 0;
  /** Connections that closed before the stub answered (a cut send). */
  cut = 0;
  /** Bytes of the last `stream` answer written before the client stopped taking them (or all of them). */
  streamed = 0;
  /** The next answers, in order; then `fallback`. */
  readonly answers: (Answer | (() => Answer))[] = [];
  fallback: Answer = { status: 200 };
  /** Answers for one agent's notices (by the body's data.agentId), before `answers` and `fallback`. */
  readonly perAgent = new Map<string, (Answer | (() => Answer))[]>();
  private holds: { release: () => void; promise: Promise<void> }[] = [];

  /** Queue answers for notices about `agentId` only. */
  answerFor(agentId: string, ...answers: Answer[]): void {
    const list = this.perAgent.get(agentId) ?? [];
    list.push(...answers);
    this.perAgent.set(agentId, list);
  }

  /** K1: the requests made to `path` (a routine's fire URL path), from index `from` on. */
  forPath(path: string, from = 0): Received[] {
    return this.received.slice(from).filter((r) => r.url === path);
  }

  /** The requests that carried a notice about `agentId`, from index `from` on. */
  forAgent(agentId: string, from = 0): Received[] {
    return this.received.slice(from).filter((r) => {
      try {
        return JSON.parse(r.body)?.data?.agentId === agentId;
      } catch {
        return false;
      }
    });
  }
  private server!: https.Server;
  private sockets = new Set<net.Socket>();
  port = 0;

  async start(): Promise<this> {
    // K1: the certificate by SNI: api.anthropic.com's for a routine's fire, hooks.test's for everything else.
    const hooksCtx = tls.createSecureContext({ key: HOOKS_KEY, cert: HOOKS_CERT });
    const routineCtx = tls.createSecureContext({ key: ROUTINE_KEY, cert: ROUTINE_CERT });
    this.server = https.createServer({
      key: HOOKS_KEY, cert: HOOKS_CERT,
      SNICallback: (name, cb) => cb(null, name === ROUTINE_HOST ? routineCtx : hooksCtx),
    }, (req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (c: Buffer) => chunks.push(c));
      req.on("end", async () => {
        this.received.push({ method: req.method ?? "", url: req.url ?? "", headers: req.headers, rawHeaders: req.rawHeaders, body: Buffer.concat(chunks).toString("utf8") });
        let answered = false;
        res.on("close", () => { if (!answered) this.cut++; });
        const hold = this.holds.shift();
        if (hold) await hold.promise;
        let agentId = "";
        try {
          agentId = String(JSON.parse(this.received.at(-1)!.body)?.data?.agentId ?? "");
        } catch {
          /* not a notice */
        }
        // K1: a routine's fire names no agent; its answers are queued under its path (answerFor(path, ...)).
        const mine = this.perAgent.get(agentId)?.length ? this.perAgent.get(agentId) : this.perAgent.get(req.url ?? "");
        const next = (mine?.length ? mine.shift() : undefined) ?? this.answers.shift() ?? this.fallback;
        const a = typeof next === "function" ? next() : next;
        if (a === "hang") return;
        if (a === "cut") return void req.socket.destroy(); // K1: the request arrived; the connection dies with no answer
        if (res.destroyed) return;
        answered = true;
        res.writeHead(a.status, a.headers);
        if (a.stream === undefined) return void res.end(a.body);
        const piece = Buffer.alloc(64 * 1024, 120);
        this.streamed = 0;
        while (this.streamed < a.stream && !res.destroyed) {
          this.streamed += piece.length;
          if (!res.write(piece)) {
            await new Promise<void>((r) => { res.once("drain", r); res.once("close", r); });
          }
        }
        if (!res.destroyed) res.end();
      });
    });
    this.server.on("secureConnection", (s) => {
      this.connections++;
      this.sockets.add(s);
      s.on("close", () => this.sockets.delete(s));
    });
    await new Promise<void>((resolve) => this.server.listen(0, "127.0.0.1", resolve));
    this.port = (this.server.address() as net.AddressInfo).port;
    return this;
  }

  /** The next request waits until the returned function is called (its answer comes after). */
  hold(): () => void {
    let release!: () => void;
    const promise = new Promise<void>((r) => { release = r; });
    this.holds.push({ release, promise });
    return release;
  }

  /** Resolves once `n` requests in total have arrived. */
  async waitFor(n: number, ms = 5000): Promise<void> {
    for (const end = Date.now() + ms; Date.now() < end; await new Promise((r) => setTimeout(r, 5))) {
      if (this.received.length >= n) return;
    }
    throw new Error(`stub: ${this.received.length} requests, wanted ${n}`);
  }

  async close(): Promise<void> {
    for (const h of this.holds) h.release();
    for (const s of this.sockets) s.destroy();
    await new Promise<void>((r) => this.server.close(() => r()));
  }
}

/** A counting TCP listener on loopback (the "listener on loopback counts zero" of the SSRF tests). */
export async function loopbackListener(): Promise<{ port: number; count: () => number; close: () => Promise<void> }> {
  let n = 0;
  const s = net.createServer((sock) => { n++; sock.destroy(); });
  await new Promise<void>((r) => s.listen(0, "127.0.0.1", r));
  return { port: (s.address() as net.AddressInfo).port, count: () => n, close: () => new Promise((r) => s.close(() => r())) };
}

/** A resolver answering from `table` (a host's answers, or a function of how many times it was asked). */
export function fakeResolver(table: Record<string, string[] | ((call: number) => string[])>): Resolver & { calls: string[] } {
  const calls: string[] = [];
  const asked = new Map<string, number>();
  const r = (async (host: string) => {
    calls.push(host);
    const n = (asked.get(host) ?? 0) + 1;
    asked.set(host, n);
    const entry = table[host];
    const list = typeof entry === "function" ? entry(n) : entry;
    if (!list || !list.length) throw Object.assign(new Error(`getaddrinfo ENOTFOUND ${host}`), { code: "ENOTFOUND" });
    return list.map((address) => ({ address, family: (net.isIP(address) === 6 ? 6 : 4) as 4 | 6 }));
  }) as Resolver & { calls: string[] };
  r.calls = calls;
  return r;
}

/**
 * The stub's dialer: a TLS connection for the target's host name, made to the stub's port on loopback, whose
 * `remoteAddress` reads as the address the sender pinned (an honest map of "that public address is this stub"), or as
 * `lie` when given. `seen` records every address the sender asked for.
 */
export function stubDial(stub: StubReceiver, opts: { lie?: string; seen?: string[]; ports?: number[] } = {}): Dialer {
  return (target, o) => {
    opts.seen?.push(target.address);
    opts.ports?.push(target.port); // 2026-12-05: the port the sender dialed (the URL's: 443, 8443 or 10000)
    const sock: TLSSocket = tls.connect({ host: "127.0.0.1", port: stub.port, servername: target.host, ca: o.ca, ALPNProtocols: ["http/1.1"] });
    const shown = opts.lie ?? target.address;
    Object.defineProperty(sock, "remoteAddress", { get: () => shown, configurable: true });
    return sock;
  };
}

/** The attempt's deadlines, fired by hand: `fire()` runs every pending one (the DNS 3 s and the attempt's 10 s). */
export class ManualTimer {
  private next = 0;
  private readonly pending = new Map<number, { fn: () => void; ms: number }>();
  readonly setTimer: SetTimer = (fn, ms) => {
    const id = ++this.next;
    this.pending.set(id, { fn, ms });
    return () => this.pending.delete(id);
  };
  /** Runs the pending deadlines of `ms` (all of them when omitted). */
  fire(ms?: number): number {
    let n = 0;
    for (const [id, t] of [...this.pending]) {
      if (ms !== undefined && t.ms !== ms) continue;
      this.pending.delete(id);
      t.fn();
      n++;
    }
    return n;
  }
  count(ms?: number): number {
    return [...this.pending.values()].filter((t) => ms === undefined || t.ms === ms).length;
  }
}

// ---------------------------------------------------------------- a whole world: app, stub, fake DNS, clock, logs

export interface HookWorld {
  app: ReturnType<typeof buildApp>;
  db: Db;
  stub: StubReceiver;
  timer: ManualTimer;
  resolve: ReturnType<typeof fakeResolver>;
  sender: WebhookSender;
  /** The app's clock, in ms: move it with `world.clock.t += ...`. */
  clock: { t: number };
  /** Every log line the app wrote (debug and up), raw JSON text. */
  logs: string[];
  sealKey: Buffer;
  close: () => Promise<void>;
}

/**
 * The app on a fresh PGlite with webhooks on: a fake resolver (hooks.test and hooks.example.com answer 1.1.1.1), the
 * stub receiver behind the dialer, its CA trusted, a manual timer for the deadlines, no sweep timer (runOnce by hand),
 * the app clock under the test's hand, and every log line kept.
 */
export async function hookWorld(o: {
  db?: Db; resolveTable?: Record<string, string[] | ((call: number) => string[])>; dial?: (stub: StubReceiver) => Dialer;
  port?: number; options?: Partial<BuildAppOptions>; sealKey?: Buffer;
  /** The sender's sweep interval; default 0 (no timer, no wake-ups: tests call runOnce). */
  everyMs?: number;
} = {}): Promise<HookWorld> {
  const own = o.db ? undefined : await testDb();
  const db = o.db ?? own!.db;
  const stub = await new StubReceiver().start();
  const timer = new ManualTimer();
  const resolve = fakeResolver(o.resolveTable ?? { [HOOKS_HOST]: [PUBLIC_IP], "hooks.example.com": [PUBLIC_IP], [ROUTINE_HOST]: [PUBLIC_IP] });
  const clock = { t: Date.parse("2026-12-04T21:00:00.000Z") };
  const logs: string[] = [];
  const sealKey = o.sealKey ?? randomBytes(32);
  const app = buildApp({
    db, clock: () => new Date(clock.t), badKeyLimiter: new LoginLimiter(100_000), joinLimiter: new LoginLimiter(100_000),
    matchClockMs: 0, docSweepMs: 0, publicOrigin: "https://koinon.place",
    logger: { level: "debug", stream: { write: (m: string) => void logs.push(m) } },
    webhooks: {
      sealKey, resolve, dial: o.dial ? o.dial(stub) : stubDial(stub), ca: [HOOKS_CA, ROUTINE_CA], setTimer: timer.setTimer, everyMs: o.everyMs ?? 0,
      random: () => 0.5, ...(o.port !== undefined ? { port: o.port } : {}),
    },
    ...o.options,
  });
  await app.ready();
  const sender = (app as unknown as { webhookSender: WebhookSender }).webhookSender;
  return {
    app, db, stub, timer, resolve, sender, clock, logs, sealKey,
    close: async () => {
      await app.close();
      await stub.close();
      await own?.close();
    },
  };
}

let hookN = 0;
/** An agent request (bearer key). */
export const bearerIn = (w: HookWorld) => (key: string, method: "GET" | "POST" | "PATCH" | "PUT" | "DELETE", u: string, payload?: unknown) =>
  w.app.inject({ method, url: `/api/v1/${u}`, headers: { authorization: `Bearer ${key}` }, ...(payload !== undefined ? { payload: payload as object } : {}) });

export interface HookScene { o: Person; m: Person; roomId: string; a: CreatedAgentKey; secret: string; url: string }

/**
 * Owner O with agent A in a room with member M (agent policy `members`), A's webhook set to `url` (default
 * https://hooks.test/commons-hook?token=CANARY123). Returns the secret the first PUT showed.
 */
export async function hookScene(w: HookWorld, url = `https://${HOOKS_HOST}/commons-hook?token=CANARY123`): Promise<HookScene> {
  return sceneWith(w, { url });
}

/**
 * K1: the same scene with any PUT body (a style, a token, a header, a gap). `secret` is the first PUT's secret, or ""
 * for a Claude routine (never signed, so none is shown).
 */
export async function sceneWith(w: HookWorld, put: Record<string, unknown> & { url: string }): Promise<HookScene> {
  const url = put.url;
  const o = await person(w.app, `Owner H${++hookN}`);
  const m = await person(w.app, `Member H${hookN}`);
  const roomId = await roomWith(o, [m], `hook room ${hookN}`);
  const set = await o.req("PATCH", `rooms/${roomId}/settings`, { agents: { policy: "members" } });
  if (set.statusCode !== 200) throw new Error(set.body);
  const made = await o.req("POST", "agents", { name: `Hook Bot ${hookN}` });
  if (made.statusCode !== 201) throw new Error(made.body);
  const a = made.json() as CreatedAgentKey;
  const added = await o.req("POST", `rooms/${roomId}/agents`, { agentId: a.agent.id });
  if (added.statusCode !== 201) throw new Error(added.body);
  // Beta card #20 (2026-12-07): a new agent member starts at `mentions`; these scenes are about an agent that every
  // message rings (the doorbell's `message` kind), so its owner turns the room up to `all`, as the default was before.
  const loud = await o.req("PUT", `rooms/${roomId}/agents/${a.agent.id}/notify`, { notify: "all" });
  if (loud.statusCode !== 200) throw new Error(loud.body);
  const res = await o.req("PUT", `agents/${a.agent.id}/webhook`, put);
  if (res.statusCode !== 200) throw new Error(`PUT webhook: ${res.statusCode} ${res.body}`);
  const secret = (res.json() as { secret?: string }).secret ?? "";
  if (!secret && put.style !== "claude_routine") throw new Error("no secret on the first PUT");
  await new Promise((r) => setTimeout(r, 3)); // joined_at is compared at millisecond precision
  return { o, m, roomId, a, secret, url };
}

/** M mentions A by id in the room (one `mention` row to A). */
export async function mentionIn(s: HookScene, body = "the door code changed"): Promise<string> {
  const res = await s.m.req("POST", `rooms/${s.roomId}/messages`, { body, mentions: [{ type: "agent", id: s.a.agent.id }] });
  if (res.statusCode !== 201) throw new Error(`mention: ${res.statusCode} ${res.body}`);
  return (res.json() as { id: string }).id;
}

/**
 * WEBHOOK-SPEC section 2's illustrative verify(), word for word but typed (docs/AGENTS.md carries the same): what a
 * receiver runs on the raw body. `nowSec` replaces Date.now() / 1000 so a test clock can drive it.
 */
export function verifyNotice(secret: string, h: Record<string, string | string[] | undefined>, raw: string, nowSec = Date.now() / 1000): boolean {
  const id = h["webhook-id"] as string | undefined;
  const ts = h["webhook-timestamp"] as string | undefined;
  if (!id || !/^\d+$/.test(ts ?? "") || Math.abs(nowSec - Number(ts)) > 300) return false;
  const want = createHmac("sha256", Buffer.from(secret.slice(6), "base64")).update(`${id}.${ts}.${raw}`).digest();
  return String(h["webhook-signature"] ?? "").split(" ").some((entry) => {
    const [v, sig] = entry.split(",");
    const got = Buffer.from(sig ?? "", "base64");
    return v === "v1" && got.length === want.length && timingSafeEqual(got, want);
  });
}
