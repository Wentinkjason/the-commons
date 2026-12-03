// What: the measurement PHASE3-SPEC D1a left UNVERIFIED and D2 must settle before it ships: two people typing in one doc
// for 60 s over real sockets, against an on-disk PGlite (as the dev server and the live store run), while a third
// client reads GET /api/v1/rooms over HTTP; the rooms read's p95 must stay under 200 ms. It also reports each typed
// change's time to its ack and the two editors' final texts (they must equal the doc's).
// Why: PGlite runs one connection, so every keystroke's write transaction (room lock, rights read, seq UPDATE, the room's
// byte sums, the row) queues with every other request; this is how typing feels to everyone else in the room.
// How to tell it works: `TWO_TYPISTS=1 npm test -w apps/api -- src/docs/two-typists.timing.test.ts` prints the numbers
// and passes when the p95 bound holds (TWO_TYPISTS_SECONDS shortens the run). Skipped in the normal suite (60 s).
// What makes it stale: a change to the write path (docs/store.ts write, docs/service.ts liveWriteHooks, roomDocBytes),
// D3's provider sending at another rate than one change per 80 ms, PostgreSQL in place of PGlite.
import type { AddressInfo } from "node:net";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import WebSocket from "ws";
import * as Y from "yjs";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { SESSION_COOKIE, type Doc } from "@commons/shared";
import { schema, type Db } from "../db/index.js";
import { buildApp } from "../app.js";
import { person, roomWith, type Person } from "../testing/people.js";

const RUN = !!process.env.TWO_TYPISTS;
const SECONDS = Number(process.env.TWO_TYPISTS_SECONDS ?? 60);
/** D3 merges local changes for 80 ms, so one change per 80 ms is the most a typist sends. */
const SEND_EVERY_MS = 80;
const READ_EVERY_MS = 100;
const P95_BOUND_MS = 200;

const pct = (xs: number[], p: number) => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length ? s[Math.min(s.length - 1, Math.ceil((p / 100) * s.length) - 1)] : NaN;
};
const round = (x: number) => Math.round(x * 10) / 10;

describe.skipIf(!RUN)("two typists against an on-disk PGlite (D1a's open measurement)", () => {
  let dir: string;
  let client: PGlite;
  let app: ReturnType<typeof buildApp>;
  let port: number;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), "commons-two-typists-"));
    client = new PGlite(dir);
    const db = drizzle(client, { schema });
    await migrate(db, { migrationsFolder: fileURLToPath(new URL("../../drizzle", import.meta.url)) });
    app = buildApp({ db: db as unknown as Db });
    await app.listen({ port: 0, host: "127.0.0.1" }); // ephemeral port: never a protected one
    port = (app.server.address() as AddressInfo).port;
  }, 120_000);
  afterAll(async () => {
    await app?.close();
    await client?.close();
    rmSync(dir, { recursive: true, force: true });
  });

  async function typist(p: Person, docId: string, letter: string, until: number) {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, { headers: { cookie: `${SESSION_COOKIE}=${p.sid}` } });
    await new Promise((r, j) => { ws.on("open", r); ws.on("error", j); });
    const doc = new Y.Doc();
    const text = doc.getText("content");
    const sentAt = new Map<number, number>();
    const acks: number[] = [];
    const rejected: string[] = [];
    let epoch = 0;
    let sent = 0;
    let opened: () => void = () => undefined;
    const ready = new Promise<void>((r) => { opened = r; });
    ws.on("message", (raw) => {
      const m = JSON.parse(raw.toString());
      if (m.docId !== docId) return;
      if (m.op === "doc.state") {
        epoch = m.epoch;
        if (m.update) Y.applyUpdate(doc, Buffer.from(m.update, "base64"), "remote");
        opened();
      } else if (m.op === "doc.update" && m.update) {
        Y.applyUpdate(doc, Buffer.from(m.update, "base64"), "remote");
      } else if (m.op === "doc.ack") {
        const first = [...sentAt.keys()][0];
        acks.push(performance.now() - sentAt.get(first)!);
        sentAt.delete(first);
      } else if (m.op === "doc.rejected") {
        rejected.push(`${m.reason}: ${m.error}`);
      }
    });
    ws.send(JSON.stringify({ op: "doc.open", docId }));
    await ready;
    while (Date.now() < until) {
      const parts: Uint8Array[] = [];
      const on = (u: Uint8Array, origin: unknown) => { if (origin !== "remote") parts.push(u); };
      doc.on("update", on);
      // A word now and then, a line break now and then, mostly at the end, sometimes in the middle.
      const at = sent % 7 === 0 ? Math.floor(text.length / 2) : text.length;
      text.insert(at, sent % 40 === 39 ? "\n" : `${letter}${sent % 10}`);
      doc.off("update", on);
      sentAt.set(sent++, performance.now());
      ws.send(JSON.stringify({ op: "doc.update", docId, epoch, update: Buffer.from(Y.mergeUpdates(parts)).toString("base64") }));
      await new Promise((r) => setTimeout(r, SEND_EVERY_MS));
    }
    await new Promise((r) => setTimeout(r, 1500)); // the last acks and the other side's last changes
    ws.close();
    return { sent, acks, rejected, text: text.toString() };
  }

  async function reader(p: Person, until: number) {
    const times: number[] = [];
    let failed = 0;
    while (Date.now() < until) {
      const t0 = performance.now();
      const res = await fetch(`http://127.0.0.1:${port}/api/v1/rooms`, { headers: { cookie: `${SESSION_COOKIE}=${p.sid}` } });
      await res.arrayBuffer();
      times.push(performance.now() - t0);
      if (res.status !== 200) failed++;
      await new Promise((r) => setTimeout(r, READ_EVERY_MS));
    }
    return { times, failed };
  }

  it(`two typists for ${SECONDS} s: GET /rooms p95 under ${P95_BOUND_MS} ms`, async () => {
    const a = await person(app, "Typist A");
    const b = await person(app, "Typist B");
    const roomId = await roomWith(a, [b], "two typists");
    const made = await a.req("POST", `rooms/${roomId}/docs`, { kind: "markdown", title: "typed together", text: "" });
    const doc = made.json() as Doc;
    // A baseline: the rooms read alone for 5 s before the typing starts.
    const quiet = await reader(a, Date.now() + 5000);
    const until = Date.now() + SECONDS * 1000;
    const [ta, tb, busy] = await Promise.all([typist(a, doc.id, "a", until), typist(b, doc.id, "b", until), reader(a, until)]);
    const final = (await a.req("GET", `docs/${doc.id}`)).json() as Doc;
    const ackAll = [...ta.acks, ...tb.acks];
    const numbers = {
      seconds: SECONDS,
      changesSent: ta.sent + tb.sent,
      changesAcked: ackAll.length,
      rejected: [...ta.rejected, ...tb.rejected],
      finalVersion: final.version,
      finalLength: final.text.length,
      ackMs: { p50: round(pct(ackAll, 50)), p95: round(pct(ackAll, 95)), p99: round(pct(ackAll, 99)), max: round(Math.max(...ackAll)) },
      roomsQuietMs: { n: quiet.times.length, p50: round(pct(quiet.times, 50)), p95: round(pct(quiet.times, 95)), max: round(Math.max(...quiet.times)) },
      roomsWhileTypingMs: {
        n: busy.times.length, p50: round(pct(busy.times, 50)), p95: round(pct(busy.times, 95)), p99: round(pct(busy.times, 99)), max: round(Math.max(...busy.times)),
        failed: busy.failed,
      },
    };
    console.log(`TWO TYPISTS ${JSON.stringify(numbers)}`);
    expect(numbers.rejected).toEqual([]);
    expect(ta.text).toBe(final.text);
    expect(tb.text).toBe(final.text);
    expect(busy.failed).toBe(0);
    expect(numbers.roomsWhileTypingMs.p95).toBeLessThan(P95_BOUND_MS);
  }, (SECONDS + 60) * 1000);
});
