#!/usr/bin/env node
// files-upload.mjs: add one picture to a room through the API's own upload protocol, as a signed-in person, and post it
// in a message. For the files gate (UPLOADS-SPEC F1h, docs/FILES-GATE.md steps 1, 3, 4 and 5) on the box, where the web
// does not offer pictures yet (apps/web/src/api/client.ts HTTP_FILES_READY), and for anyone checking the API by hand.
//   COMMONS_SESSION=<the commons_session cookie's value> node tools/files-upload.mjs --base https://<domain> \
//     --room <room id> --file picture.jpg [--thumb small.jpg] [--message "words"] [--no-message]
// Prints one JSON line: {"fileId", "messageId", "content", "thumb"} (the last two are the picture's addresses).
// WHY: the gate needs real pictures on the real box before anyone's phone is in it; the protocol (start, 512 KiB
//   pieces at their offsets, complete, attach) is too fiddly for curl by hand.
// The session value comes only from COMMONS_SESSION (never an argument, so never in `ps` or shell history when set
//   with `read -s`); it is never printed. Files must be on (FILES_ENABLED=1), else every route answers 404 Not found.
// WORKS WHEN: apps/api/src/files/upload-tool.test.ts runs it against the real API on a free port: it prints the ids and
//   the content address answers 200 with an image type. STALE WHEN: the upload routes or their piece size change
//   (UPLOADS-SPEC F1c), or a message's `attachments` changes shape (F1d).
import { readFileSync } from "node:fs";

const args = process.argv.slice(2);
const opt = (name) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
const base = opt("--base")?.replace(/\/+$/, "");
const room = opt("--room");
const file = opt("--file");
const thumb = opt("--thumb");
const text = opt("--message") ?? "";
const post = !args.includes("--no-message");
const sid = process.env.COMMONS_SESSION?.trim();
const die = (why) => {
  console.error(`files-upload: ${why}`);
  process.exit(1);
};
if (!base || !room || !file) die("usage: COMMONS_SESSION=... node tools/files-upload.mjs --base https://<domain> --room <id> --file <picture> [--thumb <small picture>] [--message <words>] [--no-message]");
if (!sid) die("set COMMONS_SESSION to your commons_session cookie's value (read -r -s COMMONS_SESSION; export COMMONS_SESSION)");
// Review B-02 (2026-12-06): the session cookie goes over plain http:// only to this machine, and never follows a redirect.
{
  let u;
  try { u = new URL(base); } catch { die(`--base isn't a URL: use https://<domain>`); }
  const host = u.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  const loopback = host === "localhost" || host === "::1" || /^127\./.test(host);
  if (!(u.protocol === "https:" || (u.protocol === "http:" && loopback))) die(`use https:// for ${host || base} (over http:// the session would travel in the clear; http:// is for this machine only)`);
}

const PIECE = 512 * 1024;
const headers = { cookie: `commons_session=${sid}`, "x-commons": "1" };
async function call(method, path, { json, bytes } = {}) {
  const res = await fetch(`${base}/api/v1${path}`, {
    method,
    redirect: "error",
    headers: { ...headers, ...(json ? { "content-type": "application/json" } : {}), ...(bytes ? { "content-type": "application/octet-stream" } : {}) },
    body: json ? JSON.stringify(json) : bytes,
  });
  const body = res.status === 204 ? null : await res.json().catch(() => null);
  if (!res.ok) die(`${method} ${path}: ${res.status} ${body?.error ?? ""}`);
  return body;
}

const data = readFileSync(file);
const started = await call("POST", `/rooms/${encodeURIComponent(room)}/uploads`, { json: { size: data.length } });
const id = encodeURIComponent(started.id); // one path segment, whatever the answer says (review B-02)
for (let off = 0; off < data.length; off += PIECE) {
  await call("PUT", `/uploads/${id}/bytes?offset=${off}`, { bytes: data.subarray(off, off + PIECE) });
}
if (thumb) await call("PUT", `/uploads/${id}/thumb`, { bytes: readFileSync(thumb) });
await call("POST", `/uploads/${id}/complete`, { json: {} });
let messageId = null;
if (post) messageId = (await call("POST", `/rooms/${encodeURIComponent(room)}/messages`, { json: { body: text, attachments: [id] } })).id;
console.log(JSON.stringify({ fileId: id, messageId, content: `${base}/api/v1/files/${id}/content`, thumb: thumb ? `${base}/api/v1/files/${id}/thumb` : null }));
