// What: a test-only API server for the browser check apps/web/e2e/webhook.mjs (K3, 2026-12-05): the real app (buildApp,
// the same as dev-server.ts) on an in-memory PGlite with webhooks ON under a throwaway sealing key, whose sender can reach
// ONLY the stub receiver of testing/hooks.ts. Its fake resolver answers hooks.test, api.anthropic.com and example.com
// with a public address that the stub's dialer maps to the stub on loopback (real TLS, test-only CAs, the real host names
// by SNI); every other name doesn't resolve. So a Claude routine's fire goes to the stub, never to the real
// api.anthropic.com, and nothing the check does leaves this machine.
// A second loopback listener (the control port, ephemeral) lets the check steer the stub and read what it got:
//   POST /answer {key, answer}: queue an answer for a routine's path (its fire URL's path) or an agent id (a signed
//     notice names its agent): {status, headers?, body?}, "cut" (the connection dies once the request arrived: a
//     routine's `uncertain`) or "hang".
//   GET /received: every request the stub received (method, url, headers, body), for the check's own assertions.
// It prints one line, `STUB-SERVER {"api":<port>,"control":<port>}`, once both listen.
// Why: K3's done-means ("against the real API, with a stub receiver; NEVER the real api.anthropic.com: the API's test
// hooks have a stub for it"). dev-server.ts can't take the stub (its sender dials the real network), and these test seams
// are never in the production build (src/testing is outside tsc's build and outside every source scan).
// Run: node --import tsx src/testing/webhook-stub-server.ts with PORT set (from apps/api). Logs at debug, so the check can
// search every line the server wrote for a token or a header value.
// What makes it stale: testing/hooks.ts's StubReceiver, fakeResolver or stubDial changing shape, or buildApp's webhooks
// options.
import http from "node:http";
import type { AddressInfo } from "node:net";
import { randomBytes } from "node:crypto";
import { buildApp } from "../app.js";
import { testDb } from "./db.js";
import { fakeResolver, HOOKS_CA, HOOKS_HOST, PUBLIC_IP, ROUTINE_CA, ROUTINE_HOST, StubReceiver, stubDial, type Answer } from "./hooks.js";

/** Ports other things on the owner's machines own: never bind one (the check's freePort avoids them too). */
const PROTECTED = new Set([3000, 3111, 5180, 5181, 5182, 8080, 8788, 8790, 8792, 8796, 8799, 8810, 8820, 8831]);

const port = Number(process.env.PORT);
if (!Number.isInteger(port) || port <= 0 || PROTECTED.has(port)) {
  console.error("webhook-stub-server: set PORT to a free port that isn't a protected one");
  process.exit(1);
}

const { db, close: closeDb } = await testDb();
const stub = await new StubReceiver().start();
const resolve = fakeResolver({ [HOOKS_HOST]: [PUBLIC_IP], [ROUTINE_HOST]: [PUBLIC_IP], "example.com": [PUBLIC_IP] });
const app = buildApp({
  db,
  logger: { level: "debug" },
  webhooks: { sealKey: randomBytes(32), resolve, dial: stubDial(stub), ca: [HOOKS_CA, ROUTINE_CA] },
});
await app.listen({ port, host: "127.0.0.1" });

const readBody = (req: http.IncomingMessage): Promise<string> => new Promise((ok, fail) => {
  const parts: Buffer[] = [];
  req.on("data", (c: Buffer) => parts.push(c));
  req.on("end", () => ok(Buffer.concat(parts).toString("utf8")));
  req.on("error", fail);
});

const control = http.createServer((req, res) => {
  void (async () => {
    const send = (status: number, body: unknown) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(body));
    };
    try {
      if (req.method === "POST" && req.url === "/answer") {
        const { key, answer } = JSON.parse(await readBody(req)) as { key: string; answer: Answer };
        if (typeof key !== "string" || !key) return send(400, { error: "key" });
        stub.answerFor(key, answer);
        return send(200, { ok: true });
      }
      if (req.method === "GET" && req.url === "/received") {
        return send(200, stub.received.map((r) => ({ method: r.method, url: r.url, headers: r.headers, body: r.body })));
      }
      return send(404, { error: "not found" });
    } catch (err) {
      return send(500, { error: (err as Error).message });
    }
  })();
});
await new Promise<void>((ok) => control.listen(0, "127.0.0.1", ok));
const controlPort = (control.address() as AddressInfo).port;
if (PROTECTED.has(controlPort)) {
  console.error("webhook-stub-server: the control port landed on a protected one; run again");
  process.exit(1);
}
console.log(`STUB-SERVER ${JSON.stringify({ api: port, control: controlPort })}`);

let closing = false;
const shutdown = async () => {
  if (closing) return;
  closing = true;
  control.close();
  await app.close().catch(() => undefined);
  await stub.close().catch(() => undefined);
  await closeDb().catch(() => undefined);
  process.exit(0);
};
process.on("SIGINT", () => void shutdown());
process.on("SIGTERM", () => void shutdown());
