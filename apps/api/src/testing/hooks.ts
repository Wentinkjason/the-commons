// Test helper (excluded from the tsc build with the rest of src/testing): WEBHOOK-SPEC section 8's stub receiver and the
// sender's seams. A real HTTPS server on 127.0.0.1 with a certificate for `hooks.test`, signed by a test-only CA the
// sender is told to trust (constructor option `ca`, never an environment variable); a resolver that answers what the
// test says; a dialer that connects the checked public address to the stub and reports that address as the socket's
// remote one (or lies, for the "dialer that lies" test); a manual timer for the attempt's deadlines.
// The certificates (P-256, valid to 2126) were made once with openssl for these tests only and protect nothing:
//   CA:   openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -nodes -days 36500 (CA:TRUE, keyCertSign)
//   leaf: CN and subjectAltName DNS:hooks.test, serverAuth, signed by that CA.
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

export interface Received { method: string; url: string; headers: IncomingHttpHeaders; rawHeaders: string[]; body: string }
/**
 * What the stub answers: a status (and headers, body), or "hang" (never answers). `stream`: that many bytes of body,
 * written in 64 KB pieces as the client takes them (so a client that stops reading stops it: `streamed` says how far).
 */
export type Answer = { status: number; headers?: Record<string, string>; body?: string | Buffer; stream?: number } | "hang";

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
    this.server = https.createServer({ key: HOOKS_KEY, cert: HOOKS_CERT }, (req, res) => {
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
        const mine = this.perAgent.get(agentId);
        const next = (mine?.length ? mine.shift() : undefined) ?? this.answers.shift() ?? this.fallback;
        const a = typeof next === "function" ? next() : next;
        if (a === "hang") return;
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
  const resolve = fakeResolver(o.resolveTable ?? { [HOOKS_HOST]: [PUBLIC_IP], "hooks.example.com": [PUBLIC_IP] });
  const clock = { t: Date.parse("2026-12-04T21:00:00.000Z") };
  const logs: string[] = [];
  const sealKey = o.sealKey ?? randomBytes(32);
  const app = buildApp({
    db, clock: () => new Date(clock.t), badKeyLimiter: new LoginLimiter(100_000), joinLimiter: new LoginLimiter(100_000),
    matchClockMs: 0, docSweepMs: 0, publicOrigin: "https://koinon.place",
    logger: { level: "debug", stream: { write: (m: string) => void logs.push(m) } },
    webhooks: {
      sealKey, resolve, dial: o.dial ? o.dial(stub) : stubDial(stub), ca: HOOKS_CA, setTimer: timer.setTimer, everyMs: o.everyMs ?? 0,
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
  const put = await o.req("PUT", `agents/${a.agent.id}/webhook`, { url });
  if (put.statusCode !== 200) throw new Error(`PUT webhook: ${put.statusCode} ${put.body}`);
  const secret = (put.json() as { secret?: string }).secret;
  if (!secret) throw new Error("no secret on the first PUT");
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
