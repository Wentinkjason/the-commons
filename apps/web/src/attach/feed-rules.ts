// What: every word and small rule of a message's pictures in the feed, the viewer and removal (UPLOADS-SPEC F1g), with
// no React and no DOM: the grid (one picture, two to four, five to ten with "+6"), the box reserved from the stored size,
// the no-thumbnail rule (an original inline only up to 2,000,000 pixels, four loading at a time), what a picture that
// failed to load becomes (the four branches: gone, removed, the bytes failed, no connection; a 401 is the app's), the DM
// cover, the removed tiles, the remove dialog and its undo line, the delete confirm's "...and its 3 pictures.", the
// bell's words for `file.removed` and for a mention of a pictures-only message, the reply quote's "(picture)", the
// viewer's counter and lines, the room's FILES line and switch, the member panel's agents line, and the admin page's
// instruction (UPLOADS-SPEC F1e, word for word).
// Why one file: the feed (MessagePictures.tsx), the viewer (PictureViewer.tsx), the bell, the member panel and the
// admin page all say these; a test reads them all here without a browser.
// How to tell it works: attach/feed-rules.test.ts (every sentence word for word, each branch).
// What makes it stale: the spec's words changing; F1i (GIF tag, animated pictures never inline), F2 (named files:
// tiles with a name and a size), F3 (agents read descriptions: the agents line changes).
import { FILE_LIMITS, filesMb, filesSizeLabel, isRemovedFile, type FileRemovedBy, type FileView, type NotificationView, type RoomFilesWho } from "@commons/shared";
import { clockTime } from "./attach-rules";

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

// ---------------------------------------------------------------- the grid

/** The most squares a message shows; the last one reads "+n" past that. */
export const GRID_MAX = 4;
/** A single picture's widest box (px); on a phone, the bubble's width at most this tall. */
export const ONE_MAX_WIDTH = 320;
export const ONE_PHONE_MAX_HEIGHT = 360;

export interface PictureGrid {
  /** "one": a single picture in its own proportions; "grid": a two-column grid of squares. */
  layout: "one" | "grid";
  /** How many of the message's pictures get a square (in position order). */
  shown: number;
  /** On the last square: how many more there are ("+6" for ten pictures). 0 for none. */
  more: number;
}
/** One picture; two to four: a two-column grid of squares; five to ten: four squares, the last reading "+n". */
export function pictureGrid(n: number): PictureGrid {
  if (n <= 1) return { layout: "one", shown: Math.max(0, n), more: 0 };
  if (n <= GRID_MAX) return { layout: "grid", shown: n, more: 0 };
  return { layout: "grid", shown: GRID_MAX, more: n - GRID_MAX };
}
export const moreLabel = (more: number) => `+${more}`;

/**
 * A single picture's box from its stored width and height, reserved before a byte arrives (no layout shift): its aspect
 * ratio, and on a phone the widest it may be so that it stays at most 360 px tall. Unknown sizes get a square.
 */
export function oneBox(width?: number, height?: number): { aspect: string; phoneMaxWidth: number } {
  const w = width && width > 0 ? width : 1;
  const h = height && height > 0 ? height : 1;
  return { aspect: `${w} / ${h}`, phoneMaxWidth: Math.round((ONE_PHONE_MAX_HEIGHT * w) / h) };
}

// ---------------------------------------------------------------- a picture with no thumbnail

/** An original is shown inline only up to this many pixels (a pixel rule, never a byte rule). */
export const INLINE_ORIGINAL_PIXELS = 2_000_000;
/** At most this many inline originals load at a time. */
export const INLINE_ORIGINALS_AT_ONCE = 4;

/** What a tile draws: the thumbnail, the original (no thumbnail, small enough), or a SHOW PICTURE tile. */
export function tileSource(f: { thumb?: unknown; width?: number; height?: number }): "thumb" | "original" | "button" {
  if (f.thumb) return "thumb";
  if (f.width && f.height && f.width * f.height <= INLINE_ORIGINAL_PIXELS) return "original";
  return "button";
}
/** The tile of a picture too big to show inline: "Picture, 4096 x 4096". */
export const bigPictureWords = (w?: number, h?: number) => (w && h ? `Picture, ${w} x ${h}` : "Picture");
export const SHOW_PICTURE = "SHOW PICTURE";

/** A plain counter of slots (four inline originals at a time): take() is a promise for a slot, the release frees it. */
export function createSlots(max: number) {
  let used = 0;
  const waiting: (() => void)[] = [];
  return {
    take(): Promise<() => void> {
      return new Promise((resolve) => {
        const give = () => {
          used++;
          let freed = false;
          resolve(() => {
            if (freed) return;
            freed = true;
            used--;
            waiting.shift()?.();
          });
        };
        if (used < max) give(); else waiting.push(give);
      });
    },
    get used() { return used; },
    get waiting() { return waiting.length; },
  };
}

// ---------------------------------------------------------------- a picture that failed to load

export const NO_LONGER_AVAILABLE = "This picture is no longer available.";
export const COULDNT_LOAD = "Couldn't load this picture.";
export const TAP_TO_TRY = "TAP TO TRY AGAIN";
export const WAITING_CONNECTION = "Waiting for connection.";
/** After the bytes failed, the tile tries again by itself after these waits (and on the browser's `online`). */
export const LOAD_RETRY_MS = [2000, 8000, 30_000] as const;

export type LoadFailure =
  | { kind: "gone" } // 404: "This picture is no longer available."
  | { kind: "removed"; file: FileView } // a stub: the removed tile
  | { kind: "retry" } // 200: the bytes failed (a 503, a 429, a dropped connection)
  | { kind: "offline" } // no answer at all
  | { kind: "signedOut" }; // 401: the client's existing signed-out path

/**
 * The web does not guess why a picture failed: it asks GET /files/:id and reads the answer. `answer` is that call's
 * result (`{file}`) or what it threw (`{status}`: an HTTP status, or undefined for a network error).
 */
export function loadFailure(answer: { file: FileView } | { status?: number }): LoadFailure {
  if ("file" in answer) return isRemovedFile(answer.file) ? { kind: "removed", file: answer.file } : { kind: "retry" };
  if (answer.status === 401) return { kind: "signedOut" };
  if (answer.status === 404) return { kind: "gone" };
  if (answer.status === undefined) return { kind: "offline" };
  return { kind: "retry" }; // the check itself was refused for a moment (a 503, a 429): try again, as the bytes
}

// ---------------------------------------------------------------- a DM's cover

/** The localStorage flag: this device sent a message in this DM, or tapped SHOW once. */
export const dmShownKey = (userId: string, roomId: string) => `commons.dmPictures.${userId}.${roomId}`;
export const dmCoverWords = (name: string) => `Picture from ${name}.`;
export const SHOW = "SHOW";
/** A picture in a DM is covered until this device has sent there or SHOW was tapped once (a courtesy, not a boundary). */
export function dmCovered(store: Pick<Storage, "getItem"> | undefined, userId: string, roomId: string): boolean {
  try { return store?.getItem(dmShownKey(userId, roomId)) !== "1"; } catch { return true; }
}
export function dmUncover(store: Pick<Storage, "setItem"> | undefined, userId: string, roomId: string): void {
  try { store?.setItem(dmShownKey(userId, roomId), "1"); } catch { /* storage blocked: covered again next load */ }
}

// ---------------------------------------------------------------- alt, removed tiles

/** A picture's alt: its description, or "Picture from <name>". */
export const pictureAlt = (alt: string | undefined, name: string) => (alt?.trim() ? alt : `Picture from ${name}`);

export const removedWords = (by: FileRemovedBy): string =>
  by === "uploader" ? "Picture removed by the person who added it" : by === "mod" ? "Picture removed by a mod" : "Picture removed by the site's admin";

/** Whole minutes left of an undo (at least 1 while it lasts), or 0 once it's over. */
export function undoMinutes(restoreUntil: string | undefined, now = Date.now()): number {
  if (!restoreUntil) return 0;
  const ms = Date.parse(restoreUntil) - now;
  return ms > 0 ? Math.max(1, Math.ceil(ms / 60_000)) : 0;
}
export const undoLabel = (minutes: number) => `UNDO (${minutes} min)`;
export const YOU_REMOVED = "You removed a picture.";

// ---------------------------------------------------------------- removing

export const REMOVE_QUESTION =
  "Remove this picture? It disappears for everyone now. Copies are destroyed within the hour unless the site's admin has been asked to look at it.";
export const REMOVE_WHY = "Why? The person who added it will see this.";
export const REMOVE = "REMOVE";
export const REMOVE_NOW = "REMOVE NOW (NO UNDO)";
export const REMOVE_AND_REPORT = "REMOVE AND REPORT TO THE SITE'S ADMIN";
export const CANCEL = "CANCEL";

export interface RemoveRights { canRemove: boolean; mod: boolean }
/**
 * Who may press REMOVE (the API's rule, files/remove.ts): the person who added it; the room's owner or a mod on someone
 * else's (with a reason: `mod`); in a DM only the person who added it.
 */
export function removeRights(f: Pick<FileView, "id"> & { uploader?: { type: string; id: string } }, meId: string, myRole: string | undefined, dm: boolean | undefined): RemoveRights {
  const mine = f.uploader?.type === "user" && f.uploader.id === meId;
  if (mine) return { canRemove: true, mod: false };
  if (dm) return { canRemove: false, mod: false };
  const mod = myRole === "owner" || myRole === "mod";
  return { canRemove: mod, mod };
}
/** A mod's reason: 3 to 500 characters after the trim (the API's sentence otherwise). */
export function reasonProblem(reason: string): string | null {
  const n = reason.trim().length;
  return n < FILE_LIMITS.removeReasonMin || n > FILE_LIMITS.removeReasonMax ? "Say why (3 to 500 characters). The person who added it will see it." : null;
}

/** The delete confirm's addition when the message carries live pictures: "...and its 3 pictures." */
export function deletePicturesLine(attachments: FileView[] | undefined): string | null {
  const n = (attachments ?? []).filter((f) => !isRemovedFile(f)).length;
  if (!n) return null;
  return n === 1 ? "...and its picture." : `...and its ${n} pictures.`;
}

/** DESCRIBE: the person who added it, inside the 15 minutes after the message was posted. */
export const DESCRIBE_WINDOW_MS = 15 * 60_000;
export const canDescribe = (mine: boolean, postedAt: string, now = Date.now()) => mine && now - Date.parse(postedAt) < DESCRIBE_WINDOW_MS;

/** SOMETHING WRONG? on a removed tile while the API still takes a report (removed under an hour ago, its bytes kept). */
export const reportableRemoved = (removedAt: string, now = Date.now()) => now - Date.parse(removedAt) < 60 * 60_000;
export const REPORT_PICTURE_SENT_WITH = "Sent with your report: this picture, the page's path, the app version.";

// ---------------------------------------------------------------- the viewer

export const viewerCount = (i: number, n: number) => `${i + 1} / ${n}`;
const dayFmt = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric" });
/** "from Sam · today 3:14 PM" (yesterday, or the date, for older ones). */
export function viewerFrom(name: string, at: string, now = new Date()): string {
  const d = new Date(at);
  const yest = new Date(now);
  yest.setDate(now.getDate() - 1);
  const day = d.toDateString() === now.toDateString() ? "today" : d.toDateString() === yest.toDateString() ? "yesterday" : dayFmt.format(d);
  return `from ${name} · ${day} ${clockTime(d)}`;
}
/** Who can see it: "Everyone in #room can see this." (a DM: "Only you and Sam can see this."). */
export const viewerWhoSees = (room: { name: string; dm?: boolean; dmWithName?: string }) =>
  room.dm ? `Only you and ${room.dmWithName ?? "them"} can see this.` : `Everyone in #${room.name} can see this.`;
/** DOWNLOAD's suggested name: picture-<first 8 hex of the id> (the extension comes from the answer, never the view). */
export const downloadName = (id: string) => `picture-${id.replace(/[^0-9a-f]/gi, "").slice(0, 8).toLowerCase()}`;

// ---------------------------------------------------------------- the bell, quotes

/** A pictures-only message, said in words: "sent a picture" / "sent 3 pictures". */
export const sentPictures = (n: number) => (n === 1 ? "sent a picture" : `sent ${n} pictures`);

/**
 * The bell's line for kind `file.removed`: "A mod removed your picture in #room: <reason>" (the site's admin likewise).
 * With no room to name (they left it, or it's gone): "in a room you can't open now".
 */
export function fileRemovedLine(n: Pick<NotificationView, "byRole" | "roomId" | "roomName" | "dm" | "reason">): { who: string; did: string; where: string; text?: string } {
  const where = !n.roomId ? "a room you can't open now" : n.dm ? "a direct message" : `#${n.roomName ?? "a room"}`;
  // A removal undone since: the API's view then carries neither who nor why (files/notify.ts).
  if (!n.byRole) return { who: "Your picture", did: "was put back in", where };
  const who = n.byRole === "admin" ? "The site's admin" : "A mod";
  return { who, did: "removed your picture in", where, ...(n.reason ? { text: n.reason } : {}) };
}

// ---------------------------------------------------------------- the room's files

export const FILES_SWITCH_TITLE = "Who can add files";
export const FILES_WHO_WORDS: Record<RoomFilesWho, string> = { members: "Members", mods: "Owner and mods", off: "Nobody" };
export const AGENTS_SEE_LINE = "Agents can see that a picture was added, not the picture.";
/** "FILES 312 MB of 1 GB · yours 40 of 256 MB". */
export function roomFilesLine(u: { usedBytes: number; maxBytes: number; mine: { bytes: number; maxBytes: number } }): string {
  return `FILES ${filesMb(u.usedBytes)} MB of ${filesSizeLabel(u.maxBytes)} · yours ${filesMb(u.mine.bytes)} of ${filesMb(u.mine.maxBytes)} MB`;
}
/** Walk card #39: the owner's FILES… dialog, each part in one form: "0 MB of 1 GB used in this room. Yours: 0 MB of 1 GB." */
export function roomFilesSettingsLine(u: { usedBytes: number; maxBytes: number; mine: { bytes: number; maxBytes: number } }): string {
  return `${filesMb(u.usedBytes)} MB of ${filesSizeLabel(u.maxBytes)} used in this room. Yours: ${filesMb(u.mine.bytes)} MB of ${filesSizeLabel(u.mine.maxBytes)}.`;
}

// ---------------------------------------------------------------- the admin page

/** The instruction for mods and the site's admin (UPLOADS-SPEC F1e; docs/DEPLOY.md step 17 says the same). */
export const ADMIN_INSTRUCTION = [
  "For anything that looks like sexual abuse of a child: press REMOVE AND REPORT TO THE SITE'S ADMIN, write \"not allowed here\" as the reason and nothing else, do not open it again, do not forward or save it, and tell Jason at once by phone or text. Jason holds it and reports it.",
  "A member who is not a mod presses SOMETHING WRONG? on it and tells a mod.",
  "Everything else: remove it with a reason (the person who added it sees the reason).",
] as const;
export const ADMIN_STATE_WORDS = { ok: "OK", stopped: "NEW UPLOADS STOPPED", low: "DISK LOW", unavailable: "UNAVAILABLE" } as const;
export const filesCount = (n: number) => plural(n, "file", "files");
