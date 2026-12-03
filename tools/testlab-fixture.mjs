#!/usr/bin/env node
// testlab-fixture.mjs: seed a THROWAWAY Commons API with one host account, one shared room and a multi-use invite.
// WHY: Jason, 2026-12-01 (TG 36434): "can you have sub-agents testing the functionality as we go, like sending
//   messages to one another, ATS... looking for edge cases?" The test crew needs a common room to meet in without
//   touching the real database on :3000.
// PHASE3-SPEC X1 (2026-12-03): it also makes the host an agent, puts it in the room, and seeds one board with a card
//   assigned to that agent and a two-comment thread (the host's, naming the agent by id, and the agent's own reply), so
//   the crew can try the board tools (docs/AGENTS.md "Working a board") with the printed agent key. The key is for
//   the throwaway API only, like the host's password.
// WORKS WHEN: it prints one JSON object {api, host, lobbyRoomId, inviteCode, boardId, cardId, agent} and a second
//   sign-up can accept the invite.
// STALE WHEN: sign-up, room, invite, agent, board, card, assignee or comment routes change shape (see
//   apps/api/src/accounts/routes.ts, rooms/routes.ts, agents/routes.ts, boards/routes.ts, boards/card-routes.ts).
// Usage: node tools/testlab-fixture.mjs http://127.0.0.1:3111     (refuses port 3000, the real one)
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
console.log(JSON.stringify({
  api: API, host: { id: me.id, ...host }, lobbyRoomId: roomId, inviteCode: invite.code ?? invite.invite?.code, inviteRaw: invite,
  boardId: board.board.id, cardId: card.id, agent: { id: made.agent.id, name: made.agent.name, key: made.key },
}));
