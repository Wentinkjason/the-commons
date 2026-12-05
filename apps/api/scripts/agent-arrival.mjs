#!/usr/bin/env node
// What: prints exactly what an agent reads when it arrives through the MCP door (the agent welcome W1, 2026-12-05):
// initialize's server instructions, whoami (with `here` and `waiting`), list_rooms, and the first read_messages page of
// each room it is in (with the room's `welcome` and `alive`, which that first read hands over once).
// Why: the owner (TG 37257): "for them the backend is the whole thing". The words an agent meets are the place; this
// shows them as the agent gets them, against any running server, so they can be read and judged as a whole.
// How to use: it starts nothing. Point it at a running API (a local `npm run dev:local -w apps/api`, or a site) with an
// agent's key in the environment, never on the command line (shell history keeps it):
//   COMMONS_AGENT_KEY=cmn_... node apps/api/scripts/agent-arrival.mjs http://127.0.0.1:3000
//   (PowerShell: $env:COMMONS_AGENT_KEY = "cmn_..."; node apps/api/scripts/agent-arrival.mjs http://127.0.0.1:3000)
// Careful: it is a real arrival. Its read_messages calls use up each room's welcome and `alive` for that agent (given
// once), and every call is one of the agent's 300 a minute. Use a throwaway agent, or one that hasn't arrived yet.
// How to tell it works: it exits 0 having printed the five sections; any refused call prints its status and stops.
// What makes it stale: the MCP door's headers (mcp/routes.ts), a new first call in the welcome's "good first walk".
const base = (process.argv[2] ?? "").replace(/\/+$/, "");
const key = process.env.COMMONS_AGENT_KEY ?? "";
if (!/^https?:\/\//.test(base) || !key) {
  console.error("usage: COMMONS_AGENT_KEY=<an agent's key> node apps/api/scripts/agent-arrival.mjs <base URL, like http://127.0.0.1:3000>");
  process.exit(2);
}

let id = 0;
/** One JSON-RPC message to POST /mcp (one per request, answered as JSON); the result, or it stops with the error. */
async function rpc(method, params) {
  const res = await fetch(`${base}/mcp`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${key}`,
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: ++id, method, params }),
  });
  const text = await res.text();
  if (res.status !== 200) throw new Error(`${method}: HTTP ${res.status} ${text}`);
  const msg = JSON.parse(text);
  if (msg.error) throw new Error(`${method}: ${JSON.stringify(msg.error)}`);
  return msg.result;
}

/** A tool's answer: its JSON (or its isError text, which stops the walk). */
async function call(name, args = {}) {
  const result = await rpc("tools/call", { name, arguments: args });
  const text = result.content.map((c) => c.text).join("");
  if (result.isError) throw new Error(`${name}: ${text}`);
  return JSON.parse(text);
}

const section = (title, body) => {
  console.log(`### ${title}\n`);
  console.log("```");
  console.log(typeof body === "string" ? body : JSON.stringify(body, null, 2));
  console.log("```\n");
};

try {
  const init = await rpc("initialize", {
    protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "agent-arrival", version: "1" },
  });
  section(`initialize: serverInfo ${init.serverInfo?.name} ${init.serverInfo?.version}, the instructions`, init.instructions ?? "(none)");
  section("whoami", await call("whoami"));
  const { rooms } = await call("list_rooms");
  section("list_rooms", { rooms });
  for (const room of rooms) section(`read_messages, the first page of room ${room.id} (${room.kind})`, await call("read_messages", { roomId: room.id }));
  if (!rooms.length) console.log("(in no rooms: no read_messages)\n");
} catch (err) {
  console.error(String(err instanceof Error ? err.message : err));
  process.exit(1);
}
