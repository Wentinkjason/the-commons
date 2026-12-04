// What: prepare-image.ts's branches against a fake PrepareEnv: the untouched small PNG, the GIF sentence, the small
// decode and its exact options (sizes from the header, turned for EXIF 6), the <img> fallback when the header can't be
// read or createImageBitmap throws, the second scaling, each export type (JPEG for JPEG, PNG for PNG and WebP, JPEG on
// white for a big PNG), the real-type check after export, the 10 MB check, the thumbnail and the redraw-once rule.
// Why: these run on phones nobody here holds; the branches are proven here and the pixels in the browser check.
// How to tell it works: `npm test -w apps/web`. What makes it stale: prepare-image.ts's rules changing.
import { describe, expect, it } from "vitest";
import { FILES_SENTENCES } from "@commons/shared";
import { prepareImage, shouldRedraw, type Decoded, type ExportType, type PrepareEnv, type SmallDecode } from "./prepare-image";
import { CANT_OPEN, GIF_SENTENCE } from "./attach-rules";

const MiB = 1024 * 1024;
const be16 = (n: number) => [(n >> 8) & 255, n & 255];
const be32 = (n: number) => [(n >>> 24) & 255, (n >> 16) & 255, (n >> 8) & 255, n & 255];
const JPEG_MAGIC = [0xff, 0xd8, 0xff];
const PNG_MAGIC = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

function jpegFile(w: number, h: number, orientation = 1, pad = 0): Blob {
  const tiff = [0x4d, 0x4d, 0, 42, ...be32(8), ...be16(1), ...be16(0x0112), ...be16(3), ...be32(1), ...be16(orientation), 0, 0, ...be32(0)];
  const app1Body = [0x45, 0x78, 0x69, 0x66, 0, 0, ...tiff];
  const sof = [0xff, 0xc0, ...be16(11), 8, ...be16(h), ...be16(w), 1, 1, 0x11, 0];
  return new Blob([new Uint8Array([...JPEG_MAGIC.slice(0, 2), 0xff, 0xe1, ...be16(app1Body.length + 2), ...app1Body, ...sof, 0xff, 0xd9]), new Uint8Array(pad)]);
}
const pngFile = (w: number, h: number, pad = 0) =>
  new Blob([new Uint8Array([...PNG_MAGIC, ...be32(13), 0x49, 0x48, 0x44, 0x52, ...be32(w), ...be32(h), 8, 6, 0, 0, 0, 0, 0, 0, 0]), new Uint8Array(pad)]);
const webpFile = (w: number, h: number) => {
  const s = (x: string) => [...x].map((c) => c.charCodeAt(0));
  return new Blob([new Uint8Array([...s("RIFF"), 0, 0, 0, 0, ...s("WEBP"), ...s("VP8X"), 10, 0, 0, 0, 0, 0, 0, 0, (w - 1) & 255, ((w - 1) >> 8) & 255, 0, (h - 1) & 255, ((h - 1) >> 8) & 255, 0])]);
};
const gifFile = () => new Blob([new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 10, 0, 10, 0, 0, 0, 0])]);
const heicFile = () => new Blob([new Uint8Array([0, 0, 0, 0x18, 0x66, 0x74, 0x79, 0x70, 0x68, 0x65, 0x69, 0x63, 0, 0, 0, 0])]);

interface Call { w: number; h: number; type: ExportType; quality?: number }
interface FakeOpts {
  decodeThrows?: boolean;
  imgThrows?: boolean;
  /** What createImageBitmap hands back (default: what it was asked for). */
  decodedSize?: (o: SmallDecode) => { width: number; height: number };
  imgSize?: { width: number; height: number };
  /** Bytes of each export, by type (default 200 KB) and the magic it carries (default the type asked). */
  exportBytes?: (c: Call) => number;
  exportMagic?: (c: Call) => number[];
}
function fakeEnv(o: FakeOpts = {}) {
  const decodes: SmallDecode[] = [];
  const renders: Call[] = [];
  let imgs = 0;
  let closed = 0;
  const env: PrepareEnv = {
    async head(file, n) { return new Uint8Array(await file.slice(0, n).arrayBuffer()); },
    async decode(_file, opts) {
      decodes.push(opts);
      if (o.decodeThrows) throw new Error("createImageBitmap failed");
      const s = o.decodedSize?.(opts) ?? { width: opts.resizeWidth, height: opts.resizeHeight };
      return { ...s, close: () => { closed++; } };
    },
    async decodeImg() {
      imgs++;
      if (o.imgThrows) throw new Error("img failed");
      return { ...(o.imgSize ?? { width: 4000, height: 3000 }), close: () => { closed++; } } as Decoded;
    },
    async render(_src, w, h, type, quality) {
      const c = { w, h, type, ...(quality !== undefined ? { quality } : {}) };
      renders.push(c);
      const magic = o.exportMagic?.(c) ?? (type === "image/png" ? PNG_MAGIC : JPEG_MAGIC);
      const n = o.exportBytes?.(c) ?? (w <= 480 && h <= 480 ? 20_000 : 200_000);
      return new Blob([new Uint8Array(magic), new Uint8Array(Math.max(0, n - magic.length))]);
    },
  };
  return { env, decodes, renders, imgs: () => imgs, closed: () => closed };
}

describe("prepare-image: what goes untouched and what is refused", () => {
  it("a PNG of at most 2 MiB and 2560 px goes untouched, with a small thumbnail", async () => {
    const f = fakeEnv();
    const file = pngFile(1200, 800, 1000);
    const p = await prepareImage(file, f.env);
    expect(p.ok && p.untouched).toBe(true);
    if (!p.ok) return;
    expect(p.blob).toBe(file);
    expect(p).toMatchObject({ type: "png", width: 1200, height: 800 });
    expect(f.decodes).toEqual([{ imageOrientation: "from-image", resizeWidth: 480, resizeHeight: 320, resizeQuality: "high" }]);
    expect(p.thumb).toMatchObject({ width: 480, height: 320 });
    expect(f.renders).toEqual([{ w: 480, h: 320, type: "image/jpeg", quality: 0.7 }]);
  });
  it("a PNG over 2 MiB, or over 2560 px, goes through the canvas", async () => {
    for (const file of [pngFile(1200, 800, 2 * MiB), pngFile(3000, 1000)]) {
      const p = await prepareImage(file, fakeEnv().env);
      expect(p.ok && !p.untouched).toBe(true);
    }
  });
  it("a GIF gets the animated sentence and nothing is decoded", async () => {
    const f = fakeEnv();
    expect(await prepareImage(gifFile(), f.env)).toEqual({ ok: false, sentence: GIF_SENTENCE });
    expect(f.decodes.length + f.renders.length + f.imgs()).toBe(0);
  });
});

describe("prepare-image: the small decode", () => {
  it("a 48-megapixel JPEG is decoded at 2560 on its long edge, never at full size, and exported JPEG 0.85", async () => {
    const f = fakeEnv();
    const p = await prepareImage(jpegFile(8000, 6000), f.env);
    expect(f.decodes[0]).toEqual({ imageOrientation: "from-image", resizeWidth: 2560, resizeHeight: 1920, resizeQuality: "high" });
    expect(f.imgs()).toBe(0);
    expect(f.renders[0]).toEqual({ w: 2560, h: 1920, type: "image/jpeg", quality: 0.85 });
    expect(f.renders[1]).toEqual({ w: 480, h: 360, type: "image/jpeg", quality: 0.7 });
    expect(p).toMatchObject({ ok: true, type: "jpeg", width: 2560, height: 1920, untouched: false, thumb: { width: 480, height: 360 } });
    expect(f.closed()).toBe(1);
  });
  it("EXIF 6 (a phone held upright): the sizes asked for are the picture as shown", async () => {
    const f = fakeEnv();
    await prepareImage(jpegFile(8000, 6000, 6), f.env);
    expect(f.decodes[0]).toMatchObject({ resizeWidth: 1920, resizeHeight: 2560 });
  });
  it("a small JPEG is still drawn (its EXIF goes) at its own size", async () => {
    const f = fakeEnv();
    const p = await prepareImage(jpegFile(800, 600), f.env);
    expect(f.decodes[0]).toMatchObject({ resizeWidth: 800, resizeHeight: 600 });
    expect(p).toMatchObject({ ok: true, width: 800, height: 600, untouched: false });
  });
  it("a decode that comes back bigger than asked is scaled once more when drawn", async () => {
    const f = fakeEnv({ decodedSize: () => ({ width: 8000, height: 6000 }) });
    const p = await prepareImage(jpegFile(8000, 6000), f.env);
    expect(f.renders[0]).toMatchObject({ w: 2560, h: 1920 });
    expect(p).toMatchObject({ ok: true, width: 2560, height: 1920 });
  });
});

describe("prepare-image: the <img> fallback", () => {
  it("when createImageBitmap throws, an <img> is drawn at the fitted size", async () => {
    const f = fakeEnv({ decodeThrows: true, imgSize: { width: 4032, height: 3024 } });
    const p = await prepareImage(jpegFile(4032, 3024), f.env);
    expect(f.decodes.length).toBe(1);
    expect(f.imgs()).toBe(1);
    expect(f.renders[0]).toMatchObject({ w: 2560, h: 1920, type: "image/jpeg" });
    expect(p).toMatchObject({ ok: true, type: "jpeg", width: 2560, height: 1920 });
  });
  it("when the header can't be read (HEIC), createImageBitmap is not asked and the <img> path runs", async () => {
    const f = fakeEnv({ imgSize: { width: 3024, height: 4032 } });
    const p = await prepareImage(heicFile(), f.env);
    expect(f.decodes.length).toBe(0);
    expect(f.imgs()).toBe(1);
    expect(p).toMatchObject({ ok: true, type: "jpeg", width: 1920, height: 2560 });
  });
  it("when both paths fail: the browser can't open it", async () => {
    expect(await prepareImage(jpegFile(100, 100), fakeEnv({ decodeThrows: true, imgThrows: true }).env)).toEqual({ ok: false, sentence: CANT_OPEN });
    expect(await prepareImage(heicFile(), fakeEnv({ imgThrows: true }).env)).toEqual({ ok: false, sentence: CANT_OPEN });
  });
});

describe("prepare-image: the export", () => {
  it("a WebP is exported as PNG when under 4 MiB", async () => {
    const f = fakeEnv();
    const p = await prepareImage(webpFile(1000, 500), f.env);
    expect(f.renders[0]).toEqual({ w: 1000, h: 500, type: "image/png" });
    expect(p).toMatchObject({ ok: true, type: "png" });
  });
  it("a big PNG whose canvas PNG is 4 MiB or more goes as JPEG (on white)", async () => {
    const f = fakeEnv({ exportBytes: (c) => (c.type === "image/png" ? 5 * MiB : c.w > 480 ? 900_000 : 20_000) });
    const p = await prepareImage(pngFile(4000, 3000, 3 * MiB), f.env);
    expect(f.renders.map((r) => r.type)).toEqual(["image/png", "image/jpeg", "image/jpeg"]);
    expect(p).toMatchObject({ ok: true, type: "jpeg", width: 2560, height: 1920 });
  });
  it("the blob's real type is read from its bytes: asked for JPEG, given PNG, it is a PNG", async () => {
    const p = await prepareImage(jpegFile(800, 600), fakeEnv({ exportMagic: () => PNG_MAGIC }).env);
    expect(p).toMatchObject({ ok: true, type: "png" });
  });
  it("an export whose bytes are neither JPEG nor PNG is refused", async () => {
    const p = await prepareImage(jpegFile(800, 600), fakeEnv({ exportMagic: () => [0x52, 0x49, 0x46, 0x46] }).env);
    expect(p).toEqual({ ok: false, sentence: CANT_OPEN });
  });
  it("a prepared picture over 10 MB gets the API's size sentence before a byte is sent", async () => {
    const p = await prepareImage(jpegFile(2000, 2000), fakeEnv({ exportBytes: (c) => (c.w > 480 ? 11 * MiB : 10_000) }).env);
    expect(p).toEqual({ ok: false, sentence: "Files can be up to 10 MB each; this one is 11 MB. Make it smaller, or share a link to it instead." });
  });
  it("the thumbnail: 0.7, then 0.5 when over 96 KiB, then none", async () => {
    const f = fakeEnv({ exportBytes: (c) => (c.w > 480 ? 300_000 : c.quality === 0.7 ? 120_000 : 50_000) });
    const p = await prepareImage(jpegFile(2000, 1000), f.env);
    expect(f.renders.slice(1).map((r) => r.quality)).toEqual([0.7, 0.5]);
    expect(p.ok && p.thumb).toMatchObject({ width: 480, height: 240 });
    const none = await prepareImage(jpegFile(2000, 1000), fakeEnv({ exportBytes: (c) => (c.w > 480 ? 300_000 : 200_000) }).env);
    expect(none.ok && none.thumb).toBeUndefined();
  });
});

describe("prepare-image: the redraw-once rule", () => {
  it("an untouched picture refused as turned on its side is redrawn once through the canvas, and only once", async () => {
    const f = fakeEnv();
    const first = await prepareImage(pngFile(1200, 800), f.env);
    expect(shouldRedraw(first, FILES_SENTENCES.sideways, false)).toBe(true);
    expect(shouldRedraw(first, FILES_SENTENCES.sideways, true)).toBe(false);
    expect(shouldRedraw(first, FILES_SENTENCES.unreadable, false)).toBe(false);
    const again = await prepareImage(pngFile(1200, 800), f.env, { redraw: true });
    expect(again).toMatchObject({ ok: true, untouched: false, type: "png" });
    expect(shouldRedraw(again, FILES_SENTENCES.sideways, false)).toBe(false); // drawn already: the canvas applied the turn
  });
});
