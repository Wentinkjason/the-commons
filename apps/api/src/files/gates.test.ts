// What: the gate before the body (UPLOADS-SPEC F1c, files/piece-gate.ts) on a real listening server (127.0.0.1, a port
// the system picks), with raw sockets that send a piece's head and hold its body back: 9 such pieces hold at most 8
// slots (the 9th, its whole body sent, is answered 503 with Retry-After: 1 and the server's buffers grow by no more than
// the 8 held), the 3rd from one person is 429, and a socket closed mid-body frees its slot.
// Why: app.inject can't hold a body back, and "8 pieces in flight" is a promise about memory: it holds only if the gate
// answers before the body is read, and only if a slot comes back when a client vanishes mid-piece.
// How to tell it works: `npm test -w apps/api -- files/gates`. It also settles what the spec left UNVERIFIED: a client
// refused while still sending its body reads the answer (the 503 or 429 with its headers), not a reset.
// What makes it stale: the limits (8 site-wide, 2 a person), HTTP/2, or a proxy in front (the box's Caddy: F1h).
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { connect, type Socket } from "node:net";
import type { AddressInfo } from "node:net";
import { SESSION_COOKIE, FILES_SENTENCES as S, type UploadView } from "@commons/shared";
import { buildApp } from "../app.js";
import type { Db } from "../db/index.js";
import { testDb } from "../testing/db.js";
import { testFiles, type TestFiles } from "../testing/files.js";
import { person, roomWith, type Person } from "../testing/people.js";
import { LoginLimiter } from "../accounts/rate-limit.js";

const PIECE = 512 * 1024;
/** One buffer every write slices (no new allocation per write: the client shares this process with the server). */
const BYTES = Buffer.alloc(PIECE, 3);
const sockets: Socket[] = [];

let db: Db;
let close: () => Promise<void>;
let tf: TestFiles;
let app: ReturnType<typeof buildApp>;
let port = 0;
beforeAll(async () => {
  ({ db, close } = await testDb());
  tf = testFiles();
  app = buildApp({ db, badKeyLimiter: new LoginLimiter(100_000), files: tf.files });
  await app.listen({ port: 0, host: "127.0.0.1" });
  port = (app.server.address() as AddressInfo).port;
}, 60_000);
afterAll(async () => {
  for (const s of sockets) s.destroy();
  await app?.close();
  await tf?.close();
  await close?.();
});

interface Held { socket: Socket; answer: Promise<string> }

/** A raw PUT of one piece: the head, then `send` bytes of a `PIECE`-byte body (the rest held back until `finish`). */
function rawPiece(p: Person, id: string, send: number): Held & { finish: () => void } {
  const socket = connect(port, "127.0.0.1");
  sockets.push(socket);
  let got = "";
  const answer = new Promise<string>((resolve) => {
    socket.on("data", (d) => {
      got += d.toString("latin1");
      if (/\r\n\r\n/.test(got)) {
        const m = /content-length: (\d+)/i.exec(got);
        const body = got.split("\r\n\r\n")[1] ?? "";
        if (!m || body.length >= Number(m[1])) resolve(got);
      }
    });
    socket.on("close", () => resolve(got));
    socket.on("error", () => resolve(got || "RESET"));
  });
  socket.write([
    `PUT /api/v1/uploads/${id}/bytes?offset=0 HTTP/1.1`, "Host: 127.0.0.1", `Cookie: ${SESSION_COOKIE}=${p.sid}`, "X-Commons: 1",
    "Content-Type: application/octet-stream", `Content-Length: ${PIECE}`, "", "",
  ].join("\r\n"));
  if (send > 0) socket.write(BYTES.subarray(0, send));
  return { socket, answer, finish: () => socket.write(BYTES.subarray(send)) };
}

const status = (raw: string) => Number(/^HTTP\/1\.1 (\d{3})/.exec(raw)?.[1] ?? 0);
const header = (raw: string, name: string) => new RegExp(`^${name}: (.*)$`, "im").exec(raw)?.[1]?.trim();
const bodyOf = (raw: string) => JSON.parse(raw.split("\r\n\r\n")[1] || "null");

async function until(what: string, f: () => boolean, ms = 5000) {
  const end = Date.now() + ms;
  while (!f()) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 10));
  }
}

describe("the gate before the body (files/piece-gate.ts) on real sockets", () => {
  it("9 withheld pieces hold at most 8 slots; the 3rd from one person is 429; a socket closed mid-body frees its slot", async () => {
    const rt = app.filesRuntime!;
    const people = await Promise.all([1, 2, 3, 4, 5].map((i) => person(app, `Gate ${i}`)));
    const roomId = await roomWith(people[0], people.slice(1));
    const ups: UploadView[] = [];
    for (const p of people) ups.push((await p.req("POST", `rooms/${roomId}/uploads`, { size: PIECE })).json() as UploadView);
    const before = process.memoryUsage().arrayBuffers;

    // People 1-4 each send two pieces (both at offset 0, so both pass the gate) and hold half of each body back.
    const held: (Held & { finish: () => void })[] = [];
    for (let i = 0; i < 4; i++) for (let k = 0; k < 2; k++) held.push(rawPiece(people[i], ups[i].id, PIECE / 2));
    await until("8 slots taken", () => rt.piecesInFlight.all === 8);
    expect(rt.piecesInFlight.byPerson.size).toBe(4);

    // The 9th, from person 5, its whole body sent: refused before its body is read (the answer, not a reset).
    const ninth = rawPiece(people[4], ups[4].id, PIECE);
    const ninthRaw = await ninth.answer;
    expect(status(ninthRaw)).toBe(503);
    expect(header(ninthRaw, "retry-after")).toBe("1");
    expect(bodyOf(ninthRaw)).toEqual({ error: S.uploadsBusy });
    ninth.socket.destroy();
    // The 3rd from person 1 is the person's 429 (checked before the site's).
    const third = rawPiece(people[0], ups[0].id, PIECE);
    const thirdRaw = await third.answer;
    expect(status(thirdRaw)).toBe(429);
    expect(bodyOf(thirdRaw)).toEqual({ error: "Slow down", retryAfter: 1 });
    third.socket.destroy();
    expect(rt.piecesInFlight.all).toBe(8);
    // Memory: what the server holds is the 8 half-bodies it is reading, not the refused bodies (measured beside them;
    // 2 MiB of slack for socket buffers and the test's own allocations).
    const grown = process.memoryUsage().arrayBuffers - before;
    expect(grown, `array buffers grew by ${grown} bytes`).toBeLessThan(8 * PIECE + 2 * 1024 * 1024);

    // A socket closed mid-body frees its slot, once; then person 5's piece goes through whole.
    held[0].socket.destroy();
    await until("the slot freed", () => rt.piecesInFlight.all === 7);
    expect(rt.piecesInFlight.byPerson.get(`user:${people[0].id}`)).toBe(1);
    const fifth = rawPiece(people[4], ups[4].id, PIECE);
    const fifthRaw = await fifth.answer;
    expect(status(fifthRaw), fifthRaw.slice(0, 200)).toBe(200);
    expect(bodyOf(fifthRaw)).toEqual({ received: PIECE });
    fifth.socket.destroy();
    await until("person 5's slot back", () => rt.piecesInFlight.all === 7);

    // The held ones finish: one per upload advances it, its twin at the same offset is the 409; every slot comes back.
    held[1].finish();
    for (const h of held.slice(2)) h.finish();
    const answers = await Promise.all(held.slice(1).map((h) => h.answer));
    expect(answers.map(status).sort()).toEqual([200, 200, 200, 200, 409, 409, 409]);
    for (const h of held) h.socket.destroy();
    await until("every slot back", () => rt.piecesInFlight.all === 0);
    expect(rt.piecesInFlight.byPerson.size).toBe(0);
  }, 30_000);
});
