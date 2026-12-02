// What: the review of test crew run 2's repairs, HTTP edge side, on real sockets (port 0) and inject: a refused
// websocket upgrade answered before the websocket plugin's hook closes its socket (finding 3), an Upgrade to h2c is
// told the upgrade isn't supported rather than 404 (finding 8), an empty body of any media type is no body (finding 10),
// and an unknown Expect header gets a { error } body (finding 11).
// Why: a Host-less or badly encoded upgrade left one server socket open for good per request (and app.close() hung);
// "Not found" on a route that exists misled an h2c client; `curl -X POST -d ''` couldn't sign out (415); Node wrote
// 417 with an empty body.
// How to tell it works: every test passes (in-memory PGlite, ephemeral ports of 127.0.0.1 only) and each failed on the
// code before the review repair. Stale when: @fastify/websocket closes refused upgrades itself whatever answers them,
// Node changes how 'upgrade' / 'checkExpectation' hand off a request, or a route takes a non-JSON body.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import net from "node:net";
import { SESSION_COOKIE } from "@commons/shared";
import { buildApp, UPGRADE_UNSUPPORTED } from "../app.js";
import type { Db } from "../db/index.js";
import { testDb } from "../testing/db.js";
import { person, roomWith } from "../testing/people.js";
import { EXPECT_REFUSED, UNSUPPORTED_MEDIA } from "./edge.js";

let db: Db;
let close: () => Promise<void>;
let app: ReturnType<typeof buildApp>;
beforeAll(async () => {
  ({ db, close } = await testDb());
  app = buildApp({ db });
  await app.ready();
}, 60_000);
afterAll(async () => {
  await app?.close();
  await close?.();
});

const H = { "x-commons": "1" };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Write `head`, read until the first answer is complete (or 3 s), then hang up from our side. */
function exchange(port: number, head: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const s = net.connect(port, "127.0.0.1", () => s.write(head));
    let got = "";
    const done = () => { s.destroy(); resolve(got); };
    s.on("data", (d) => {
      got += d.toString("utf8");
      const end = got.lastIndexOf("\r\n\r\n"); // the last head: a 100 Continue comes before the answer
      const len = /content-length: (\d+)/i.exec(got);
      if (end >= 0 && len && Buffer.byteLength(got.slice(end + 4)) >= Number(len[1])) done();
    });
    s.on("close", () => resolve(got));
    s.on("error", reject);
    setTimeout(done, 3000);
  });
}

const bodyOf = (text: string) => JSON.parse(text.slice(text.indexOf("\r\n\r\n") + 4));
const connections = (server: net.Server) => new Promise<number>((r, j) => server.getConnections((e, n) => (e ? j(e) : r(n))));

describe("finding 3: an upgrade refused before the websocket plugin's hook doesn't leave its socket open", () => {
  it("Host-less and badly encoded upgrades: answered { error }, Connection: close, no server socket left, close() returns", async () => {
    const live = buildApp({ db });
    let closed = false;
    try {
      await live.listen({ port: 0, host: "127.0.0.1" });
      const port = (live.server.address() as net.AddressInfo).port;
      const upgrade = "Upgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n";
      const heads = [
        `GET /ws HTTP/1.1\r\n${upgrade}\r\n`, // no Host
        `GET /api/v1/rooms/%zz HTTP/1.1\r\nHost: x\r\n${upgrade}\r\n`, // can't be percent-decoded: frameworkErrors
      ];
      for (const head of heads) {
        for (let i = 0; i < 5; i++) {
          const text = await exchange(port, head);
          expect(text, head).toMatch(/^HTTP\/1\.1 400 /);
          expect(text.toLowerCase()).toMatch(/\r\nconnection: close\r\n/);
          expect(Object.keys(bodyOf(text))).toEqual(["error"]);
        }
      }
      let open = -1;
      for (let i = 0; i < 20 && open !== 0; i++) { await sleep(100); open = await connections(live.server); }
      expect(open).toBe(0);
      await Promise.race([live.close().then(() => { closed = true; }), sleep(5000)]);
      expect(closed).toBe(true);
    } finally {
      if (!closed) live.server.closeAllConnections();
      if (!closed) await live.close();
    }
  });
});

describe("finding 8: an Upgrade that isn't a websocket is told so, not 404", () => {
  it("h2c on an existing route: 400 with the reason; a websocket upgrade off /ws stays 404", async () => {
    const live = buildApp({ db });
    try {
      await live.listen({ port: 0, host: "127.0.0.1" });
      const port = (live.server.address() as net.AddressInfo).port;
      const h2c = await exchange(port, "GET /api/v1/health HTTP/1.1\r\nHost: x\r\nConnection: Upgrade, HTTP2-Settings\r\nUpgrade: h2c\r\nHTTP2-Settings: AAMAAABkAARAAAAAAAIAAAAA\r\n\r\n");
      expect(h2c).toMatch(/^HTTP\/1\.1 400 /);
      expect(bodyOf(h2c)).toEqual({ error: UPGRADE_UNSUPPORTED });
      const ws = await exchange(port, "GET /api/v1/health HTTP/1.1\r\nHost: x\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\r\n");
      expect(ws).toMatch(/^HTTP\/1\.1 404 /);
      expect(bodyOf(ws)).toEqual({ error: "Not found" });
    } finally {
      await live.close();
    }
  });
});

describe("finding 10: an empty body is no body, whatever its content type", () => {
  it("curl -X POST -d '' signs out; an empty body under other types and a non-UTF-8 charset works; a real non-JSON body is 415", async () => {
    const a = await person(app);
    const roomId = await roomWith(a);
    const cookies = { [SESSION_COOKIE]: a.sid };
    const empty = (method: "POST" | "PUT" | "DELETE", url: string, type: string) =>
      app.inject({ method, url, cookies, headers: { ...H, "content-type": type, "content-length": "0" }, payload: "" });
    const m = (await a.req("POST", `rooms/${roomId}/messages`, { body: "hi" })).json() as { id: string };
    expect((await empty("PUT", `/api/v1/messages/${m.id}/reactions/%F0%9F%91%8D`, "application/octet-stream")).statusCode).toBe(200);
    expect((await empty("PUT", `/api/v1/messages/${m.id}/reactions/%E2%9C%85`, "multipart/form-data; boundary=x")).statusCode).toBe(200);
    expect((await empty("PUT", `/api/v1/messages/${m.id}/reactions/%F0%9F%8E%89`, "application/json; charset=iso-8859-1")).statusCode).toBe(200);
    const wrong = await app.inject({
      method: "POST", url: `/api/v1/rooms/${roomId}/messages`, cookies, headers: { ...H, "content-type": "application/x-www-form-urlencoded" }, payload: "body=hi",
    });
    expect(wrong.statusCode).toBe(415);
    expect(wrong.json()).toEqual({ error: UNSUPPORTED_MEDIA });
    const out = await empty("POST", "/api/v1/auth/logout", "application/x-www-form-urlencoded");
    expect(out.statusCode, out.body).toBeLessThan(300);
    expect((await a.req("GET", "me")).statusCode).toBe(401);
  });
});

describe("finding 11: an unknown Expect header gets a { error } body", () => {
  it("417 with { error }; Expect: 100-continue still works", async () => {
    const live = buildApp({ db });
    try {
      await live.listen({ port: 0, host: "127.0.0.1" });
      const port = (live.server.address() as net.AddressInfo).port;
      const text = await exchange(port, "GET /api/v1/health HTTP/1.1\r\nHost: x\r\nExpect: foo\r\n\r\n");
      expect(text).toMatch(/^HTTP\/1\.1 417 /);
      expect(text.toLowerCase()).toMatch(/\r\ncontent-type: application\/json/);
      expect(bodyOf(text)).toEqual({ error: EXPECT_REFUSED });
      const ok = await exchange(port, "GET /api/v1/health HTTP/1.1\r\nHost: x\r\nExpect: 100-continue\r\n\r\n");
      expect(ok).toMatch(/200 OK/);
    } finally {
      await live.close();
    }
  });
});
