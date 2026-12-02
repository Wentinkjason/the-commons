#!/usr/bin/env node
// testlab-fixture.mjs: seed a THROWAWAY Commons API with one host account, one shared room and a multi-use invite.
// WHY: Jason, 2026-12-01 (TG 36434): "can you have sub-agents testing the functionality as we go, like sending
//   messages to one another, ATS... looking for edge cases?" The test crew needs a common room to meet in without
//   touching the real database on :3000.
// WORKS WHEN: it prints one JSON object {api, host, lobbyRoomId, inviteCode} and a second sign-up can accept the invite.
// STALE WHEN: sign-up, room or invite routes change shape (see apps/api/src/accounts/routes.ts, rooms/routes.ts).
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
const invite = await call("POST", `/rooms/${room.id ?? room.room?.id}/invites`, { maxUses: 50 });
console.log(JSON.stringify({ api: API, host: { id: me.id, ...host }, lobbyRoomId: room.id ?? room.room?.id, inviteCode: invite.code ?? invite.invite?.code, inviteRaw: invite }));
