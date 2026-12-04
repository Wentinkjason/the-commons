// What: the floating chat's controls as the shell hands them down (FloatChatContext): HomePage holds the state
// (FloatingChat.tsx useFloatChatState) and provides it; the spine's CHAT (Spine.tsx), ⧉ on a room's header and the room
// page's note (FloatingChat.tsx PopOutButton, PoppedOut) read it. Outside the shell (profile, agents, admin pages, tests)
// there is no provider and those pieces draw nothing.
// Why its own file: Spine.tsx needs it and FloatingChat.tsx needs Spine's PixelIcon; here neither imports the other.
// How to tell it works: floating-chat.test.tsx, e2e/floating-chat.mjs. Stale when: the floating chat moves out of the
// shell (then the provider moves with it).
import { createContext, useContext } from "react";
import type { Rect } from "./float-chat-state";

export interface FloatChatControls {
  open: boolean;
  shrunk: boolean;
  /** The place and size the person gave it (undefined: the start place). Drawn through clampRect. */
  rect?: Rect;
  /** The room the floating chat holds while open (shrunk or not). That room's page shows PoppedOut instead of its chat. */
  heldRoomId?: string;
  /** The room whose messages are on screen in it (open and not shrunk): the shell counts no unread for it. */
  showingRoomId?: string;
  /** ⧉ on a room's header: open on this room, not shrunk, and its composer takes the caret once it is drawn. */
  popOut(roomId: string): void;
  /** CHAT on the spine: open (on the remembered room, else the page's, else the first) or close. */
  toggle(): void;
  close(): void;
  shrink(): void;
  /** Open the shrunk chat again (its composer takes the caret on a desktop). */
  expand(): void;
  pick(roomId: string): void;
  moveTo(rect: Rect): void;
  /** Set by popOut and expand: the panel's composer takes the caret once it is drawn (then cleared). */
  focusWanted: boolean;
  focusDone(): void;
}

export const FloatChatContext = createContext<FloatChatControls | undefined>(undefined);
export const useFloatChat = () => useContext(FloatChatContext);

/** A speech bubble, 12 x 10, for the spine's CHAT, ⧉ on a room's header and the chat's bar. */
export const CHAT_ICON = [
  "############",
  "#..........#",
  "#.##.##.##.#",
  "#..........#",
  "#.#####.##.#",
  "#..........#",
  "####.#######",
  "...#.#......",
  "...##.......",
  "...#........",
];
