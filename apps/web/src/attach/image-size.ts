// What: a picture's type, width and height read from the first bytes of the file itself (UPLOADS-SPEC F1f "Preparing a
// picture"): JPEG (the first SOF marker, and the EXIF orientation from APP1), PNG (IHDR), WebP (VP8, VP8L, VP8X) and GIF
// (the logical screen, only so the GIF sentence can be said). Pure: bytes in, numbers out; nothing is decoded. Also the
// one resize rule every path shares: fitLongEdge (a long edge of at most 2560 for a picture, 480 for a thumbnail).
// Why: prepare-image.ts asks createImageBitmap for a SMALL decode (resizeWidth, resizeHeight) so a 48-megapixel photo is
// never held at full size (about 190 MB of pixels); both sizes have to be known before the decode, so they come from
// the header. The claimed type (File.type) and the name are never trusted, as on the API (rule 4).
// How to tell it works: attach/image-size.test.ts (each format, a truncated header, orientation, the long-edge math).
// What makes it stale: F1i or a later slice taking another format (AVIF, HEIC headers: today those fall to the <img>
// path in prepare-image.ts), the 2560 / 480 numbers changing in the spec.

export type ImageType = "jpeg" | "png" | "webp" | "gif";

export interface ImageHeader {
  type: ImageType;
  /** As stored (before any EXIF turn). */
  width: number;
  height: number;
  /** EXIF orientation 1-8 (JPEG APP1 only; 1 when absent or unreadable). 5-8 mean the picture is shown turned a quarter. */
  orientation: number;
}

/** The picture's long edge in the composer (UPLOADS-SPEC F1f): bigger is shrunk to this. */
export const PICTURE_LONG_EDGE = 2560;
/** How many bytes from the start of a file prepare-image.ts reads to find the header (EXIF and ICC blocks come first). */
export const HEADER_BYTES = 512 * 1024;

const u16be = (b: Uint8Array, i: number) => (b[i] << 8) | b[i + 1];
const u16le = (b: Uint8Array, i: number) => b[i] | (b[i + 1] << 8);
const u24le = (b: Uint8Array, i: number) => b[i] | (b[i + 1] << 8) | (b[i + 2] << 16);
const u32be = (b: Uint8Array, i: number) => ((b[i] << 24) >>> 0) + ((b[i + 1] << 16) | (b[i + 2] << 8) | b[i + 3]);
const ascii = (b: Uint8Array, i: number, n: number) => (i + n <= b.length ? String.fromCharCode(...b.subarray(i, i + n)) : "");

/** The type from the magic bytes at offset 0 alone (the same four the API's sniff knows), or null. */
export function sniffImageType(b: Uint8Array): ImageType | null {
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "jpeg";
  if (b.length >= 8 && b[0] === 0x89 && ascii(b, 1, 3) === "PNG" && b[4] === 0x0d && b[5] === 0x0a && b[6] === 0x1a && b[7] === 0x0a) return "png";
  if (ascii(b, 0, 6) === "GIF87a" || ascii(b, 0, 6) === "GIF89a") return "gif";
  if (ascii(b, 0, 4) === "RIFF" && ascii(b, 8, 4) === "WEBP") return "webp";
  return null;
}

/** The type and size from the header, or null when the type is unknown or the header is cut short or doesn't add up. */
export function readImageSize(b: Uint8Array): ImageHeader | null {
  const type = sniffImageType(b);
  let r: Omit<ImageHeader, "type"> | null = null;
  if (type === "jpeg") r = readJpeg(b);
  else if (type === "png") r = b.length >= 24 && ascii(b, 12, 4) === "IHDR" ? { width: u32be(b, 16), height: u32be(b, 20), orientation: 1 } : null;
  else if (type === "gif") r = b.length >= 10 ? { width: u16le(b, 6), height: u16le(b, 8), orientation: 1 } : null;
  else if (type === "webp") r = readWebp(b);
  if (!type || !r || !(r.width > 0) || !(r.height > 0)) return null;
  return { type, ...r };
}

function readWebp(b: Uint8Array): Omit<ImageHeader, "type"> | null {
  const chunk = ascii(b, 12, 4);
  if (chunk === "VP8 ") {
    // Key frame start code 9D 01 2A at 23, then 14-bit width and height.
    if (b.length < 30 || b[23] !== 0x9d || b[24] !== 0x01 || b[25] !== 0x2a) return null;
    return { width: u16le(b, 26) & 0x3fff, height: u16le(b, 28) & 0x3fff, orientation: 1 };
  }
  if (chunk === "VP8L") {
    if (b.length < 25 || b[20] !== 0x2f) return null;
    const bits = (b[21] | (b[22] << 8) | (b[23] << 16) | (b[24] << 24)) >>> 0;
    return { width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1, orientation: 1 };
  }
  if (chunk === "VP8X") {
    if (b.length < 30) return null;
    return { width: u24le(b, 24) + 1, height: u24le(b, 27) + 1, orientation: 1 };
  }
  return null;
}

/** SOFn markers that carry a frame's size (every C0-CF but DHT C4, JPG C8 and DAC CC). */
const isSof = (m: number) => m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc;

function readJpeg(b: Uint8Array): Omit<ImageHeader, "type"> | null {
  let i = 2;
  let orientation = 1;
  while (i + 4 <= b.length) {
    if (b[i] !== 0xff) return null;
    const m = b[i + 1];
    if (m === 0xff) { i += 1; continue; } // fill byte
    if (m === 0xd8 || m === 0x01 || (m >= 0xd0 && m <= 0xd7)) { i += 2; continue; } // no length
    if (m === 0xd9 || m === 0xda) return null; // the end, or scan data, before any frame header
    const len = u16be(b, i + 2);
    if (len < 2) return null;
    if (isSof(m)) {
      if (i + 9 > b.length) return null;
      return { height: u16be(b, i + 5), width: u16be(b, i + 7), orientation };
    }
    if (m === 0xe1 && orientation === 1) orientation = exifOrientation(b, i + 4, Math.min(b.length, i + 2 + len));
    i += 2 + len;
  }
  return null;
}

/** EXIF orientation from an APP1 body starting at `s` (up to `end`), or 1. */
function exifOrientation(b: Uint8Array, s: number, end: number): number {
  if (ascii(b, s, 6) !== "Exif\0\0") return 1;
  const t = s + 6;
  if (t + 8 > end) return 1;
  const le = ascii(b, t, 2) === "II";
  if (!le && ascii(b, t, 2) !== "MM") return 1;
  const r16 = (i: number) => (le ? u16le(b, i) : u16be(b, i));
  const r32 = (i: number) => (le ? ((b[i] | (b[i + 1] << 8) | (b[i + 2] << 16)) + b[i + 3] * 0x1000000) : u32be(b, i));
  const ifd = t + r32(t + 4);
  if (ifd + 2 > end) return 1;
  const n = r16(ifd);
  for (let k = 0; k < n; k++) {
    const e = ifd + 2 + k * 12;
    if (e + 12 > end) return 1;
    if (r16(e) === 0x0112) {
      const v = r16(e + 8);
      return v >= 1 && v <= 8 ? v : 1;
    }
  }
  return 1;
}

/** Width and height as the picture is SHOWN (EXIF 5-8 turn it a quarter, so the two swap). */
export function shownSize(h: Pick<ImageHeader, "width" | "height" | "orientation">): { width: number; height: number } {
  return h.orientation >= 5 ? { width: h.height, height: h.width } : { width: h.width, height: h.height };
}

/**
 * The size that keeps the aspect and puts the long edge at no more than `max` (never upscaled; each side at least 1).
 * 6000 x 8000 at 2560 → 1920 x 2560; 2560 x 100 stays.
 */
export function fitLongEdge(width: number, height: number, max: number): { width: number; height: number } {
  const long = Math.max(width, height);
  if (long <= max) return { width, height };
  const k = max / long;
  return { width: Math.max(1, Math.round(width * k)), height: Math.max(1, Math.round(height * k)) };
}
