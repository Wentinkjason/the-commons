// What: walks a JPEG marker by marker and writes a copy holding only the keep-list: SOI; the first APP0 "JFIF" (its
// embedded thumbnail cut); APP2 "ICC_PROFILE\0"; APP14 "Adobe"; DQT, DHT, DRI; exactly one SOF0, SOF1 or SOF2;
// every SOS with its scan data; EOI. Everything else (EXIF and GPS, XMP, comments, MPF and other APPn, unknown
// markers) is dropped, and the copy ends at EOI, so anything after it (a ZIP, a second picture) is cut.
// Why: UPLOADS-SPEC rules 4 and 5 and F1b. Nothing is decoded: lengths are read, the 16-bit ones bound every segment,
// the entropy-coded scan data is copied by finding its end marker. Any doubt is a refusal.
// How to tell it works: walk.test.ts (markers planted in every dropped slot, the tail cut, 65535 x 65535 refused fast
// with a flat heap, orientation 6, progressive and baseline, the fuzz loop).
// Stale when: arithmetic, lossless or 12-bit JPEGs are to be taken (they are refused now), or JPEG XL / JPEG 2000
// sniffing lands (different signatures, a different walker).
import type { ByteReader, ByteWriter } from "./byte-io.js";
import { checkOrientation } from "./exif.js";
import { refuse } from "./refusal.js";

const SOI = 0xd8;
const EOI = 0xd9;
const SOS = 0xda;
const DQT = 0xdb;
const DRI = 0xdd;
const DHT = 0xc4;
const APP0 = 0xe0;
const APP1 = 0xe1;
const APP2 = 0xe2;
const APP14 = 0xee;

const JFIF = Buffer.from("JFIF\0", "latin1");
const EXIF = Buffer.from("Exif\0\0", "latin1");
const ICC = Buffer.from("ICC_PROFILE\0", "latin1");
const ADOBE = Buffer.from("Adobe", "latin1");

const startsWith = (b: Buffer, p: Buffer) => b.length >= p.length && b.subarray(0, p.length).equals(p);

function segment(marker: number, body: Buffer): Buffer {
  const head = Buffer.from([0xff, marker, 0, 0]);
  head.writeUInt16BE(body.length + 2, 2);
  return Buffer.concat([head, body]);
}

/** DQT: one or more tables of 1 + 64 or 1 + 128 bytes that use the length exactly. */
function checkDqt(b: Buffer): void {
  let i = 0;
  if (b.length === 0) throw refuse.unreadable();
  while (i < b.length) {
    const pq = b[i] >> 4;
    const tq = b[i] & 15;
    if (pq > 1 || tq > 3) throw refuse.unreadable();
    i += 1 + (pq === 0 ? 64 : 128);
  }
  if (i !== b.length) throw refuse.unreadable();
}

/** DHT: one or more tables (class and id, 16 counts, at most 256 values) that use the length exactly. */
function checkDht(b: Buffer): void {
  let i = 0;
  if (b.length === 0) throw refuse.unreadable();
  while (i < b.length) {
    if (i + 17 > b.length) throw refuse.unreadable();
    const tc = b[i] >> 4;
    const th = b[i] & 15;
    if (tc > 1 || th > 3) throw refuse.unreadable();
    let n = 0;
    for (let k = 1; k <= 16; k++) n += b[i + k];
    if (n > 256) throw refuse.unreadable();
    i += 17 + n;
  }
  if (i !== b.length) throw refuse.unreadable();
}

/** SOF0/1/2 body: 8-bit, 1 to 4 components, every one with sampling 1 to 4 and a table 0 to 3. */
function readSof(b: Buffer, maxSide: number): { width: number; height: number } {
  if (b.length < 6) throw refuse.unreadable();
  const precision = b[0];
  const height = b.readUInt16BE(1);
  const width = b.readUInt16BE(3);
  const nf = b[5];
  if (precision !== 8 || nf < 1 || nf > 4 || b.length !== 6 + 3 * nf) throw refuse.unreadable();
  if (width === 0 || height === 0) throw refuse.unreadable(); // height 0 means a DNL marker later: refused
  if (width > maxSide || height > maxSide) throw refuse.tooBig(width, height);
  for (let c = 0; c < nf; c++) {
    const hv = b[6 + 3 * c + 1];
    const h = hv >> 4;
    const v = hv & 15;
    if (h < 1 || h > 4 || v < 1 || v > 4 || b[6 + 3 * c + 2] > 3) throw refuse.unreadable();
  }
  return { width, height };
}

/** SOS header: 1 to 4 components, length exact. */
function checkSos(b: Buffer): void {
  if (b.length < 1) throw refuse.unreadable();
  const ns = b[0];
  if (ns < 1 || ns > 4 || b.length !== 4 + 2 * ns) throw refuse.unreadable();
}

/**
 * Copy entropy-coded data up to (not including) the 0xFF of the next real marker, leaving the reader on that 0xFF.
 * Kept: data bytes, stuffed FF 00, restart markers FF D0 to FF D7. Dropped: fill bytes (an FF followed by FF).
 */
async function copyScan(r: ByteReader, w: ByteWriter): Promise<void> {
  for (;;) {
    const v = await r.view(2); // a scan with no end marker runs off the file: refused
    let from = 0;
    let i = 0;
    for (; i < v.length; i++) {
      if (v[i] !== 0xff) continue;
      if (i + 1 >= v.length) break; // the FF is the last byte here: refill from it
      const nx = v[i + 1];
      if (nx === 0x00 || (nx >= 0xd0 && nx <= 0xd7)) {
        i++;
        continue;
      }
      if (nx === 0xff) {
        await w.write(v.subarray(from, i));
        from = i + 1; // drop this fill byte, look at the next FF
        continue;
      }
      await w.write(v.subarray(from, i));
      r.advance(i);
      return;
    }
    await w.write(v.subarray(from, i));
    r.advance(i);
  }
}

/**
 * Walk a JPEG from `r` (positioned at 0) into `w`. Returns the frame's dimensions. Throws only FileRefusal (or an
 * I/O error from the file system itself).
 */
export async function walkJpeg(r: ByteReader, w: ByteWriter, maxSide: number): Promise<{ width: number; height: number }> {
  if ((await r.u8()) !== 0xff || (await r.u8()) !== SOI) throw refuse.unreadable();
  await w.write(Buffer.from([0xff, SOI]));
  let frame: { width: number; height: number } | null = null;
  let scans = 0;
  let keptJfif = false;

  for (;;) {
    if ((await r.u8()) !== 0xff) throw refuse.unreadable(); // bytes between segments
    let m = await r.u8();
    while (m === 0xff) m = await r.u8(); // fill bytes before a marker
    if (m === EOI) {
      if (!frame || scans === 0) throw refuse.unreadable();
      await w.write(Buffer.from([0xff, EOI]));
      return frame; // anything after EOI is never read
    }
    // No length: 00 (not a marker), TEM, RSTn outside a scan, a second SOI. Reserved 02 to BF. All refused.
    if (m < 0xc0 || (m >= 0xd0 && m <= 0xd8)) throw refuse.unreadable();
    const len = await r.u16();
    if (len < 2) throw refuse.unreadable();
    const n = len - 2;

    if (m === 0xc0 || m === 0xc1 || m === 0xc2) {
      if (frame) throw refuse.unreadable(); // exactly one frame
      const body = await r.take(n);
      frame = readSof(body, maxSide);
      await w.write(segment(m, body));
    } else if ((m >= 0xc3 && m <= 0xcf) && m !== DHT && m !== 0xc8 && m !== 0xcc) {
      throw refuse.unreadable(); // lossless, hierarchical, arithmetic frames: not taken
    } else if (m === DHT) {
      const body = await r.take(n);
      checkDht(body);
      await w.write(segment(m, body));
    } else if (m === DQT) {
      const body = await r.take(n);
      checkDqt(body);
      await w.write(segment(m, body));
    } else if (m === DRI) {
      if (n !== 2) throw refuse.unreadable();
      await w.write(segment(m, await r.take(n)));
    } else if (m === SOS) {
      if (!frame) throw refuse.unreadable();
      const body = await r.take(n);
      checkSos(body);
      await w.write(segment(m, body));
      await copyScan(r, w);
      scans++;
    } else if (m === APP0) {
      const body = await r.take(n);
      if (!keptJfif && n >= 14 && startsWith(body, JFIF)) {
        // Version, units and density only; the thumbnail size is written as 0 x 0 and its pixels are not copied.
        const jfif = Buffer.alloc(14);
        body.copy(jfif, 0, 0, 12);
        await w.write(segment(APP0, jfif));
        keptJfif = true;
      }
    } else if (m === APP1) {
      const body = await r.take(n);
      if (startsWith(body, EXIF)) checkOrientation(body.subarray(EXIF.length));
      // dropped either way
    } else if (m === APP2) {
      const body = await r.take(n);
      if (startsWith(body, ICC)) await w.write(segment(m, body));
    } else if (m === APP14) {
      const body = await r.take(n);
      if (startsWith(body, ADOBE)) {
        if (n !== 12) throw refuse.unreadable(); // the Adobe segment is always 12 bytes; more could hide anything
        await w.write(segment(m, body));
      }
    } else {
      // APP3 to APP13, APP15, COM, JPG0 to JPG13, DNL, DHP, EXP, DAC, JPG (C8): dropped unread.
      await r.stream(n, () => {});
    }
  }
}
