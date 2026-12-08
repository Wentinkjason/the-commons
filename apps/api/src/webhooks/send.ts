// What: one webhook attempt (WEBHOOK-SPEC 3.3 and 3.4): resolve the host again (3 s), check every answer
// (addresses.ts), connect only to an address just checked (IPv4 first, at most two tried), check on secureConnect that
// the socket really reached that address, then POST the notice over that one socket, follow no redirect, read at most
// 4 KB of the answer and keep only its status. 10 s from the connection's start to the end of reading.
// Why: this is the server's first connection to a host a user names. A name that resolved to a public address at save
// can resolve to 127.0.0.1 or 169.254.169.254 now (rebinding), and a client that resolves twice (once to check, once to
// connect) connects to whatever the second answer says. So the address is checked and pinned here, at every send.
// How:
//   - The connection is made by `dial` (default realDial): tls.connect to the host NAME, with a `lookup` that answers
//     only the pinned address, so SNI, the Host header and the certificate check all use the name while the TCP
//     connection can only go where we checked. pinnedLookup answers both of Node's calling forms: `{all: true}` wants an
//     array (net's autoSelectFamily, on by default since Node 20), otherwise (address, family). Checked on Node 24.19.0
//     (this box, 2026-12-04): autoSelectFamily on calls it with {hints: 0, all: true}, off with {hints: 0}; both
//     connected. Node 22 (CI) was not available here to check.
//   - The request is node:https `request` with `createConnection` handing over that already-checked socket and no agent
//     at all: no pooling (a new connection per attempt), no proxy. Checked on Node 24.19.0: with HTTPS_PROXY set and
//     NODE_USE_ENV_PROXY=1 the GLOBAL agent goes through the proxy, `agent: false` and this createConnection form do
//     not (they went direct); without NODE_USE_ENV_PROXY nothing reads the proxy variables. The API never sets it.
//   - TLS on Node's defaults (certificate and name checked, TLS 1.2 or later), no client certificate. `ca` replaces the
//     trusted roots in tests only (a constructor option of the sender; no environment variable reaches it).
//   - Ports (2026-12-05, WEBHOOK-SPEC question 4): the URL's port is dialed (443, 8443 or 10000, rules.ts), and the
//     Host header is `name:port` on 8443 and 10000, the bare name on 443; SNI and the certificate check stay the name.
//   - K1 (2026-12-05): `keepBody` keeps the answer's first 4 KB as text (a Claude routine's session link and 400 reason,
//     read by routine.ts, never logged); `wrote` says the request reached a checked socket (a routine's fire with no
//     answer after that is `uncertain`). Every other style keeps only the status, as before.
// How to tell it works: webhooks/delivery.test.ts and webhooks/ssrf.test.ts (a stub receiver over real HTTPS).
// What makes it stale: Node changing lookup's calling forms or making request() read proxy variables without an agent
// (re-run the two checks above), HTTP/2 (not offered: ALPN http/1.1 only).
import https from "node:https";
import tls, { type TLSSocket } from "node:tls";
import dns from "node:dns";
import { WEBHOOK_LIMITS, type WebhookError } from "@commons/shared";
import { allowedAddress } from "./addresses.js";

export interface ResolvedAddress { address: string; family: 4 | 6 }
/** Host name -> every address it resolves to (all of them: each one is checked). */
export type Resolver = (host: string) => Promise<ResolvedAddress[]>;
export interface DialTarget { host: string; address: string; family: 4 | 6; port: number }
/** Opens the TLS connection to `target.address` for `target.host`; not yet connected when returned. */
export type Dialer = (target: DialTarget, opts: { ca?: string | string[] }) => TLSSocket;
/** setTimeout, injectable: returns its cancel. Tests fire the attempt's deadlines by hand. */
export type SetTimer = (fn: () => void, ms: number) => () => void;

export const realTimer: SetTimer = (fn, ms) => {
  const t = setTimeout(fn, ms);
  t.unref?.();
  return () => clearTimeout(t);
};

/** dns.lookup, every answer (all: true). */
export const systemResolve: Resolver = async (host) =>
  (await dns.promises.lookup(host, { all: true })).map((a) => ({ address: a.address, family: a.family === 6 ? 6 : 4 }));

/** A lookup that answers only `address`, in whichever form net asks for (see the header). */
export function pinnedLookup(address: string, family: 4 | 6) {
  return (_host: string, options: unknown, cb?: unknown) => {
    const done = (typeof options === "function" ? options : cb) as (...a: unknown[]) => void;
    const all = !!options && typeof options === "object" && (options as { all?: unknown }).all === true;
    if (all) done(null, [{ address, family }]);
    else done(null, address, family);
  };
}

/** The real connection: TLS to the host name, the TCP connection pinned to the checked address by `lookup`. */
export const realDial: Dialer = (t, opts) => tls.connect({
  host: t.host,
  port: t.port,
  servername: t.host,
  lookup: pinnedLookup(t.address, t.family) as never,
  minVersion: "TLSv1.2",
  ALPNProtocols: ["http/1.1"],
  ...(opts.ca ? { ca: opts.ca } : {}),
});

/**
 * Review 21 WH03 (2026-12-08, outside review 21): resolveWithin's deadline ends the attempt, not the lookup (getaddrinfo
 * can't be cancelled and holds a libuv pool thread until it gives up). This wraps a resolver so at most `max` of its
 * lookups are really outstanding, counted until each one settles; past that a lookup fails at once (the attempt is `dns`,
 * the ladder retries it), so a dead DNS server can't pile lookups up behind the sender's 8 sends.
 */
export function boundedResolver(resolve: Resolver, max: number): Resolver {
  let outstanding = 0;
  return (host) => {
    if (outstanding >= max) return Promise.reject(new Error("dns lookups busy"));
    outstanding++;
    let p: Promise<ResolvedAddress[]>;
    try {
      p = Promise.resolve(resolve(host)); // called now, as before the bound: no extra tick before the lookup starts
    } catch (err) {
      p = Promise.reject(err);
    }
    p.then(() => { outstanding--; }, () => { outstanding--; });
    return p;
  };
}

export type ResolveOutcome = { answers: ResolvedAddress[] } | { failed: "timeout" | "none" };

/** Resolve within WEBHOOK_LIMITS.dnsTimeoutMs. No answer (or an error) is "none"; the clock running out is "timeout". */
export function resolveWithin(resolve: Resolver, host: string, setTimer: SetTimer, signal?: AbortSignal): Promise<ResolveOutcome> {
  return new Promise((done) => {
    let over = false;
    const finish = (r: ResolveOutcome) => {
      if (over) return;
      over = true;
      cancel();
      signal?.removeEventListener("abort", onAbort);
      done(r);
    };
    const onAbort = () => finish({ failed: "timeout" });
    const cancel = setTimer(() => finish({ failed: "timeout" }), WEBHOOK_LIMITS.dnsTimeoutMs);
    signal?.addEventListener("abort", onAbort);
    resolve(host).then(
      (answers) => finish(answers.length ? { answers } : { failed: "none" }),
      () => finish({ failed: "none" }),
    );
  });
}

export interface AttemptOptions {
  url: string;
  body: string;
  headers: Record<string, string>;
  resolve: Resolver;
  dial: Dialer;
  setTimer: SetTimer;
  /** Milliseconds now, for `ms` (the sender's clock). */
  now: () => number;
  /** Tests only: a CA to trust instead of the system's. */
  ca?: string | string[];
  /**
   * Tests only: the TCP port dialed instead of the URL's (a stub receiver on an ephemeral port). Without it the URL's
   * port is dialed (443, 8443 or 10000: rules.ts). The Host header and the certificate still use the URL.
   */
  port?: number;
  /** Aborted by the sender's stop(); the attempt ends at once with `aborted`. */
  signal?: AbortSignal;
  /**
   * K1: keep the answer's first readMaxBytes as text (a Claude routine's 200 carries its session link, a 400 its reason;
   * routine.ts reads them). Off for every other style: there only the status is kept (3.4).
   */
  keepBody?: boolean;
}

/**
 * One attempt's outcome: a status (any, 3xx included), or why there is none. `ms` from the start, DNS included.
 * `retryAfter`: a 429's or 503's Retry-After, read only to schedule the next try (4.4); never stored or logged.
 * `wrote` (K1): the request was handed to a connected, checked socket, so the receiver may have acted on it even with no
 * answer (a Claude routine's fire is then `uncertain`, never retried). `body` (K1): the answer's text, with `keepBody`.
 */
export interface AttemptResult {
  status?: number; error?: WebhookError | "aborted"; ms: number; address?: string; retryAfter?: string; wrote?: boolean; body?: string;
}

const stripMapped = (a: string | undefined) => (a ?? "").replace(/^::ffff:/i, "");

/** An https URL's port as a number: the parser leaves the default (443) out, so empty reads 443. */
export const urlPort = (url: URL): number => (url.port ? Number(url.port) : 443);

export async function attempt(o: AttemptOptions): Promise<AttemptResult> {
  const start = o.now();
  const took = () => Math.max(0, Math.round(o.now() - start));
  if (o.signal?.aborted) return { error: "aborted", ms: 0 };
  const url = new URL(o.url);
  const host = url.hostname.toLowerCase();
  // 3.3 step 1: resolve again; one refused answer and no connection is opened.
  const r = await resolveWithin(o.resolve, host, o.setTimer, o.signal);
  if (o.signal?.aborted) return { error: "aborted", ms: took() };
  if ("failed" in r) return { error: "dns", ms: took() };
  if (!r.answers.every((a) => allowedAddress(a.address))) return { error: "private_address", ms: took() };
  // 3.3 step 2: IPv4 first, at most two addresses, each one checked above.
  const ordered = [...r.answers.filter((a) => a.family === 4), ...r.answers.filter((a) => a.family === 6)].slice(0, 2);
  // The URL's port (2026-12-05: 443, 8443 or 10000, rules.ts); the parser leaves 443 out, so empty is 443.
  const port = o.port ?? urlPort(url);

  const deadline = new AbortController();
  const cancel = o.setTimer(() => deadline.abort("timeout"), WEBHOOK_LIMITS.attemptTimeoutMs);
  const stop = () => deadline.abort("aborted");
  o.signal?.addEventListener("abort", stop);
  try {
    let last: WebhookError = "connect";
    for (const a of ordered) {
      const c = await connectPinned(o, { host, address: a.address, family: a.family, port }, deadline.signal);
      if ("socket" in c) return { ...(await post(o, url, c.socket, deadline.signal)), ms: took(), address: a.address, wrote: true };
      if (c.error === "connect") {
        last = "connect";
        continue; // the next checked address, if there is one
      }
      return { error: c.error, ms: took() };
    }
    return { error: last, ms: took() };
  } finally {
    cancel();
    o.signal?.removeEventListener("abort", stop);
  }
}

type Connected = { socket: TLSSocket } | { error: WebhookError | "aborted" };

/** The TLS connection to one checked address; on secureConnect its remote address must be the pinned one (3.3 step 3). */
function connectPinned(o: AttemptOptions, target: DialTarget, signal: AbortSignal): Promise<Connected> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve({ error: signal.reason as "timeout" | "aborted" });
    let sock: TLSSocket;
    try {
      sock = o.dial(target, { ca: o.ca });
    } catch {
      return resolve({ error: "connect" });
    }
    let tcp = false;
    let over = false;
    const finish = (c: Connected) => {
      if (over) return;
      over = true;
      signal.removeEventListener("abort", onAbort);
      if (!("socket" in c)) sock.destroy();
      resolve(c);
    };
    const onAbort = () => finish({ error: signal.reason as "timeout" | "aborted" });
    signal.addEventListener("abort", onAbort);
    sock.once("connect", () => { tcp = true; });
    sock.once("secureConnect", () => {
      // A connection that reached anything but the address just checked is cut before a byte of the notice is written.
      if (stripMapped(sock.remoteAddress) !== stripMapped(target.address)) return finish({ error: "private_address" });
      finish({ socket: sock });
    });
    // Before TCP connects it is `connect`; after, a failed handshake or certificate is `tls`.
    sock.once("error", () => finish({ error: tcp ? "tls" : "connect" }));
    sock.once("close", () => finish({ error: tcp ? "tls" : "connect" }));
  });
}

type Posted = { status?: number; error?: WebhookError | "aborted"; retryAfter?: string; body?: string };

/**
 * POST over the checked socket; the status is all that is kept (and, with keepBody, the answer's first readMaxBytes as
 * text: K1). Reads at most readMaxBytes, then cuts the socket.
 */
function post(o: AttemptOptions, url: URL, socket: TLSSocket, signal: AbortSignal): Promise<Posted> {
  return new Promise((resolve) => {
    let status: number | undefined;
    let retryAfter: string | undefined;
    const kept: Buffer[] = [];
    let over = false;
    const finish = (r: Posted) => {
      if (over) return;
      over = true;
      signal.removeEventListener("abort", onAbort);
      socket.destroy();
      const body = o.keepBody && r.status !== undefined ? Buffer.concat(kept).subarray(0, WEBHOOK_LIMITS.readMaxBytes).toString("utf8") : undefined;
      resolve({ ...r, ...(r.status !== undefined && retryAfter !== undefined ? { retryAfter } : {}), ...(body !== undefined ? { body } : {}) });
    };
    // The clock running out after the status arrived still keeps the status (the answer was given); before, `timeout`.
    const onAbort = () => finish(status !== undefined ? { status } : { error: signal.reason as "timeout" | "aborted" });
    if (signal.aborted) return onAbort();
    signal.addEventListener("abort", onAbort);
    const req = https.request({
      host: url.hostname,
      // With no agent, Node's default port is 80 and the Host header would say hooks.example.com:80. `defaultPort` 443
      // and the URL's own port (2026-12-05: 443, 8443 or 10000, rules.ts) make Node write Host as the bare name on 443
      // and `name:port` on the others (RFC 9110 7.2: the port goes in Host when it isn't the scheme's default). Only the
      // Host header reads this: the socket is the checked one below (dialed to the URL's port, or a test's), and TLS
      // SNI is the bare name (realDial's servername).
      port: urlPort(url),
      defaultPort: 443,
      path: `${url.pathname}${url.search}`,
      method: "POST",
      headers: o.headers,
      createConnection: () => socket, // the checked socket; no agent, so no pool and no proxy
      maxHeaderSize: 16_384,
    });
    req.on("response", (res) => {
      status = res.statusCode ?? 0;
      const ra = res.headers["retry-after"];
      if ((status === 429 || status === 503) && typeof ra === "string") retryAfter = ra.slice(0, 64);
      let read = 0;
      res.on("data", (chunk: Buffer) => {
        if (o.keepBody && read < WEBHOOK_LIMITS.readMaxBytes) kept.push(chunk);
        read += chunk.length;
        if (read >= WEBHOOK_LIMITS.readMaxBytes) finish({ status }); // enough: the rest is never read
      });
      res.on("end", () => finish({ status }));
      res.on("error", () => finish({ status }));
      res.on("close", () => finish({ status }));
    });
    req.on("error", () => finish(status !== undefined ? { status } : { error: "connect" }));
    req.end(o.body);
  });
}
