// What: reads the EXIF orientation (tag 0x0112 in IFD0) out of a TIFF block: a JPEG APP1 after "Exif\0\0", or a PNG
// eXIf chunk's whole data. Only IFD0 is read; nothing is kept.
// Why: UPLOADS-SPEC F1b refuses an orientation of 2 to 8. The walkers drop the EXIF block, after which a browser would
// draw the picture as stored (on its side), so the person is told to rotate it instead (F1f's web path does it).
// How to tell it works: walk.test.ts "orientation 6" (JPEG and PNG), "orientation 1 is kept out but accepted", and
// the broken-EXIF cases; the fuzz loop flips bytes inside the EXIF of the camera-style fixture.
// Stale when: browsers start honouring XMP tiff:Orientation (they read only EXIF today), or a later slice keeps EXIF.
import { refuse } from "./refusal.js";

const ORIENTATION_TAG = 0x0112;
const TYPE_SHORT = 3;

/**
 * Throws the sideways refusal for 2 to 8 and the unreadable refusal for a TIFF block it can't walk or an orientation
 * entry it doesn't understand (wrong type, wrong count, 0 or above 8). A block without the tag is fine.
 */
export function checkOrientation(tiff: Buffer): void {
  if (tiff.length < 8) throw refuse.unreadable();
  const order = tiff.toString("latin1", 0, 2);
  let le: boolean;
  if (order === "II") le = true;
  else if (order === "MM") le = false;
  else throw refuse.unreadable();
  const u16 = (o: number) => (le ? tiff.readUInt16LE(o) : tiff.readUInt16BE(o));
  const u32 = (o: number) => (le ? tiff.readUInt32LE(o) : tiff.readUInt32BE(o));
  if (u16(2) !== 42) throw refuse.unreadable();
  const ifd = u32(4);
  if (ifd < 8 || ifd > tiff.length - 2) throw refuse.unreadable();
  const count = u16(ifd);
  if (ifd + 2 + count * 12 > tiff.length) throw refuse.unreadable();
  for (let i = 0; i < count; i++) {
    const e = ifd + 2 + i * 12;
    if (u16(e) !== ORIENTATION_TAG) continue;
    if (u16(e + 2) !== TYPE_SHORT || u32(e + 4) !== 1) throw refuse.unreadable();
    const v = u16(e + 8);
    if (v === 1) continue; // keep looking: a second orientation entry is checked too
    if (v >= 2 && v <= 8) throw refuse.sideways();
    throw refuse.unreadable();
  }
}
