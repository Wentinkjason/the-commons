// What: every word the composer's pictures say that is the web's own (UPLOADS-SPEC F1f), and the small rules behind
// them: a tile's state in words (never colour alone), the tray's count, the who-sees line (a room with and without
// agents, a DM), the once-per-device shrink note, the day's line past 80%, SEND's wait line, the room list's
// "2 pictures uploading", the from-earlier and page-closed lines, the pick check (the eleventh picture, a file over the
// limit after preparing), and how an attach 400 on SEND turns into the expiry sentence (the raw "attachments[0] is
// not..." is never shown to a person). The API's own sentences come from packages/shared FILES_SENTENCES.
// Why one file: the tray (AttachTray.tsx, part 2), the room list and the mock all say the same words; a test can read
// them all here without a browser.
// How to tell it works: attach/attach-rules.test.ts (every sentence word for word).
// What makes it stale: the spec's words changing; F1i (GIF taken), F3 (the agents line changes when agents can read a
// picture's description: "and for agents reading the room").
import { FILES_SENTENCES, FILE_LIMITS, filesMb, fileTooBig, type LiveFileView } from "@commons/shared";

// ---------------------------------------------------------------- fixed words

export const ADD_PICTURES = "Add pictures";
export const PHOTO_LIBRARY = "PHOTO LIBRARY";
export const TAKE_A_PHOTO = "TAKE A PHOTO";
export const EXPIRED = "This picture waited too long and was cleared. Add it again.";
export const WAITING = "Waiting for connection. Will carry on by itself.";
export const TOO_SLOW = "Your connection is too slow to add pictures right now.";
export const CANT_OPEN = "This browser can't open that picture. Save it as a JPEG or PNG and add it again.";
export const SHRINK_NOTE = "Big pictures are shrunk to fit a screen and their location data is removed before anyone sees them.";
export const DIDNT_GO = "DIDN'T GO";
export const RETRY = "RETRY";
export const ADD_IT = "ADD IT";
export const DISCARD = "DISCARD";
export const ALT_TITLE = "DESCRIBE THIS PICTURE";
export const ALT_HELP = "For people who can't see it. Optional.";
export const ALT_BUTTON = "+ ALT";
/** The GIF sentence (F1i takes GIFs): said at the pick, and the GIF stays out of the tray. */
export const GIF_SENTENCE = FILES_SENTENCES.animatedComing;

export const removeTileName = (n: number) => `Remove picture ${n}`;
export const dropToAdd = (roomName: string) => `DROP TO ADD TO #${roomName}`;
export const trayCount = (n: number) => `${n} of ${FILE_LIMITS.perMessage}`;

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

// ---------------------------------------------------------------- a tile

/** What a tile is doing (upload-queue.ts keeps one per picture). */
export type TileState =
  | { kind: "resizing" }
  | { kind: "sending"; sent: number; total: number }
  | { kind: "checking" }
  | { kind: "ready"; file: LiveFileView }
  | { kind: "waiting"; sent: number; total: number }
  | { kind: "failed"; sentence: string; retry: boolean }
  | { kind: "expired" };

/** "3:14 PM" in this device's time (written out by hand: Intl puts a narrow no-break space before PM on some engines). */
export function clockTime(at: Date): string {
  const h = at.getHours();
  return `${h % 12 || 12}:${String(at.getMinutes()).padStart(2, "0")} ${h < 12 ? "AM" : "PM"}`;
}
/** 0.3 for 300 KB, "0.7" for 700 KB: MB to one place, never "0" for a started picture. */
const mb1 = (bytes: number) => (bytes > 0 && bytes < 0.05 * 1024 * 1024 ? "0.1" : (Math.round((bytes / (1024 * 1024)) * 10) / 10).toFixed(1));
export const percentOf = (sent: number, total: number) => (total > 0 ? Math.min(100, Math.floor((sent / total) * 100)) : 0);

/** A tile's words: never colour alone. */
export function tileWords(s: TileState): string {
  switch (s.kind) {
    case "resizing": return "RESIZING…";
    case "sending": return `SENDING ${percentOf(s.sent, s.total)}% · ${mb1(s.sent)} of ${mb1(s.total)} MB`;
    case "checking": return "CHECKING…";
    case "ready": return s.file.expiresAt ? `READY · kept until ${clockTime(new Date(s.file.expiresAt))}` : "READY";
    case "waiting": return WAITING;
    case "failed": return `${DIDNT_GO} ${s.sentence}`;
    case "expired": return EXPIRED;
  }
}

// ---------------------------------------------------------------- lines under the tray

export interface WhoSeesRoom { name: string; dm?: boolean; dmWithName?: string }
/**
 * Who will see the picture. Everyone in the room counts me among the people; an agent is never a person. With no
 * agent in the room the agents' sentence is left out (it would describe nobody).
 */
export function whoSeesLine(room: WhoSeesRoom, members: { isAgent: boolean }[]): string {
  if (room.dm) return `Only you and ${room.dmWithName ?? "them"} will see this.`;
  const agents = members.filter((m) => m.isAgent).length;
  const people = members.length - agents;
  if (!agents) return `Everyone in #${room.name} will see this: ${plural(people, "person", "people")}.`;
  return `Everyone in #${room.name} will see this: ${plural(people, "person", "people")} and ${plural(agents, "agent", "agents")}. Agents see that a picture was added, not the picture.`;
}

/** Past 80% of the day's bytes: "You've used 84 of 100 MB today." Otherwise null. */
export function dayLine(day: { bytes: number; maxBytes: number }): string | null {
  if (day.maxBytes <= 0 || day.bytes / day.maxBytes <= 0.8) return null;
  return `You've used ${filesMb(day.bytes)} of ${filesMb(day.maxBytes)} MB today.`;
}

/** The room list's line for a room with pictures still going (null for none). */
export const roomListLine = (n: number) => (n > 0 ? `${plural(n, "picture", "pictures")} uploading` : null);
/** Finished pictures in this room that this device's draft doesn't name (another device's, an old window's). */
export const fromEarlierLine = (n: number) => `${plural(n, "picture", "pictures")} from earlier ${n === 1 ? "wasn't" : "weren't"} sent.`;
/** This draft's uploads that were in flight when the page closed (each was cancelled on load). */
export const pageClosedLine = (n: number) => `${plural(n, "picture", "pictures")} didn't finish before the page closed. Add ${n === 1 ? "it" : "them"} again.`;
/** A reply quote of a message with pictures and no text (F1g; F1f part 2 also named a sent message's pictures with it). */
export const picturesNote = (n: number) => (n === 1 ? "(picture)" : `(${n} pictures)`);

// ---------------------------------------------------------------- SEND

/**
 * SEND is live with text or at least one READY picture and nothing still going. A picture that failed, expired or was
 * closed does not hold SEND (it is not attached); one resizing, sending, waiting or checking does.
 */
export function sendState(text: string, tiles: TileState[]): { live: boolean; wait?: string } {
  const going = tiles.filter((t) => t.kind === "resizing" || t.kind === "sending" || t.kind === "waiting" || t.kind === "checking");
  if (going.length) {
    let sent = 0; let total = 0;
    for (const t of going) if (t.kind === "sending" || t.kind === "waiting") { sent += t.sent; total += t.total; }
    return { live: false, wait: `SEND waits for ${plural(going.length, "upload", "uploads")} (${percentOf(sent, total)}%)` };
  }
  return { live: text.trim().length > 0 || tiles.some((t) => t.kind === "ready") };
}

// ---------------------------------------------------------------- picks

/**
 * Checked before a byte is sent. At the pick: the eleventh picture (the API's sentence) and a GIF. After preparing
 * (the shrunk size is what is sent, so a 15 MB phone JPEG is fine): over FILE_LIMITS.fileBytes.
 */
export function pickProblem(inTray: number, kind: "gif" | "other"): string | null {
  if (inTray >= FILE_LIMITS.perMessage) return FILES_SENTENCES.attachmentsMax;
  if (kind === "gif") return GIF_SENTENCE;
  return null;
}
export const preparedProblem = (bytes: number): string | null => (bytes > FILE_LIMITS.fileBytes ? fileTooBig(bytes) : null);

// ---------------------------------------------------------------- an attach 400 on SEND

const ATTACH_REFUSED = /^attachments\[(\d+)\] is not a file you added to this room$/;
/**
 * SEND came back with the attach 400: which picture (index into the list sent) to drop, and the sentence its tile shows
 * instead (the expiry sentence). The text stays in the box. Anything else: null (the caller shows the API's sentence).
 */
export function attachRefusal(message: string): { index: number; sentence: string } | null {
  const m = ATTACH_REFUSED.exec(message);
  return m ? { index: Number(m[1]), sentence: EXPIRED } : null;
}
