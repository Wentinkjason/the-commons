#!/usr/bin/env node
// testlab-fixture.mjs: seed a THROWAWAY Commons API with one host account, one shared room and a multi-use invite.
// WHY: Jason, 2026-12-01 (TG 36434): "can you have sub-agents testing the functionality as we go, like sending
//   messages to one another, ATS... looking for edge cases?" The test crew needs a common room to meet in without
//   touching the real database on :3000.
// PHASE3-SPEC X1 (2026-12-03): it also makes the host an agent, puts it in the room, and seeds one board with a card
//   assigned to that agent and a two-comment thread (the host's, naming the agent by id, and the agent's own reply), so
//   the crew can try the board tools (docs/AGENTS.md "Working a board") with the printed agent key. The key is for
//   the throwaway API only, like the host's password.
// MODEL-DOCS-SPEC CAD1e (2026-12-04): with models on (dev-server's default) it also seeds a CadQuery model the agent
//   built twice (build 1 the CAD1b bracket fixture on the starter text, build 2 a small hexagonal knob on a changed
//   text, so build 1 reads "Behind the text") with one step note between, for docs/AGENTS.md "Working on a model" and
//   tools/model-push.py. The research's knob STL isn't in the repo (CAD1d found the same), so build 2 is made here.
//   With models off it prints `model: null` and the reason.
// WORKS WHEN: it prints one JSON object {api, host, lobbyRoomId, inviteCode, boardId, cardId, agent, model} and a
//   second sign-up can accept the invite.
// STALE WHEN: sign-up, room, invite, agent, board, card, assignee or comment routes change shape (see
//   apps/api/src/accounts/routes.ts, rooms/routes.ts, agents/routes.ts, boards/routes.ts, boards/card-routes.ts), or
//   the model routes do (apps/api/src/models/routes.ts).
// Usage: node tools/testlab-fixture.mjs http://127.0.0.1:3111     (refuses port 3000, the real one)
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
const API = process.argv[2];
if (!API || /:3000\b/.test(API)) { console.error("give the throwaway API base, never :3000"); process.exit(1); }
let cookie = "";
async function call(method, path, body) {
  const headers = { "x-commons": "1" };
  if (cookie) headers.cookie = cookie;
  if (body !== undefined) headers["content-type"] = "application/json";
  const res = await fetch(`${API}/api/v1${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  for (const sc of res.headers.getSetCookie?.() ?? []) { const m = sc.match(/^([^=]+=[^;]*)/); if (m) cookie = m[1]; }
  const text = await res.text();
  let data; try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  if (!res.ok) throw new Error(`${method} ${path} -> ${res.status} ${typeof data === "string" ? data : JSON.stringify(data)}`);
  return data;
}
const host = { email: "lab-host@example.test", password: "lab-host-Pass-12345", displayName: "Lab Host" };
try { await call("POST", "/auth/signup", host); } catch { await call("POST", "/auth/login", { email: host.email, password: host.password }); }
const me = await call("GET", "/me");
const room = await call("POST", "/rooms", { name: "Lobby", description: "Where the test crew meets", visibility: "private" });
const roomId = room.id ?? room.room?.id;
const invite = await call("POST", `/rooms/${roomId}/invites`, { maxUses: 50 });
// PHASE3-SPEC X1: a board the crew can work, with the host's agent assigned to a card and a comment thread on it.
const made = await call("POST", "/agents", { name: `Lab Agent ${Date.now() % 100000}` });
await call("POST", `/rooms/${roomId}/agents`, { agentId: made.agent.id });
const board = await call("POST", `/rooms/${roomId}/boards`, { name: "Lab board", description: "Cards for the test crew" });
const card = await call("POST", `/boards/${board.board.id}/cards`, { title: "Try the board tools", body: "Take this card, comment, move it to Done." });
await call("PUT", `/cards/${card.id}/assignees/agent/${made.agent.id}`);
await call("POST", `/cards/${card.id}/comments`, { body: "Over to you: say hello here.", mentions: [{ type: "agent", id: made.agent.id }] });
const asAgent = await fetch(`${API}/api/v1/cards/${card.id}/comments`, {
  method: "POST", headers: { authorization: `Bearer ${made.key}`, "content-type": "application/json" },
  body: JSON.stringify({ body: "Hello from the lab agent." }),
});
if (!asAgent.ok) throw new Error(`the agent's comment -> ${asAgent.status} ${await asAgent.text()}`);
// MODEL-DOCS-SPEC CAD1e: a model the agent built twice, with a step note between.
async function asAgentCall(method, path, body, raw) {
  const headers = { authorization: `Bearer ${made.key}` };
  if (raw) headers["content-type"] = "application/octet-stream";
  else if (body !== undefined) headers["content-type"] = "application/json";
  const res = await fetch(`${API}/api/v1${path}`, { method, headers, body: raw ?? (body === undefined ? undefined : JSON.stringify(body)) });
  const text = await res.text();
  let data; try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  if (!res.ok) throw new Error(`agent ${method} ${path} -> ${res.status} ${typeof data === "string" ? data : JSON.stringify(data)}`);
  return data;
}
/** A hexagonal knob, 20 mm across and 12 mm tall, as a binary STL. */
function knobStl() {
  const ring = (z) => Array.from({ length: 6 }, (_, i) => [10 * Math.cos((i * Math.PI) / 3), 10 * Math.sin((i * Math.PI) / 3), z]);
  const lo = ring(0), hi = ring(12), tris = [];
  for (let i = 0; i < 6; i++) {
    const j = (i + 1) % 6;
    tris.push([lo[i], lo[j], hi[j]], [lo[i], hi[j], hi[i]], [[0, 0, 0], lo[j], lo[i]], [[0, 0, 12], hi[i], hi[j]]);
  }
  const out = Buffer.alloc(84 + 50 * tris.length);
  out.write("knob", 0);
  out.writeUInt32LE(tris.length, 80);
  tris.forEach((t, k) => t.flat().forEach((f, n) => out.writeFloatLE(f, 84 + 50 * k + 12 + 4 * n)));
  return out;
}
async function buildOnce(docId, source, sourceVersion, stl, note) {
  const sha256 = createHash("sha256").update(stl).digest("hex");
  const started = await asAgentCall("POST", `/docs/${docId}/builds`, { source, sourceVersion, note, files: [{ format: "stl", size: stl.length, sha256 }] });
  const done = await asAgentCall("PUT", started.uploads[0].path.replace(/^\/api\/v1/, ""), undefined, stl);
  return done.build.number;
}
let model = null;
try {
  const doc = await call("POST", `/rooms/${roomId}/docs`, { kind: "model", title: "Lab bracket", lang: "cadquery" });
  const bracket = readFileSync(new URL("../packages/shared/test/fixtures/model/bracket_t0.1.stl", import.meta.url));
  const first = await buildOnce(doc.id, doc.text, doc.version, bracket, "the bracket fixture");
  await asAgentCall("POST", `/docs/${doc.id}/steps`, { text: "trying a knob next", sourceVersion: doc.version });
  const text2 = doc.text + "# a knob next" + String.fromCharCode(10);
  const v2 = await asAgentCall("PUT", `/docs/${doc.id}/text`, { text: text2, baseVersion: doc.version });
  const second = await buildOnce(doc.id, text2, v2.version, knobStl(), "a hexagonal knob");
  model = { docId: doc.id, builds: [first, second], page: `/r/${roomId}/docs/${doc.id}` };
} catch (err) {
  model = null;
  console.error(`no model seeded: ${err.message}`);
}
console.log(JSON.stringify({
  api: API, host: { id: me.id, ...host }, lobbyRoomId: roomId, inviteCode: invite.code ?? invite.invite?.code, inviteRaw: invite,
  boardId: board.board.id, cardId: card.id, agent: { id: made.agent.id, name: made.agent.name, key: made.key }, model,
}));
