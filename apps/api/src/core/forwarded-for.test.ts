// What: a client can't pick its own rate-limit address with X-Forwarded-For (closed-beta checklist "fix before
// strangers", ticket d-20261203-052254 item 3). The app is built the way production builds it: TRUST_PROXY from the
// environment (buildApp's default, agents/auth.ts trustProxyFromEnv), set to the value infra/docker-compose.prod.yml
// gives the api (Caddy's fixed address, read from that file here). Every per-address rule reads req.ip: the login
// limits (ip|email, and the per-IP total), invite-mode sign-up refusals, bad agent keys, refused reset codes, audit rows.
//   - From any other peer, X-Forwarded-For is ignored: req.ip is the socket's address, whatever the header says, so a
//     client that changes the header on every try is still one address and meets the login limit's 429 on try 11.
//   - Through the trusted proxy, req.ip is the client the proxy names: two clients behind it are counted apart, and a
//     forged entry a client sent ahead of the one the proxy adds (if a proxy appends rather than replaces) is skipped:
//     the rightmost address that isn't the proxy's is the client (proxy-addr, Fastify's trustProxy with a list).
//   - TRUST_PROXY=1 / true is refused at start (it would believe any header): already agents/auth.test.ts.
// Why: an attacker who could choose req.ip would step around every per-IP limit (guessing passwords, invite codes,
// reset codes, agent keys) and write any address they liked into the audit log.
// How to tell it works: `npm test -w apps/api` (PGlite, app.inject with `remoteAddress` standing in for the peer).
// What makes it stale: the compose file's TRUST_PROXY moving (this test follows it), another proxy hop (a CDN in front of
// Caddy: then TRUST_PROXY must name both and Caddy must trust the CDN), or a limit keyed on something other than req.ip.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildApp } from "../app.js";
import type { Db } from "../db/index.js";
import { testDb } from "../testing/db.js";
import { trustProxyFromEnv } from "../agents/auth.js";

type App = ReturnType<typeof buildApp>;
const repo = fileURLToPath(new URL("../../../../", import.meta.url));

/** TRUST_PROXY as production sets it: the api service's line in infra/docker-compose.prod.yml, and Caddy's address. */
function productionTrustProxy(): string {
  const compose = readFileSync(`${repo}infra/docker-compose.prod.yml`, "utf8");
  const value = /^\s+TRUST_PROXY:\s*"([^"]+)"/m.exec(compose)?.[1];
  const caddy = /ipv4_address:\s*([0-9.]+)/.exec(compose)?.[1];
  expect(value, "TRUST_PROXY in infra/docker-compose.prod.yml").toBeTruthy();
  expect(value, "TRUST_PROXY is Caddy's fixed address").toBe(caddy);
  return value!;
}

const PROBE = "/api/v1/test-probe/ip";
let db: Db;
let close: () => Promise<void>;
let app: App;
let PROXY: string;

beforeAll(async () => {
  ({ db, close } = await testDb());
  PROXY = productionTrustProxy();
  const was = process.env.TRUST_PROXY;
  process.env.TRUST_PROXY = PROXY;
  try {
    app = buildApp({ db, logger: false, sessionSweepMs: 0 }); // no trustProxy option: the environment's, as server.ts
  } finally {
    if (was === undefined) delete process.env.TRUST_PROXY;
    else process.env.TRUST_PROXY = was;
  }
  // What every per-address rule reads. Test-only route, on this app only (core/route-table.test.ts builds its own).
  app.get(PROBE, async (req) => ({ ip: req.ip }));
  await app.ready();
}, 60_000);
afterAll(async () => {
  await app?.close();
  await close?.();
});

const ipOf = async (remoteAddress: string, xff?: string) => {
  const r = await app.inject({ method: "GET", url: PROBE, remoteAddress, ...(xff !== undefined ? { headers: { "x-forwarded-for": xff } } : {}) });
  expect(r.statusCode).toBe(200);
  return r.json().ip as string;
};

let n = 0;
/** One wrong-password login for `email` from the peer `remoteAddress` with this X-Forwarded-For: its status. */
async function wrongLogin(email: string, remoteAddress: string, xff?: string): Promise<number> {
  const r = await app.inject({
    method: "POST", url: "/api/v1/auth/login", remoteAddress,
    headers: { "x-commons": "1", ...(xff !== undefined ? { "x-forwarded-for": xff } : {}) },
    payload: { email, password: "not the password at all" },
  });
  return r.statusCode;
}

describe("X-Forwarded-For with production's TRUST_PROXY", () => {
  it("TRUST_PROXY parses to Caddy's one address (never `true`)", () => {
    expect(trustProxyFromEnv(PROXY)).toEqual([PROXY]);
  });

  it("from a peer that isn't the proxy, the header is ignored: req.ip is the socket's address", async () => {
    for (const forged of ["198.51.100.1", "10.0.0.1", "127.0.0.1", `${PROXY}`, "198.51.100.1, 198.51.100.2", "not-an-address"]) {
      expect(await ipOf("203.0.113.7", forged), forged).toBe("203.0.113.7");
    }
    // Another container on the compose network is not the proxy either.
    expect(await ipOf("172.31.89.130", "198.51.100.1")).toBe("172.31.89.130");
  });

  it("through the proxy, req.ip is the client the proxy names; a client's own entries ahead of it are skipped", async () => {
    expect(await ipOf(PROXY, "198.51.100.23")).toBe("198.51.100.23"); // Caddy replaces the header: just the client
    expect(await ipOf(PROXY, "6.6.6.6, 198.51.100.23")).toBe("198.51.100.23"); // a proxy that appends: forged entry skipped
    expect(await ipOf(PROXY, `6.6.6.6, ${PROXY}, 198.51.100.23`)).toBe("198.51.100.23"); // even one naming the proxy
    expect(await ipOf(PROXY, "2001:db8::5")).toBe("2001:db8::5");
    expect(await ipOf(`::ffff:${PROXY}`, "198.51.100.24")).toBe("198.51.100.24"); // the proxy on a dual-stack socket
    expect(await ipOf(PROXY)).toBe(PROXY); // no header: the proxy itself (Caddy always sends one)
  });

  it("a client changing X-Forwarded-For on every try is still one address: the 11th wrong login is 429", async () => {
    const email = `forged-${++n}-${Date.now()}@example.com`;
    const statuses: number[] = [];
    for (let i = 0; i < 11; i++) statuses.push(await wrongLogin(email, "203.0.113.70", `198.51.100.${i + 1}`));
    expect(statuses.slice(0, 10)).toEqual(Array(10).fill(401));
    expect(statuses[10]).toBe(429);
    // A fresh forged header, or none, changes nothing: the socket's address is the one counted.
    expect(await wrongLogin(email, "203.0.113.70", "192.0.2.200")).toBe(429);
    expect(await wrongLogin(email, "203.0.113.70")).toBe(429);
    // A different real address is a different count.
    expect(await wrongLogin(email, "203.0.113.71", "198.51.100.1")).toBe(401);
  });

  it("through the proxy, each client is counted at its own address, and a forged leading entry can't borrow another's", async () => {
    const email = `proxied-${++n}-${Date.now()}@example.com`;
    for (let i = 0; i < 10; i++) expect(await wrongLogin(email, PROXY, "198.51.100.40")).toBe(401);
    expect(await wrongLogin(email, PROXY, "198.51.100.40")).toBe(429); // client .40 used its ten
    expect(await wrongLogin(email, PROXY, "198.51.100.41")).toBe(401); // client .41 behind the same proxy is not held up
    // Client .40 sends its own header naming .42; a proxy that appends adds the real .40 after it: still .40, still 429.
    expect(await wrongLogin(email, PROXY, "198.51.100.42, 198.51.100.40")).toBe(429);
    // And the reverse: .41 can't make itself .40 to use up .40's count (it is .41, whose count is barely touched).
    expect(await wrongLogin(email, PROXY, "198.51.100.40, 198.51.100.41")).toBe(401);
  });
});
