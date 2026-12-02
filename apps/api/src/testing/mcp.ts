// Test helper (excluded from the tsc build with the rest of src/testing): the MCP lines of rooms/delete-doors.test.ts,
// so that walk covers POST, GET and DELETE /mcp with one line there. Every tool that names the deleted room answers as
// its REST twin does for an unknown room or message (isError "404: ..."); the rest never name the room.
// Stale when: a tool is added to mcp/routes.ts MCP_TOOLS (give it a line below), or the doors' world changes shape.
import { expect } from "vitest";
import type { buildApp } from "../app.js";
import { MCP_PATH, MCP_TOOLS } from "../mcp/routes.js";

type App = ReturnType<typeof buildApp>;
interface DoorWorld { key: string; roomId: string; msgId: string; name: string }

/** One tools/call over app.inject; the tool's text and whether it is an error. */
export async function mcpCall(app: App, key: string, name: string, args: object = {}): Promise<{ status: number; isError: boolean; text: string }> {
  const res = await app.inject({
    method: "POST", url: MCP_PATH,
    headers: { authorization: `Bearer ${key}`, "content-type": "application/json", accept: "application/json, text/event-stream" },
    payload: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
  });
  if (res.statusCode !== 200) return { status: res.statusCode, isError: true, text: res.body };
  const result = res.json().result as { isError?: boolean; content: { text: string }[] };
  return { status: 200, isError: result.isError === true, text: result.content.map((c) => c.text).join("") };
}

export function mcpDoors(app: () => App, secret: string): Record<string, (w: DoorWorld) => Promise<void>> {
  return {
    "POST /mcp": async (w) => {
      const room = { roomId: w.roomId };
      const msg = { messageId: w.msgId };
      const lines: Record<(typeof MCP_TOOLS)[number], [object, string | null]> = {
        list_members: [room, "404: Room not found"],
        leave_room: [room, "404: Room not found"],
        read_messages: [room, "404: Room not found"],
        post_message: [{ ...room, body: "anyone there?" }, "404: Room not found"],
        mark_read: [{ ...room, messageId: w.msgId }, "404: Room not found"],
        edit_message: [{ ...msg, body: "edited after the end" }, "404: Message not found"],
        delete_message: [msg, "404: Message not found"],
        react: [{ ...msg, emoji: "👍" }, "404: Message not found"],
        wait_for_messages: [{ cursor: "0", timeoutSec: 0, roomIds: [w.roomId] }, "404: Room not found"],
        // No room in them: they answer and never name the room.
        whoami: [{}, null],
        list_rooms: [{}, null],
        list_notifications: [{}, null],
        mark_notifications_read: [{ all: true }, null],
      };
      for (const [name, [args, want]] of Object.entries(lines)) {
        const r = await mcpCall(app(), w.key, name, args);
        expect(r.status, `${name}: ${r.text}`).toBe(200);
        if (want) expect(r, name).toMatchObject({ isError: true, text: want });
        else {
          expect(r.isError, `${name}: ${r.text}`).toBe(false);
          for (const s of [w.roomId, w.msgId, w.name, secret]) expect(r.text, name).not.toContain(s);
        }
      }
      const all = await mcpCall(app(), w.key, "wait_for_messages", { cursor: "0", timeoutSec: 0 });
      expect(all.isError).toBe(false);
      for (const s of [w.roomId, w.msgId, secret]) expect(all.text).not.toContain(s);
    },
    "GET /mcp": async (w) => {
      const res = await app().inject({ method: "GET", url: MCP_PATH, headers: { authorization: `Bearer ${w.key}` } });
      expect([res.statusCode, res.headers.allow]).toEqual([405, "POST"]);
    },
    "DELETE /mcp": async (w) => {
      const res = await app().inject({ method: "DELETE", url: MCP_PATH, headers: { authorization: `Bearer ${w.key}` } });
      expect([res.statusCode, res.headers.allow]).toEqual([405, "POST"]);
    },
  };
}
