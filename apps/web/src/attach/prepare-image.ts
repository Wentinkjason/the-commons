// What: turns a picked picture into what is sent (UPLOADS-SPEC F1f "Preparing a picture"): a PNG of at most 2 MiB and
// 2560 px goes untouched; a GIF is refused with its sentence (F1i changes this); everything else (every JPEG, every
// WebP, big PNGs, HEIC where the phone hands one over) is decoded SMALL and exported from a canvas. The small decode is
// createImageBitmap(file, {imageOrientation: "from-image", resizeWidth, resizeHeight, resizeQuality: "high"}) with both
// sizes from the header (image-size.ts) for a long edge of at most 2560; if the header can't be read or that call
// throws, an <img> on an object URL is drawn instead. A result still over 2560 is scaled once more when drawn. Export:
// JPEG 0.85 for a JPEG (or unknown) source, PNG for a PNG or WebP source when under 4 MiB, else JPEG on white; the
// blob's REAL type is read from its bytes afterwards. A thumbnail rides along: long edge 480, JPEG 0.7, at most 96 KiB.
// Why: a 48-megapixel photo decoded at full size is about 190 MB of pixels (a phone tab dies); the canvas copy also
// sheds EXIF (GPS) before a byte leaves the device, and the server never decodes a pixel (rule 5).
// How it works: every browser call is behind PrepareEnv, so the branches are unit-tested in node with a fake;
// browserPrepareEnv() is the real one (not run by any test here: the browser check in part 2 runs it).
// How to tell it works: attach/prepare-image.test.ts. What makes it stale: F1i (GIF and WebP stored as they are), the
// spec's numbers, a browser that orients AFTER resizing (UNVERIFIED: the resize sizes are given as the picture is shown).
import { FILES_SENTENCES, FILE_LIMITS } from "@commons/shared";
import { HEADER_BYTES, PICTURE_LONG_EDGE, fitLongEdge, readImageSize, shownSize, sniffImageType } from "./image-size";
import { CANT_OPEN, GIF_SENTENCE, preparedProblem } from "./attach-rules";

const MiB = 1024 * 1024;
/** A PNG at or under this many bytes (and 2560 px) is sent as it is. */
export const UNTOUCHED_PNG_BYTES = 2 * MiB;
/** A canvas PNG at or over this is exported again as JPEG on white. */
export const PNG_EXPORT_MAX = 4 * MiB;
export const JPEG_QUALITY = 0.85;
export const THUMB_QUALITY = 0.7;
/** Second try when the first thumbnail is over thumbBytes; past that the picture goes without one (the API allows it). */
export const THUMB_QUALITY_LOW = 0.5;

export interface SmallDecode { imageOrientation: "from-image"; resizeWidth: number; resizeHeight: number; resizeQuality: "high" }
/** Something drawable with its size (an ImageBitmap, an <img>). */
export interface Decoded { width: number; height: number; close?(): void }
export type ExportType = "image/jpeg" | "image/png";

export interface PrepareEnv {
  /** The first `n` bytes of the file. */
  head(file: Blob, n: number): Promise<Uint8Array>;
  /** createImageBitmap(file, opts). */
  decode(file: Blob, opts: SmallDecode): Promise<Decoded>;
  /** An <img> on an object URL of the file, loaded. */
  decodeImg(file: Blob): Promise<Decoded>;
  /** Draw `src` on a w x h canvas (white under it for JPEG) and export it; null when the canvas gives nothing. */
  render(src: Decoded, w: number, h: number, type: ExportType, quality?: number): Promise<Blob | null>;
}

export interface PreparedThumb { blob: Blob; width: number; height: number }
export type Prepared =
  | { ok: true; blob: Blob; type: "jpeg" | "png"; width: number; height: number; untouched: boolean; thumb?: PreparedThumb }
  | { ok: false; sentence: string };

const refuse = (sentence: string): Prepared => ({ ok: false, sentence });
const small = (w: number, h: number): SmallDecode => ({ imageOrientation: "from-image", resizeWidth: w, resizeHeight: h, resizeQuality: "high" });

async function realType(env: PrepareEnv, blob: Blob): Promise<"jpeg" | "png" | null> {
  const t = sniffImageType(await env.head(blob, 16));
  return t === "jpeg" || t === "png" ? t : null;
}

async function makeThumb(env: PrepareEnv, src: Decoded): Promise<PreparedThumb | undefined> {
  const { width, height } = fitLongEdge(src.width, src.height, FILE_LIMITS.thumbSide);
  for (const q of [THUMB_QUALITY, THUMB_QUALITY_LOW]) {
    try {
      const blob = await env.render(src, width, height, "image/jpeg", q);
      if (!blob || blob.size > FILE_LIMITS.thumbBytes) continue;
      if ((await realType(env, blob)) === null) return undefined;
      return { blob, width, height };
    } catch { return undefined; }
  }
  return undefined;
}

/**
 * Prepare one picked file. `redraw`: the API refused the untouched file as "stored turned on its side", so this time it
 * goes through the canvas (which applies the turn) whatever it is; shouldRedraw says when.
 */
export async function prepareImage(file: Blob, env: PrepareEnv, opts: { redraw?: boolean } = {}): Promise<Prepared> {
  let head: Uint8Array;
  try { head = await env.head(file, HEADER_BYTES); } catch { return refuse(CANT_OPEN); }
  const header = readImageSize(head);
  const type = header?.type ?? sniffImageType(head);
  if (type === "gif") return refuse(GIF_SENTENCE);

  // A small PNG goes as it is (its thumbnail is still drawn small).
  if (!opts.redraw && header?.type === "png" && file.size <= UNTOUCHED_PNG_BYTES && Math.max(header.width, header.height) <= PICTURE_LONG_EDGE) {
    let thumb: PreparedThumb | undefined;
    try {
      const t = fitLongEdge(header.width, header.height, FILE_LIMITS.thumbSide);
      const src = await env.decode(file, small(t.width, t.height));
      try { thumb = await makeThumb(env, src); } finally { src.close?.(); }
    } catch { thumb = undefined; }
    return { ok: true, blob: file, type: "png", width: header.width, height: header.height, untouched: true, ...(thumb ? { thumb } : {}) };
  }

  // Decode small; else the <img> fallback; else the browser can't open it.
  let src: Decoded | undefined;
  if (header) {
    const shown = shownSize(header);
    const target = fitLongEdge(shown.width, shown.height, PICTURE_LONG_EDGE);
    try { src = await env.decode(file, small(target.width, target.height)); } catch { src = undefined; }
  }
  if (!src) {
    try { src = await env.decodeImg(file); } catch { return refuse(CANT_OPEN); }
  }
  try {
    if (!(src.width > 0 && src.height > 0)) return refuse(CANT_OPEN);
    // Drawn at the fitted size: a decode that came back bigger than asked (or the full-size <img>) is scaled once more.
    const { width, height } = fitLongEdge(src.width, src.height, PICTURE_LONG_EDGE);
    const wantPng = type === "png" || type === "webp";
    let blob: Blob | null = null;
    try {
      if (wantPng) {
        blob = await env.render(src, width, height, "image/png");
        if (blob && blob.size >= PNG_EXPORT_MAX) blob = null;
      }
      if (!blob) blob = await env.render(src, width, height, "image/jpeg", JPEG_QUALITY);
    } catch { blob = null; }
    if (!blob) return refuse(CANT_OPEN);
    // The canvas may hand back another type than asked (an engine without a JPEG encoder gives PNG): the bytes decide.
    const real = await realType(env, blob);
    if (!real) return refuse(CANT_OPEN);
    const tooBig = preparedProblem(blob.size);
    if (tooBig) return refuse(tooBig);
    const thumb = await makeThumb(env, src);
    return { ok: true, blob, type: real, width, height, untouched: false, ...(thumb ? { thumb } : {}) };
  } finally {
    src.close?.();
  }
}

/** The API refused an untouched picture as turned on its side: redraw it through the canvas once, and only once. */
export const shouldRedraw = (p: Prepared, refusal: string, redrawnAlready: boolean): boolean =>
  p.ok && p.untouched && !redrawnAlready && refusal === FILES_SENTENCES.sideways;

// ---------------------------------------------------------------- the browser's own

/** The real PrepareEnv (createImageBitmap, <img>, a canvas). Not run in node: the browser check runs it. */
export function browserPrepareEnv(): PrepareEnv {
  return {
    async head(file, n) { return new Uint8Array(await file.slice(0, n).arrayBuffer()); },
    async decode(file, opts) {
      if (typeof createImageBitmap !== "function") throw new Error("no createImageBitmap");
      return createImageBitmap(file, opts);
    },
    decodeImg(file) {
      return new Promise((resolve, reject) => {
        const url = URL.createObjectURL(file);
        const img = new Image();
        img.decoding = "async";
        img.onload = () => resolve({ width: img.naturalWidth, height: img.naturalHeight, close: () => URL.revokeObjectURL(url), img } as Decoded);
        img.onerror = () => { URL.revokeObjectURL(url); reject(new Error("img failed")); };
        img.src = url;
      });
    },
    async render(src, w, h, type, quality) {
      const drawable = ((src as { img?: HTMLImageElement }).img ?? src) as CanvasImageSource;
      if (typeof OffscreenCanvas !== "undefined") {
        const c = new OffscreenCanvas(w, h);
        const g = c.getContext("2d");
        if (!g) return null;
        if (type === "image/jpeg") { g.fillStyle = "#fff"; g.fillRect(0, 0, w, h); }
        g.drawImage(drawable, 0, 0, w, h);
        return c.convertToBlob({ type, quality });
      }
      const c = document.createElement("canvas");
      c.width = w; c.height = h;
      const g = c.getContext("2d");
      if (!g) return null;
      if (type === "image/jpeg") { g.fillStyle = "#fff"; g.fillRect(0, 0, w, h); }
      g.drawImage(drawable, 0, 0, w, h);
      return new Promise<Blob | null>((r) => c.toBlob(r, type, quality));
    },
  };
}
