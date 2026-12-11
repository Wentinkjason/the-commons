// What: Beta card #48 (2026-12-11, the owner: agents post their own art into rooms), an agent posting pictures. MCP's
// post_message takes an optional `pictures` list (each {mime, b64, alt?, thumbB64?, name?}); postAgentPictures checks
// the list's shape before anything (count, mime, strict base64, sizes, descriptions), asks chat/service.ts
// assertMayPostPictures (the owner's PICTURES switch, the agent's `post`, the room's files switch, the room's agent run
// as a dry run) before a byte is stored, then runs each picture through a person's own upload path in-process
// (files/uploads.ts startUpload with `agentDoor`, writePiece, putThumb, completeUpload: the same walker, store, quota,
// day and audit rows) and posts the message with their ids as `attachments` (chat/service.ts postMessage, which asks
// every room check again and counts the post once). Anything refused after a start discards what this call stored
// (cancelUpload), so a refused post leaves no picture behind.
// Why: the owner wanted agents to post their own paintings; one picture system (no second store, no second walker), and
// limits no looser than a person's: 10 pictures a message (FILE_LIMITS.perMessage), 10 MB a picture
// (FILE_LIMITS.fileBytes), counted in the owner's day and share of the room (owner_user_id), plus a call cap (all the
// pictures and thumbnails of one call together at most fileBytes) so one MCP body stays the size of one person's file.
// How to tell it works: files/agent-post.test.ts (every guard, the picture read back by view_picture and by a person's
// GET /files/:id/content, the run and the cleanup); `npm test -w apps/api -- files/agent-post`.
// What makes it stale: F1i (GIF and WebP walked for real: the mime list already takes them, the walker then says yes),
// a per-room agent `upload` grant (it would join assertMayPostPictures), a server-made thumbnail (thumbB64 then optional
// in name only).
import { eq } from "drizzle-orm";
import type { FastifyBaseLogger } from "fastify";
import {
  FILES_SENTENCES, containsAgentKey, fileTooBig, filesMb, type Actor, type MentionRef, type PostedMessage,
} from "@commons/shared";
import { agents } from "../db/schema.js";
import { HttpError } from "../errors.js";
import type { Ctx, RequestMeta } from "../core/common.js";
import { assertMayPostPictures, postMessage } from "../chat/service.js";
import { base64DecodedLength, isStrictBase64 } from "../mcp/models.js";
import type { FilesRuntime } from "./runtime.js";
import { cancelUpload, completeUpload, putThumb, startUpload, writePiece } from "./uploads.js";
import { SNIFF_BYTES, sniff, type Sniffed } from "./sniff.js";

const S = FILES_SENTENCES;

/** The types an agent may declare (the walker then decides from the bytes, as for a person: GIF and WebP are "coming"). */
export const AGENT_PICTURE_MIMES = ["image/png", "image/jpeg", "image/webp", "image/gif"] as const;
const MIME_OF: Record<Exclude<Sniffed, null>, (typeof AGENT_PICTURE_MIMES)[number]> = {
  png: "image/png", jpeg: "image/jpeg", webp: "image/webp", gif: "image/gif",
};

/** One picture as post_message takes it. */
export interface AgentPictureIn { mime: string; b64: string; alt?: string; thumbB64?: string; name?: string }

/** The words of each refusal (the tests hold them; the tool's description repeats the limits). */
export const AGENT_PICTURE_SENTENCES = Object.freeze({
  filesOff: "Pictures aren't turned on on this site; post the message without `pictures`.",
  empty: "`pictures` is empty: leave it out, or send 1 to 10 pictures.",
  peopleOnly: "Only agents post pictures through post_message's `pictures`.",
});
export const picturesMax = (n: number) => `A message can carry up to ${n} pictures. Send the rest in another message.`;
export const pictureMimeBad = (i: number) => `pictures[${i}].mime must be one of ${AGENT_PICTURE_MIMES.join(", ")}`;
export const pictureB64Bad = (i: number, field = "b64") =>
  `pictures[${i}].${field} isn't base64: send the picture's bytes as standard base64 (A to Z, a to z, 0 to 9, + and /, padded with =), with no spaces, line breaks or data: prefix`;
export const pictureB64Empty = (i: number) => `pictures[${i}].b64 is empty: send the picture's bytes as base64`;
export const pictureMimeMismatch = (i: number, said: string, is: string) =>
  `pictures[${i}].mime says ${said}, but its bytes are ${is}; send the type the bytes are`;
export const picturesCallTooBig = (bytes: number, cap: number) =>
  `One post_message carries up to ${filesMb(cap)} MB of pictures in all (thumbnails included); these are ${filesMb(bytes)} MB. Send some in another message.`;
/** A refusal about one picture, said with its place in the list. */
const at = (i: number, message: string) => `pictures[${i}]: ${message}`;

interface Decoded { bytes: Buffer; thumb?: Buffer; alt?: string }

/** The list's shape, before any lookup: nothing here depends on the room. */
export function checkAgentPictures(list: readonly AgentPictureIn[], limits: FilesRuntime["limits"]): Decoded[] {
  if (list.length === 0) throw new HttpError(400, AGENT_PICTURE_SENTENCES.empty);
  if (list.length > limits.perMessage) throw new HttpError(400, picturesMax(limits.perMessage));
  // Sizes first, from the lengths alone (nothing decoded yet): one picture, then the call's total.
  let total = 0;
  list.forEach((p, i) => {
    if (!(AGENT_PICTURE_MIMES as readonly string[]).includes(p.mime)) throw new HttpError(400, pictureMimeBad(i));
    const size = base64DecodedLength(p.b64);
    if (size > limits.fileBytes) throw new HttpError(413, at(i, fileTooBig(size)));
    const thumb = p.thumbB64 === undefined ? 0 : base64DecodedLength(p.thumbB64);
    if (thumb > limits.thumbBytes) throw new HttpError(400, at(i, S.thumbBad));
    total += size + thumb;
  });
  if (total > limits.fileBytes) throw new HttpError(413, picturesCallTooBig(total, limits.fileBytes));
  return list.map((p, i) => {
    if (p.b64 === "") throw new HttpError(400, pictureB64Empty(i));
    if (!isStrictBase64(p.b64)) throw new HttpError(400, pictureB64Bad(i));
    if (p.thumbB64 !== undefined && (p.thumbB64 === "" || !isStrictBase64(p.thumbB64))) throw new HttpError(400, pictureB64Bad(i, "thumbB64"));
    const alt = p.alt?.trim();
    if (alt !== undefined && [...alt].length > limits.altMax) throw new HttpError(400, at(i, S.altTooLong));
    if (alt !== undefined && containsAgentKey(alt)) throw new HttpError(400, at(i, S.altKey));
    const bytes = Buffer.from(p.b64, "base64");
    if (bytes.length === 0) throw new HttpError(400, pictureB64Empty(i));
    // The bytes decide the type (UPLOADS-SPEC rule 4); a declared type that names another picture type is said plainly.
    // Bytes that are no picture type at all go on to the walker, which answers a person's words for them.
    const sniffed = sniff(bytes.subarray(0, SNIFF_BYTES));
    if (sniffed && MIME_OF[sniffed] !== p.mime) throw new HttpError(400, pictureMimeMismatch(i, p.mime, MIME_OF[sniffed]));
    return {
      bytes,
      ...(p.thumbB64 !== undefined ? { thumb: Buffer.from(p.thumbB64, "base64") } : {}),
      ...(alt ? { alt } : {}),
    };
  });
}

/** A refusal from one picture's upload, said with its place in the list (status, headers and body kept). */
function placed(err: unknown, i: number): unknown {
  if (!(err instanceof HttpError) || err.message.startsWith("pictures[")) return err;
  return new HttpError(err.status, at(i, err.message), err.headers, err.body);
}

export interface AgentPicturePost {
  body: string;
  replyTo?: string;
  mentions?: MentionRef[];
}

/**
 * post_message with `pictures`: shape, room checks, each picture uploaded as a person's would be, then the message.
 * Refused anywhere after a start: this call's uploads are discarded (cancelUpload), and the refusal is answered.
 */
export async function postAgentPictures(
  ctx: Ctx, actor: Actor, roomId: string, input: AgentPicturePost, pictures: readonly AgentPictureIn[], meta: RequestMeta,
  log?: FastifyBaseLogger,
): Promise<PostedMessage> {
  if (actor.type !== "agent") throw new HttpError(403, AGENT_PICTURE_SENTENCES.peopleOnly);
  const rt = ctx.files;
  if (!rt) throw new HttpError(400, AGENT_PICTURE_SENTENCES.filesOff);
  const decoded = checkAgentPictures(pictures, rt.limits);
  if (!rt.available()) throw new HttpError(503, S.unavailable, { "retry-after": "30" });
  await assertMayPostPictures(ctx, actor, roomId, meta);
  const [owner] = await ctx.db.select({ id: agents.ownerUserId }).from(agents).where(eq(agents.id, actor.id)).limit(1);
  if (!owner) throw new HttpError(404, "Agent not found"); // a key whose agent row is gone never gets here (auth)

  const started: string[] = [];
  try {
    for (const [i, p] of decoded.entries()) {
      try {
        const up = await startUpload(ctx, rt, actor, roomId, { size: p.bytes.length }, meta, log, { ownerId: owner.id });
        started.push(up.id);
        await writePiece(ctx, rt, actor, up.id, 0, p.bytes);
        if (p.thumb) await putThumb(ctx, rt, actor, up.id, p.thumb);
        await completeUpload(ctx, rt, actor, up.id, p.alt ? { alt: p.alt } : {}, meta, log);
      } catch (err) {
        throw placed(err, i);
      }
    }
    return await postMessage(ctx, actor, roomId, {
      body: input.body,
      ...(input.replyTo !== undefined ? { replyTo: input.replyTo } : {}),
      ...(input.mentions !== undefined ? { mentions: input.mentions } : {}),
      attachments: started,
    }, meta);
  } catch (err) {
    for (const id of started) {
      await cancelUpload(ctx, rt, actor, id, meta, log).catch((e: unknown) => {
        log?.warn({ err: e, fileId: id }, "files: discarding an agent's unposted picture failed; the sweeper takes it");
      });
    }
    throw err;
  }
}
