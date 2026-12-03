// What: the type of an upload from its first bytes (offset 0 only), and the one entry point F1c calls to turn an
// uploaded temp file into the copy that is stored: sniff, then the JPEG or PNG walker, temp file to temp file.
// Why: UPLOADS-SPEC rule 4 (type comes from the bytes; a claimed type or name is never read) and F1b. GIF and WebP
// are recognised only to pick the "coming soon" sentence; F1i makes them real.
// How to tell it works: walk.test.ts (SVG and HTML named .png are "not a picture", GIF and WebP get the coming
// sentence, thumbnails over 480 px are refused with the thumbnail sentence, every refusal removes its output file).
// Stale when: F1i adds GIF and WebP walkers, or F2 adds kinds that are not pictures (then this stops being the only
// gate and "not a picture" stops being the only other answer).
import { rm } from "node:fs/promises";
import { ByteReader, ByteWriter } from "./byte-io.js";
import { isFileRefusal, PICTURE_MAX_SIDE, refuse, THUMB_MAX_SIDE } from "./refusal.js";
import { walkJpeg } from "./walk-jpeg.js";
import { PNG_SIGNATURE, walkPng } from "./walk-png.js";

export type Sniffed = "jpeg" | "png" | "gif" | "webp" | null;

/** Bytes `sniff` needs to tell every type apart (RIFF....WEBP is the longest). */
export const SNIFF_BYTES = 12;

const ascii = (b: Uint8Array, from: number, to: number) => Buffer.from(b.subarray(from, to)).toString("latin1");

/** What the first bytes say, at offset 0 only. Anything else (SVG, HTML, a PDF, an empty file) is null. */
export function sniff(head: Uint8Array): Sniffed {
  if (head.length >= 3 && head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) return "jpeg";
  if (head.length >= 8 && PNG_SIGNATURE.equals(Buffer.from(head.subarray(0, 8)))) return "png";
  if (head.length >= 6 && (ascii(head, 0, 6) === "GIF87a" || ascii(head, 0, 6) === "GIF89a")) return "gif";
  if (head.length >= 12 && ascii(head, 0, 4) === "RIFF" && ascii(head, 8, 12) === "WEBP") return "webp";
  return null;
}

export type PictureKind = "jpeg" | "png";

export const PICTURE_MIME: Record<PictureKind, "image/jpeg" | "image/png"> = {
  jpeg: "image/jpeg",
  png: "image/png",
};

export interface WalkResult {
  kind: PictureKind;
  mime: "image/jpeg" | "image/png";
  width: number;
  height: number;
  /** Bytes in the stored copy. */
  size: number;
  /** SHA-256 (hex) of the stored copy. */
  sha256: string;
}

/**
 * Sniff `src` and walk it into a new file at `dst` (which must not exist). On success `dst` holds the stored copy;
 * on any refusal `dst` is removed and a FileRefusal is thrown. `src` is never changed or removed (the caller owns it).
 * `maxSide` is the pixel limit on either side (default the picture limit, 4096).
 */
export async function walkPicture(src: string, dst: string, maxSide = PICTURE_MAX_SIDE): Promise<WalkResult> {
  const r = await ByteReader.open(src);
  try {
    const head = r.size === 0 ? Buffer.alloc(0) : await r.view(1);
    const kind = sniff(head.subarray(0, SNIFF_BYTES));
    if (kind === "gif" || kind === "webp") throw refuse.coming();
    if (kind === null) throw refuse.notAPicture();
    const w = await ByteWriter.create(dst);
    try {
      const dims = kind === "jpeg" ? await walkJpeg(r, w, maxSide) : await walkPng(r, w, maxSide);
      const sha256 = await w.finish();
      return { kind, mime: PICTURE_MIME[kind], ...dims, size: w.written, sha256 };
    } catch (e) {
      await w.abandon().catch(() => {});
      await rm(dst, { force: true });
      throw e;
    }
  } finally {
    await r.close();
  }
}

/**
 * A thumbnail: the same sniff and walk as a picture, at most 480 px on a side. Every refusal, whatever its cause,
 * becomes the one thumbnail sentence (the PUT /uploads/:id/thumb 400).
 */
export async function walkThumbnail(src: string, dst: string): Promise<WalkResult> {
  try {
    return await walkPicture(src, dst, THUMB_MAX_SIDE);
  } catch (e) {
    if (isFileRefusal(e)) throw refuse.thumbnail();
    throw e;
  }
}
