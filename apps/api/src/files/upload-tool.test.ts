// What: tools/files-upload.mjs (the files gate's picture adder, UPLOADS-SPEC F1h) run as a child process against the
// real API on a free port: it starts, sends the pieces, the thumbnail, completes and posts the message; the printed
// ids are real (the content address answers 200 with the picture's type, the message carries the file); without a
// session it stops before sending anything; it never prints the session.
// Why: the gate's steps 1, 3, 4 and 5 rely on it on the box; it must work before it meets the box.
// How to tell it works: `npx vitest run src/files/upload-tool.test.ts` in apps/api.
// What makes it stale: the tool's output line, the upload protocol (F1c), a message's attachments (F1d).
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { spawn } from "node:child_process";
import type { AddressInfo } from "node:net";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { SESSION_COOKIE } from "@commons/shared";
import { buildApp } from "../app.js";
import { testDb } from "../testing/db.js";
import { testFiles, type TestFiles } from "../testing/files.js";
import { person, roomWith, type Person } from "../testing/people.js";
import { LoginLimiter } from "../accounts/rate-limit.js";

vi.setConfig({ testTimeout: 30_000 });
const here = dirname(fileURLToPath(import.meta.url));
const TOOL = join(here, "..", "..", "..", "..", "tools", "files-upload.mjs");
const PNG = join(here, "fixtures", "chrome-canvas.png");
const THUMB = join(here, "fixtures", "chrome-canvas.jpg");

let tf: TestFiles;
let closeDb: () => Promise<void>;
let app: ReturnType<typeof buildApp>;
let base: string;
let p: Person;
let roomId: string;

beforeAll(async () => {
  const t = await testDb();
  closeDb = t.close;
  tf = testFiles();
  app = buildApp({ db: t.db, badKeyLimiter: new LoginLimiter(100_000), files: tf.files });
  await app.listen({ port: 0, host: "127.0.0.1" }); // ephemeral: never a protected port
  base = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;
  p = await person(app);
  roomId = await roomWith(p);
}, 60_000);
afterAll(async () => {
  await app?.close();
  await tf?.close();
  await closeDb?.();
});

// Async: the API answering the tool lives in this process.
function tool(args: string[], session: string | undefined) {
  return new Promise<{ code: number | null; out: string; err: string }>((resolve) => {
    const env = { ...process.env };
    delete env.COMMONS_SESSION;
    if (session !== undefined) env.COMMONS_SESSION = session;
    const child = spawn(process.execPath, [TOOL, ...args], { env });
    let out = "";
    let err = "";
    child.stdout.on("data", (c: Buffer) => { out += c.toString(); });
    child.stderr.on("data", (c: Buffer) => { err += c.toString(); });
    child.on("close", (code) => resolve({ code, out, err }));
  });
}

describe("tools/files-upload.mjs", () => {
  it("adds a picture with its thumbnail and posts it in a message", async () => {
    const r = await tool(["--base", base, "--room", roomId, "--file", PNG, "--thumb", THUMB, "--message", "gate step 3"], p.sid);
    expect(r.code, r.err).toBe(0);
    expect(r.out + r.err).not.toContain(p.sid);
    const got = JSON.parse(r.out.trim()) as { fileId: string; messageId: string; content: string; thumb: string };
    expect(got.content).toBe(`${base}/api/v1/files/${got.fileId}/content`);
    const content = await app.inject({ method: "GET", url: `/api/v1/files/${got.fileId}/content`, cookies: { [SESSION_COOKIE]: p.sid } });
    expect(content.statusCode).toBe(200);
    expect(content.headers["content-type"]).toBe("image/png");
    const thumb = await app.inject({ method: "GET", url: `/api/v1/files/${got.fileId}/thumb`, cookies: { [SESSION_COOKIE]: p.sid } });
    expect(thumb.statusCode).toBe(200);
    const page = await p.req("GET", `rooms/${roomId}/messages`);
    const msg = (page.json().messages as { id: string; body: string; attachments?: { id: string }[] }[]).find((m) => m.id === got.messageId);
    expect(msg?.body).toBe("gate step 3");
    expect(msg?.attachments?.map((a) => a.id)).toEqual([got.fileId]);
  });

  it("--no-message leaves the picture unattached (its uploader still sees it)", async () => {
    const r = await tool(["--base", base, "--room", roomId, "--file", PNG, "--no-message"], p.sid);
    expect(r.code, r.err).toBe(0);
    const got = JSON.parse(r.out.trim()) as { fileId: string; messageId: null; thumb: null };
    expect(got.messageId).toBeNull();
    expect(got.thumb).toBeNull();
    const view = await app.inject({ method: "GET", url: `/api/v1/files/${got.fileId}`, cookies: { [SESSION_COOKIE]: p.sid } });
    expect(view.json().pending).toBe(true);
  });

  it("without COMMONS_SESSION it stops before sending anything", async () => {
    const r = await tool(["--base", base, "--room", roomId, "--file", PNG], undefined);
    expect(r.code).toBe(1);
    expect(r.err).toContain("set COMMONS_SESSION");
    expect(r.out).toBe("");
  });

  it("review B-02: the session goes over http:// only to this machine; anywhere else needs https://, before anything is sent", async () => {
    for (const b of ["http://commons.example.com", "http://10.0.0.5:3000", "ftp://127.0.0.1"]) {
      const r = await tool(["--base", b, "--room", roomId, "--file", PNG], p.sid);
      expect(r.code, b).toBe(1);
      expect(r.err, b).toContain("use https://");
      expect(r.out).toBe("");
    }
  });

  it("a refusal says the API's words and exits 1", async () => {
    const r = await tool(["--base", base, "--room", "00000000-0000-0000-0000-000000000000", "--file", PNG], p.sid);
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/POST \/rooms\/0{8}-0{4}-0{4}-0{4}-0{12}\/uploads: 404 Room not found/);
    expect(r.err).not.toContain(p.sid);
  });
});
