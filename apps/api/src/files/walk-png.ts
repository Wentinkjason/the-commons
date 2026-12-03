// What: walks a PNG chunk by chunk, checks every chunk's CRC (kept or dropped), and writes a copy holding only the
// keep-list: IHDR, PLTE, IDAT, IEND, tRNS, gAMA, cHRM, sRGB, iCCP, sBIT, bKGD, pHYs. Every other ancillary chunk
// (tEXt, zTXt, iTXt, eXIf, tIME, unknown ones) is dropped; the copy ends at IEND, so a tail (HTML, a ZIP) is cut.
// Why: UPLOADS-SPEC rules 4 and 5 and F1b. Nothing is inflated or decoded: chunk lengths are checked against the
// file's own length before anything is read, data is streamed through the CRC in 64 KiB pieces.
// How to tell it works: walk.test.ts (markers in an unknown chunk and in every dropped one, the HTML tail cut, the
// 30000 x 30000 IHDR refused fast with a flat heap, a bad CRC, APNG, orientation 6 in eXIf, the fuzz loop).
// Stale when: APNG is to be taken (F5 at the earliest), or a chunk joins the keep-list.
import { crc32 } from "node:zlib";
import type { ByteReader, ByteWriter } from "./byte-io.js";
import { checkOrientation } from "./exif.js";
import { refuse } from "./refusal.js";

export const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** Copied as they are (after their CRC is checked). IHDR, PLTE, IDAT and IEND get order checks besides. */
const KEEP = new Set(["IHDR", "PLTE", "IDAT", "IEND", "tRNS", "gAMA", "cHRM", "sRGB", "iCCP", "sBIT", "bKGD", "pHYs"]);
/** Lengths the PNG spec allows for the small kept chunks (sBIT and bKGD depend on the colour type; any of them). */
const FIXED_LEN: Record<string, number[]> = { gAMA: [4], cHRM: [32], sRGB: [1], pHYs: [9], sBIT: [1, 2, 3, 4], bKGD: [1, 2, 6] };
/** Any one of these makes the file an APNG. */
const ANIMATION = new Set(["acTL", "fcTL", "fdAT"]);
/** The PNG spec's largest chunk length. */
const MAX_CHUNK = 0x7fffffff;
/** An eXIf larger than this is refused rather than read (a JPEG's EXIF can't pass 64 KiB). */
const MAX_EXIF = 1024 * 1024;

/** Allowed bit depths per colour type (PNG spec, IHDR table). */
const DEPTHS: Record<number, number[]> = { 0: [1, 2, 4, 8, 16], 2: [8, 16], 3: [1, 2, 4, 8], 4: [8, 16], 6: [8, 16] };

function isLetter(c: number): boolean {
  return (c >= 0x41 && c <= 0x5a) || (c >= 0x61 && c <= 0x7a);
}

async function readCrc(r: ByteReader, crc: number): Promise<Buffer> {
  const stored = await r.take(4);
  if (stored.readUInt32BE(0) !== crc >>> 0) throw refuse.unreadable();
  return stored;
}

/**
 * Walk a PNG from `r` (positioned at 0) into `w`. Returns IHDR's dimensions. Throws only FileRefusal (or an I/O
 * error from the file system itself).
 */
export async function walkPng(r: ByteReader, w: ByteWriter, maxSide: number): Promise<{ width: number; height: number }> {
  const sig = await r.take(8);
  if (!sig.equals(PNG_SIGNATURE)) throw refuse.unreadable();
  await w.write(sig);

  let dims: { width: number; height: number } | null = null;
  let colorType = -1;
  let sawPlte = false;
  /** 0: no IDAT yet; 1: in the IDAT run; 2: the run has ended (another IDAT is refused). */
  let idat = 0;

  for (;;) {
    const head = await r.take(8);
    const len = head.readUInt32BE(0);
    const typeBytes = head.subarray(4, 8);
    if (len > MAX_CHUNK || len + 4 > r.remaining) throw refuse.unreadable();
    for (const c of typeBytes) if (!isLetter(c)) throw refuse.unreadable();
    const type = typeBytes.toString("latin1");
    let crc = crc32(typeBytes);

    if (!dims && type !== "IHDR") throw refuse.unreadable(); // IHDR first
    if (idat === 1 && type !== "IDAT") idat = 2;
    if (ANIMATION.has(type)) throw refuse.animated();

    if (type === "IHDR") {
      if (dims || len !== 13) throw refuse.unreadable();
      const data = await r.take(13);
      crc = crc32(data, crc);
      const stored = await readCrc(r, crc);
      const width = data.readUInt32BE(0);
      const height = data.readUInt32BE(4);
      const depth = data[8];
      colorType = data[9];
      if (width === 0 || height === 0 || width > MAX_CHUNK || height > MAX_CHUNK) throw refuse.unreadable();
      if (!DEPTHS[colorType]?.includes(depth)) throw refuse.unreadable();
      if (data[10] !== 0 || data[11] !== 0 || data[12] > 1) throw refuse.unreadable();
      if (width > maxSide || height > maxSide) throw refuse.tooBig(width, height);
      dims = { width, height };
      await w.write(Buffer.concat([head, data, stored]));
      continue;
    }

    if (type === "IEND") {
      if (len !== 0 || idat === 0) throw refuse.unreadable();
      const stored = await readCrc(r, crc);
      await w.write(Buffer.concat([head, stored]));
      return dims!; // anything after IEND is never read
    }

    if (type === "eXIf") {
      if (len > MAX_EXIF) throw refuse.unreadable();
      const data = await r.take(len, MAX_EXIF);
      crc = crc32(data, crc);
      await readCrc(r, crc);
      checkOrientation(data);
      continue; // dropped
    }

    if (KEEP.has(type)) {
      // The small kept chunks have fixed sizes; a longer one could carry anything, so it is refused, not trimmed.
      const fixed = FIXED_LEN[type];
      if (fixed && !fixed.includes(len)) throw refuse.unreadable();
      if (type === "tRNS" && (len > 256 || colorType === 4 || colorType === 6)) throw refuse.unreadable();
      if (type === "PLTE") {
        if (sawPlte || idat !== 0 || len === 0 || len % 3 !== 0 || len > 768) throw refuse.unreadable();
        if (colorType === 0 || colorType === 4) throw refuse.unreadable();
        sawPlte = true;
      }
      if (type === "IDAT") {
        if (idat === 2) throw refuse.unreadable(); // IDATs must be one run
        if (idat === 0 && colorType === 3 && !sawPlte) throw refuse.unreadable();
        idat = 1;
      }
      await w.write(head);
      await r.stream(len, async (piece) => {
        crc = crc32(piece, crc);
        await w.write(piece);
      });
      await w.write(await readCrc(r, crc));
      continue;
    }

    // Not kept. A critical chunk (upper-case first letter) we don't know changes how the picture decodes: refused.
    if (typeBytes[0] < 0x61) throw refuse.unreadable();
    await r.stream(len, (piece) => {
      crc = crc32(piece, crc);
    });
    await readCrc(r, crc);
  }
}
