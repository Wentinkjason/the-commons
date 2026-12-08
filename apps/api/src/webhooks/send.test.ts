// What: the two Node details WEBHOOK-SPEC 3.3 step 4 and 3.4 leave to the builder, checked on whatever Node runs the
// suite (this box: 24.19.0; CI: 22):
//   1. The real dialer's pinned `lookup` is the only lookup: tls.connect to the host NAME `hooks.test` (which no DNS
//      answers) reaches the stub through it, with net's autoSelectFamily on (lookup asked with {all: true}, wants an
//      array) and off (asked without it, wants address and family), and the certificate is checked against the name.
//   2. A send ignores proxy variables: a child process started with HTTPS_PROXY pointing at a counting listener and
//      NODE_USE_ENV_PROXY=1 (which makes Node's GLOBAL https agent use the proxy on Node 24) still posts straight to
//      the stub through send.ts attempt(), and the proxy hears nothing.
//   3. (2026-12-05, question 4) The URL's port: attempt() dials 443, 8443 or 10000 as the URL says and writes Host as
//      `name:port` off 443 (the bare name on it), while the TLS name stays the bare host.
// Why: if either were wrong, pinning would be a no-op (a second DNS answer decides) or a notice would go through
// whatever proxy the environment names. Neither can be seen from the code alone.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import net from "node:net";
import tls from "node:tls";
import { spawn } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { randomBytes } from "node:crypto";
import { WEBHOOK_LIMITS } from "@commons/shared";
import { HOOKS_CA, HOOKS_CERT, HOOKS_KEY, loopbackListener, ManualTimer, StubReceiver } from "../testing/hooks.js";
import { WebhookSender } from "./sender.js";
import { attempt, pinnedLookup, realDial } from "./send.js";

let stub: StubReceiver;
beforeAll(async () => { stub = await new StubReceiver().start(); });
afterAll(async () => { await stub?.close(); });

const connects = (sock: ReturnType<typeof realDial>) => new Promise<{ remote?: string; authorized: boolean }>((resolve, reject) => {
  sock.once("secureConnect", () => {
    const r = { remote: sock.remoteAddress, authorized: sock.authorized };
    sock.destroy();
    resolve(r);
  });
  sock.once("error", reject);
});

describe("the pinned lookup (3.3 step 4), on this Node", () => {
  it("answers both calling forms", () => {
    const got: unknown[][] = [];
    const lookup = pinnedLookup("203.0.113.5", 4) as (h: string, o: unknown, cb: (...a: unknown[]) => void) => void;
    lookup("x.example.com", { all: true, hints: 0 }, (...a) => got.push(a));
    lookup("x.example.com", { hints: 0 }, (...a) => got.push(a));
    lookup("x.example.com", {}, (...a) => got.push(a));
    expect(got).toEqual([[null, [{ address: "203.0.113.5", family: 4 }]], [null, "203.0.113.5", 4], [null, "203.0.113.5", 4]]);
  });

  it("the real dialer reaches the pinned address for a name no DNS knows, autoSelectFamily on and off, the certificate checked for the name", async () => {
    const before = net.getDefaultAutoSelectFamily();
    try {
      for (const on of [true, false]) {
        net.setDefaultAutoSelectFamily(on);
        const r = await connects(realDial({ host: "hooks.test", address: "127.0.0.1", family: 4, port: stub.port }, { ca: HOOKS_CA }));
        expect(r, `autoSelectFamily ${on}`).toEqual({ remote: "127.0.0.1", authorized: true });
      }
      // The certificate is checked against the name: another name on the same address fails.
      net.setDefaultAutoSelectFamily(before);
      await expect(connects(realDial({ host: "other.test", address: "127.0.0.1", family: 4, port: stub.port }, { ca: HOOKS_CA }))).rejects.toThrow();
      // And with the system's roots (no test CA), the test CA's certificate isn't trusted.
      await expect(connects(realDial({ host: "hooks.test", address: "127.0.0.1", family: 4, port: stub.port }, {}))).rejects.toThrow();
    } finally {
      net.setDefaultAutoSelectFamily(before);
    }
  });
});

describe("the URL's port (question 4, 2026-12-05: 443, 8443 or 10000)", () => {
  it("dials the URL's port (443 when it names none); Host is `name:port` off 443 and the bare name on it; SNI and the certificate stay the name", async () => {
    for (const [url, port, host] of [
      ["https://hooks.test:8443/x?token=T", 8443, "hooks.test:8443"],
      ["https://hooks.test:10000/x", 10000, "hooks.test:10000"],
      ["https://hooks.test/x", 443, "hooks.test"],
      ["https://hooks.test:443/x", 443, "hooks.test"],
    ] as const) {
      const before = stub.received.length;
      const targets: { host: string; port: number; address: string }[] = [];
      const r = await attempt({
        url, body: "{}", headers: { "content-type": "application/json" },
        resolve: async () => [{ address: "1.1.1.1", family: 4 }],
        // A dialer that records what it was asked for and connects the stub: TLS to the stub's port on loopback with the
        // target's NAME as SNI (the stub's certificate is for hooks.test, so a wrong servername fails the handshake).
        dial: (t, o) => {
          targets.push({ host: t.host, port: t.port, address: t.address });
          const s = tls.connect({ host: "127.0.0.1", port: stub.port, servername: t.host, ca: o.ca, ALPNProtocols: ["http/1.1"] });
          Object.defineProperty(s, "remoteAddress", { get: () => t.address, configurable: true });
          return s;
        },
        setTimer: (fn, ms) => { const x = setTimeout(fn, ms); return () => clearTimeout(x); },
        now: Date.now, ca: HOOKS_CA,
      });
      expect(r, url).toMatchObject({ status: 200 });
      expect(targets, url).toEqual([{ host: "hooks.test", port, address: "1.1.1.1" }]);
      const got = stub.received.slice(before);
      expect(got, url).toHaveLength(1);
      expect(got[0].headers.host, url).toBe(host);
      expect(got[0].url, url).toBe(new URL(url).pathname + new URL(url).search);
    }
  });

  it("a test's `port` changes only the TCP port dialed: Host still says the URL's", async () => {
    const before = stub.received.length;
    const ports: number[] = [];
    const r = await attempt({
      url: "https://hooks.test:8443/y", body: "{}", headers: {}, port: stub.port,
      resolve: async () => [{ address: "1.1.1.1", family: 4 }],
      dial: (t, o) => {
        ports.push(t.port);
        const s = tls.connect({ host: "127.0.0.1", port: t.port, servername: t.host, ca: o.ca });
        Object.defineProperty(s, "remoteAddress", { get: () => t.address, configurable: true });
        return s;
      },
      setTimer: (fn, ms) => { const x = setTimeout(fn, ms); return () => clearTimeout(x); },
      now: Date.now, ca: HOOKS_CA,
    });
    expect(r).toMatchObject({ status: 200 });
    expect(ports).toEqual([stub.port]);
    expect(stub.received.slice(before)[0].headers.host).toBe("hooks.test:8443");
  });
});

describe("no proxy (3.4), on this Node", () => {
  it("with HTTPS_PROXY set and NODE_USE_ENV_PROXY=1, a send still goes straight to the receiver and the proxy hears nothing", async () => {
    const proxy = await loopbackListener();
    try {
      const sendUrl = pathToFileURL(fileURLToPath(new URL("./send.ts", import.meta.url))).href;
      const child = `
        import https from "node:https";
        import tls from "node:tls";
        const { attempt } = await import(${JSON.stringify(sendUrl)});
        const env = process.env;
        let hits = 0;
        const server = https.createServer({ key: env.T_KEY, cert: env.T_CERT }, (req, res) => { hits++; req.resume(); res.end("ok"); });
        await new Promise((r) => server.listen(0, "127.0.0.1", r));
        const port = server.address().port;
        const r = await attempt({
          url: "https://hooks.test/x", body: "{}", headers: { "content-type": "application/json" },
          resolve: async () => [{ address: "1.1.1.1", family: 4 }],
          dial: (t, o) => {
            const s = tls.connect({ host: "127.0.0.1", port, servername: t.host, ca: o.ca });
            Object.defineProperty(s, "remoteAddress", { get: () => t.address });
            return s;
          },
          setTimer: (fn, ms) => { const x = setTimeout(fn, ms); return () => clearTimeout(x); },
          now: Date.now, ca: env.T_CA,
        });
        server.close();
        console.log(JSON.stringify({ status: r.status ?? null, error: r.error ?? null, hits, node: process.version }));
      `;
      const env = {
        ...process.env, NODE_USE_ENV_PROXY: "1", HTTPS_PROXY: `http://127.0.0.1:${proxy.port}`, https_proxy: `http://127.0.0.1:${proxy.port}`,
        HTTP_PROXY: `http://127.0.0.1:${proxy.port}`, NO_PROXY: "", no_proxy: "", T_KEY: HOOKS_KEY, T_CERT: HOOKS_CERT, T_CA: HOOKS_CA,
      };
      const out = await new Promise<string>((resolve, reject) => {
        const p = spawn(process.execPath, ["--import", "tsx", "--input-type=module", "-e", child], {
          env, cwd: fileURLToPath(new URL("../..", import.meta.url)),
        });
        let o = "";
        let e = "";
        p.stdout.on("data", (d) => (o += d));
        p.stderr.on("data", (d) => (e += d));
        p.on("close", (code) => (code === 0 ? resolve(o) : reject(new Error(`child exited ${code}: ${e}`))));
      });
      const r = JSON.parse(out.trim().split("\n").at(-1)!);
      expect(r).toMatchObject({ status: 200, error: null, hits: 1 });
      expect(proxy.count()).toBe(0);
    } finally {
      await proxy.close();
    }
  }, 30_000);
});

describe("review 21 WH03 (2026-12-08): DNS lookups that outlive their 3 s deadline", () => {
  it("the sender never has more than inFlightPerProcess lookups really outstanding: past that an attempt fails `dns` at once, and a lookup that ends frees its place", async () => {
    let outstanding = 0;
    let started = 0;
    const hung: (() => void)[] = [];
    // A resolver whose lookups never answer until the test lets them (getaddrinfo stuck on a dead DNS server).
    const resolve = () => {
      started++;
      outstanding++;
      return new Promise<never>((_, reject) => hung.push(() => { outstanding--; reject(new Error("ETIMEOUT")); }));
    };
    const timer = new ManualTimer();
    const sender = new WebhookSender({ now: () => new Date() } as never, { sealKey: randomBytes(32), resolve, setTimer: timer.setTimer, everyMs: 0 });
    const errors: (string | undefined)[] = [];
    for (let i = 0; i < 20; i++) {
      const p = sender.attempt({ url: "https://hooks.test/x", body: "{}", headers: {} });
      await new Promise((r) => setImmediate(r));
      timer.fire(); // the 3 s deadline: the attempt ends, its lookup doesn't
      errors.push((await p).error);
    }
    expect(errors.every((e) => e === "dns")).toBe(true);
    expect(started).toBe(WEBHOOK_LIMITS.inFlightPerProcess);
    expect(outstanding).toBe(WEBHOOK_LIMITS.inFlightPerProcess);
    hung.shift()!(); // one lookup ends at last: its place is free again
    await new Promise((r) => setImmediate(r));
    const p = sender.attempt({ url: "https://hooks.test/x", body: "{}", headers: {} });
    await new Promise((r) => setImmediate(r));
    timer.fire();
    await p;
    expect(started).toBe(WEBHOOK_LIMITS.inFlightPerProcess + 1);
    for (const h of hung.splice(0)) h();
  });
});
