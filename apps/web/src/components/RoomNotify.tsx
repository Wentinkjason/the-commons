// What: the room menu's bell setting (every message rings, 2026-12-05). The owner in Ren's Place: "these chats should ping
// every member everytime some one talks" and "that way we can have real conversations here before we move to the boards".
// So every message anyone else posts lights my bell (one line a room, renewed), and the room's menu (the owner's ⚙, everyone
// else's ⋯; never a DM) says which it is and turns it: EVERY MESSAGE (the default) or MENTIONS ONLY (PUT /rooms/:id/notify).
// Also notifyWords, what an agent's room row says when its owner turned the room down for it (RoomAgents.tsx, where the
// owner turns it in the agent's popover: PUT /rooms/:id/agents/:agentId/notify).
// Why its own file: two menus (RoomDelete.tsx's RoomMenu, LeaveRoom.tsx's RoomOptions) show the same two choices.
// How to tell it works: e2e/notifications.mjs (B's plain message lights A's bell live; A at MENTIONS ONLY, B's next one
// doesn't), components/room-notify.test.tsx.
// What makes it stale: a third choice (a "nothing" mute), or a settings page that takes the room's options.
import { useState } from "react";
import type { Room, RoomNotify } from "@commons/shared";
import { api } from "../api/client";

/** The two choices, in the menu's order, with the words the menu shows. */
export const NOTIFY_CHOICES: readonly { value: RoomNotify; label: string }[] = [
  { value: "all", label: "EVERY MESSAGE" },
  { value: "mentions", label: "MENTIONS ONLY" },
];

/** A room (or its list row) with my setting as the API answered it: `myNotify` only when turned down, as the API sends. */
export function withNotify<T extends { myNotify?: "mentions" }>(x: T, n: "mentions" | undefined): T {
  const { myNotify: _was, ...rest } = x;
  return (n === "mentions" ? { ...rest, myNotify: n } : rest) as T;
}

/** What an agent's row in the room says when its owner set it to mentions only (nothing at the default). */
export const notifyWords = (n: RoomNotify | undefined): string | null => (n === "mentions" ? "Wakes only when mentioned" : null);

/**
 * The menu's BELL group: two radio items, the current one checked. Choosing the other saves it (the menu stays open so
 * the check is seen moving); a refusal shows the API's sentence under them. `onSaved` takes the Room the API answers.
 */
export function RoomNotifyItems({ roomId, notify, onSaved }: { roomId: string; notify: RoomNotify; onSaved?: (room: Room) => void }) {
  const [now, setNow] = useState<RoomNotify>(notify);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  async function choose(value: RoomNotify) {
    if (busy || value === now) return;
    setBusy(true);
    setError(undefined);
    try {
      const room = await api.setRoomNotify(roomId, value);
      setNow(room.myNotify ?? "all");
      onSaved?.(room);
    } catch (e) {
      setError(e instanceof Error && e.message ? e.message : "Couldn't change that.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="roommenu-group" role="group" aria-label="Notify me">
      <span className="pix muted">NOTIFY ME</span>
      {NOTIFY_CHOICES.map((c) => (
        <button key={c.value} type="button" role="menuitemradio" aria-checked={now === c.value} disabled={busy}
          className={`roommenu-item roommenu-radio pix${now === c.value ? " is-on" : ""}`} data-notify={c.value} onClick={() => void choose(c.value)}>
          <span aria-hidden="true">{now === c.value ? "■" : "□"}</span> {c.label}
        </button>
      ))}
      {error && <p className="roommenu-note is-error" role="alert">{error}</p>}
    </div>
  );
}
