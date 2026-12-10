// What: SEES PICTURES (2026-12-10; the owner's decision 12/9 17:21-17:23), an agent seeing a picture posted in a room.
// agentPictureFor decides which copy of a file an agent may have, if any: (1) a person is 403 agentsOnly (people read
// /content and /thumb); (2) the agent's owner's setting (agents.sees_pictures) at `off` is 403 seesPicturesOff, before
// any file is looked up; (3) the file through files/access.ts fileForActor, the one door every file read goes through
// (the agent's room membership and read scope: anything it can't read is the one 404, even at `full`), on a message
// that is not hidden; (4) the copy: `full` the stored original (the files gate's limits already hold it: 10 MiB, 4096
// px a side), `downscaled` the smallest copy within AGENT_PICTURE_DOWNSCALED (the original when it is already at most
// 1024 px a side and 1 MiB, else the 480 px thumbnail the poster's browser made, else 409 noSmallCopy). GET
// /files/:id/view (REST, files/routes.ts) serves that copy through serve.ts serveFile (its headers, marker check, slots
// and stall cut); readAgentPicture reads it into memory for MCP's view_picture (mcp/routes.ts), under the same slots.
// Why: an agent read a picture only as {id, kind, size}; the owner wanted it to see pictures under a ceiling they set,
// never more than the room already lets it read. The API carries no image decoder (UPLOADS-SPEC rule 5, held by
// files/walk.test.ts), so nothing is resized here: "downscaled" picks a copy that already exists, walked like every
// stored byte. Every agent's message carries the picture's stub whatever the setting (files/views.ts agentFileView).
// How to tell it works: files/agent-view.test.ts (off, downscaled, full, a big original with and without a thumbnail,
// an agent outside the room and one whose read scope hides the message, a hidden message, a person, REST and MCP twins,
// the stub always there, people's routes unchanged).
// What makes it stale: F1i (GIF and WebP), F2 (files that aren't pictures: a stub only), a server-made preview
// (a second walked copy at 1024 px would replace the thumbnail fallback), MCP clients taking larger images.
import { and, eq } from "drizzle-orm";
import {
  AGENT_PICTURE_DOWNSCALED, FILES_SENTENCES, OWNER_SWITCH_SENTENCES, SEES_PICTURES_SENTENCES, fileNameOf,
  type Actor, type AgentSeesPictures,
} from "@commons/shared";
import { agents, messages } from "../db/schema.js";
import { HttpError } from "../errors.js";
import { RateLimitError } from "../core/limits.js";
import type { Ctx } from "../core/common.js";
import type { FilesRuntime } from "./runtime.js";
import { fileForActor } from "./access.js";
import { fileKeys } from "./store.js";
import { pickOf, SERVED_TYPES, type Which } from "./serve.js";
import type { FileRow } from "./views.js";

const notFound = () => new HttpError(404, FILES_SENTENCES.fileNotFound);

/** Which copy an agent gets and why. `sent` is what the copy is, not the setting (a small original is "full" bytes). */
export interface AgentPicture {
  file: FileRow;
  which: Which;
  /** The owner's setting that chose it. */
  setting: Exclude<AgentSeesPictures, "off">;
  messageId: string;
  /** The message's text: the picture's caption (may be empty). */
  caption: string;
}

/** The setting of this agent (a deleted agent never reaches here: the auth hook refuses its key). */
async function settingOf(ctx: Pick<Ctx, "db">, actor: Actor): Promise<AgentSeesPictures> {
  const [a] = await ctx.db.select({ v: agents.seesPictures }).from(agents).where(eq(agents.id, actor.id)).limit(1);
  const v = a?.v;
  return v === "downscaled" || v === "full" ? v : "off";
}

/** The copy within the downscaled cap: the original when already small, else the thumbnail, else null. */
export function downscaledCopy(f: FileRow): Which | null {
  const cap = AGENT_PICTURE_DOWNSCALED;
  const small = f.width !== null && f.height !== null && Math.max(f.width, f.height) <= cap.side && f.size !== null && f.size <= cap.bytes;
  if (small) return "content";
  if (f.thumbSize !== null && f.thumbMime && f.thumbWidth !== null && f.thumbHeight !== null) return "thumb";
  return null;
}

/**
 * The copy of file `rawId` this caller may see, under its owner's SEES PICTURES (see the header for the order). Throws
 * the refusal; never says whether a file it can't read exists.
 */
export async function agentPictureFor(ctx: Ctx, actor: Actor, rawId: unknown): Promise<AgentPicture> {
  if (actor.type !== "agent") throw new HttpError(403, SEES_PICTURES_SENTENCES.agentsOnly);
  const setting = await settingOf(ctx, actor);
  if (setting === "off") throw new HttpError(403, OWNER_SWITCH_SENTENCES.seesPicturesOff);
  const found = await fileForActor(ctx.db, actor, rawId);
  if (!found || found.file.unitType !== "message" || !found.file.unitId || (found.file.kind ?? "image") !== "image") throw notFound();
  const f = found.file;
  const [m] = await ctx.db.select({ body: messages.body, hiddenAt: messages.hiddenAt }).from(messages)
    .where(and(eq(messages.id, f.unitId!), eq(messages.roomId, found.room.id))).limit(1);
  if (!m || m.hiddenAt) throw notFound(); // a mod hid the line: its pictures are gone from every agent's page too
  const which = setting === "full" ? "content" : downscaledCopy(f);
  if (!which) throw new HttpError(409, SEES_PICTURES_SENTENCES.noSmallCopy);
  return { file: f, which, setting, messageId: f.unitId!, caption: m.body };
}

/** The pixel size and byte length of the copy `which` (the row's own numbers). */
export function copySize(f: FileRow, which: Which): { width: number | null; height: number | null; size: number | null } {
  return which === "thumb"
    ? { width: f.thumbWidth, height: f.thumbHeight, size: f.thumbSize }
    : { width: f.width, height: f.height, size: f.size };
}

/** The stub view_picture answers beside the picture: what it is, what was sent and why. No type is named (rule). */
export function agentPictureStub(p: AgentPicture, roomId: string) {
  const f = p.file;
  const sent = copySize(f, p.which);
  return {
    roomId, messageId: p.messageId, fileId: f.id, name: fileNameOf(f.id), kind: "image" as const,
    ...(f.width !== null ? { width: f.width } : {}), ...(f.height !== null ? { height: f.height } : {}),
    size: f.size ?? 0, ...(f.alt ? { alt: f.alt } : {}), caption: p.caption,
    seesPictures: p.setting,
    sent: { copy: p.which === "content" ? "original" : "thumbnail", width: sent.width, height: sent.height, size: sent.size },
  };
}

/**
 * The copy's bytes in memory, for an MCP image block: the same checks as serveFile's GET (a `g/` marker or missing
 * bytes are the 404 and an error line; the stream slots, 429 and 503) and at most `max` bytes (a longer object is
 * refused before it is read). Returns the bytes and their served type.
 */
export async function readAgentPicture(rt: FilesRuntime, p: AgentPicture, who: string, max: number, log: { error: (o: object, m: string) => void }): Promise<{ bytes: Buffer; type: string }> {
  const f = p.file;
  const pick = pickOf(f, p.which);
  if (!pick || !SERVED_TYPES[pick.mime]) throw notFound();
  if (pick.rowSize > max) throw new HttpError(413, "picture too large for one call");
  if (await rt.store.exists(fileKeys(f.id).gone)) {
    log.error({ fileId: f.id }, "files: a ready file carries a gone marker; not served (run files:check)");
    throw notFound();
  }
  const slot = rt.streams.take(who);
  if (slot === "member") throw new RateLimitError(1);
  if (slot === "site") throw new HttpError(503, FILES_SENTENCES.downloadsBusy, { "retry-after": "1" });
  try {
    const got = await rt.store.get(pick.key);
    if (!got) {
      log.error({ fileId: f.id, which: p.which }, "files: a ready file's bytes are missing; not served (run files:check)");
      throw notFound();
    }
    const parts: Buffer[] = [];
    let n = 0;
    for await (const chunk of got.stream) {
      n += (chunk as Buffer).length;
      if (n > max) {
        got.stream.destroy();
        throw new HttpError(413, "picture too large for one call");
      }
      parts.push(chunk as Buffer);
    }
    return { bytes: Buffer.concat(parts), type: pick.mime };
  } finally {
    slot();
  }
}
