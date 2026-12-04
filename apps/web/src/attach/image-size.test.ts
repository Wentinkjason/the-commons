// What: image-size.ts over hand-built headers: JPEG (baseline, progressive, with an EXIF block and orientation in both
// byte orders), PNG, the three WebP chunks, GIF, truncated and unknown bytes, and the long-edge math.
// Why: prepare-image.ts sizes its small decode from these numbers; a wrong one either holds a giant bitmap or distorts.
// How to tell it works: `npm test -w apps/web`. What makes it stale: image-size.ts taking a new format.
import { describe, expect, it } from "vitest";
import { PICTURE_LONG_EDGE, fitLongEdge, readImageSize, shownSize, sniffImageType } from "./image-size";

const be16 = (n: number) => [(n >> 8) & 255, n & 255];
const le16 = (n: number) => [n & 255, (n >> 8) & 255];
const be32 = (n: number) => [(n >>> 24) & 255, (n >> 16) & 255, (n >> 8) & 255, n & 255];
const bytes = (...parts: (number[] | string)[]) =>
  new Uint8Array(parts.flatMap((p) => (typeof p === "string" ? [...p].map((c) => c.charCodeAt(0)) : p)));

function exif(orientation: number, le: boolean): number[] {
  const r16 = le ? le16 : be16;
  const r32 = le ? (n: number) => be32(n).reverse() : be32;
  const tiff = [...(le ? [0x49, 0x49] : [0x4d, 0x4d]), ...r16(42), ...r32(8), ...r16(2),
    ...r16(0x010f), ...r16(2), ...r32(4), ...[0x41, 0x42, 0x43, 0], // Make "ABC"
    ...r16(0x0112), ...r16(3), ...r32(1), ...r16(orientation), 0, 0, ...r32(0)];
  const body = [...[0x45, 0x78, 0x69, 0x66, 0, 0], ...tiff];
  return [0xff, 0xe1, ...be16(body.length + 2), ...body];
}
function jpeg(w: number, h: number, opts: { sof?: number; pre?: number[] } = {}): Uint8Array {
  const app0 = [0xff, 0xe0, ...be16(16), ...[0x4a, 0x46, 0x49, 0x46, 0], 1, 1, 0, 0, 1, 0, 1, 0, 0];
  const dqt = [0xff, 0xdb, ...be16(4), 0, 0];
  const sof = [0xff, opts.sof ?? 0xc0, ...be16(17), 8, ...be16(h), ...be16(w), 3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1];
  return bytes([0xff, 0xd8], app0, opts.pre ?? [], dqt, [0xff, 0xff], sof, [0xff, 0xda, 0, 8, 1, 1, 0, 0, 63, 0], [1, 2, 3], [0xff, 0xd9]);
}
const png = (w: number, h: number) => bytes([0x89], "PNG", [0x0d, 0x0a, 0x1a, 0x0a], be32(13), "IHDR", be32(w), be32(h), [8, 6, 0, 0, 0], [0, 0, 0, 0]);
const riff = (chunk: string, body: number[]) => bytes("RIFF", be32(100).reverse(), "WEBP", chunk, be32(body.length).reverse(), body);

describe("image-size: the header of each format", () => {
  it("JPEG baseline and progressive, after an APP0 and a fill byte", () => {
    expect(readImageSize(jpeg(4032, 3024))).toEqual({ type: "jpeg", width: 4032, height: 3024, orientation: 1 });
    expect(readImageSize(jpeg(800, 600, { sof: 0xc2 }))).toEqual({ type: "jpeg", width: 800, height: 600, orientation: 1 });
  });
  it("JPEG: the EXIF orientation in both byte orders, and shownSize swaps for 5-8", () => {
    const le = readImageSize(jpeg(4032, 3024, { pre: exif(6, true) }))!;
    expect(le).toEqual({ type: "jpeg", width: 4032, height: 3024, orientation: 6 });
    expect(shownSize(le)).toEqual({ width: 3024, height: 4032 });
    const bigEnd = readImageSize(jpeg(10, 20, { pre: exif(3, false) }))!;
    expect(bigEnd.orientation).toBe(3);
    expect(shownSize(bigEnd)).toEqual({ width: 10, height: 20 });
    expect(readImageSize(jpeg(10, 20, { pre: exif(9, true) }))!.orientation).toBe(1); // out of range reads as 1
  });
  it("PNG from IHDR", () => {
    expect(readImageSize(png(1920, 1080))).toEqual({ type: "png", width: 1920, height: 1080, orientation: 1 });
  });
  it("WebP: VP8, VP8L and VP8X", () => {
    const vp8 = riff("VP8 ", [0, 0, 0, 0x9d, 0x01, 0x2a, ...le16(640), ...le16(480), 0, 0]);
    expect(readImageSize(vp8)).toEqual({ type: "webp", width: 640, height: 480, orientation: 1 });
    const bits = (1000 - 1) | ((700 - 1) << 14);
    const vp8l = riff("VP8L", [0x2f, bits & 255, (bits >> 8) & 255, (bits >> 16) & 255, (bits >>> 24) & 255]);
    expect(readImageSize(vp8l)).toEqual({ type: "webp", width: 1000, height: 700, orientation: 1 });
    const x = riff("VP8X", [0, 0, 0, 0, ...[(5000 - 1) & 255, ((5000 - 1) >> 8) & 255, 0], ...[(3000 - 1) & 255, ((3000 - 1) >> 8) & 255, 0]]);
    expect(readImageSize(x)).toEqual({ type: "webp", width: 5000, height: 3000, orientation: 1 });
  });
  it("GIF from the logical screen", () => {
    expect(readImageSize(bytes("GIF89a", le16(320), le16(200), [0, 0, 0]))).toEqual({ type: "gif", width: 320, height: 200, orientation: 1 });
  });
  it("a truncated header is null, at every cut, for every format; the type is still sniffed", () => {
    const j = jpeg(4032, 3024, { pre: exif(6, true) });
    const sofAt = j.length - 34; // SOF (19) + SOS (10) + data (3) + EOI (2) from the end
    expect(j[sofAt + 1]).toBe(0xc0);
    const cases: [Uint8Array, number][] = [[j, sofAt + 9], [png(10, 10), 24], [riff("VP8 ", [0, 0, 0, 0x9d, 1, 0x2a, 10, 0, 10, 0]), 30]];
    for (const [whole, need] of cases) {
      for (let n = 0; n < need; n++) expect(readImageSize(whole.subarray(0, n)), `cut at ${n}`).toBeNull();
      expect(readImageSize(whole.subarray(0, need))).not.toBeNull();
    }
    expect(sniffImageType(jpeg(1, 1).subarray(0, 3))).toBe("jpeg");
  });
  it("unknown bytes, HTML named .png, and a zero size are null", () => {
    expect(readImageSize(bytes("<html><body>hi</body></html>"))).toBeNull();
    expect(sniffImageType(bytes("<svg xmlns="))).toBeNull();
    expect(readImageSize(png(0, 10))).toBeNull();
    expect(readImageSize(new Uint8Array())).toBeNull();
  });
});

describe("image-size: fitLongEdge (the 2560 rule)", () => {
  it("a 48-megapixel photo comes down to a long edge of 2560, aspect kept", () => {
    expect(fitLongEdge(8000, 6000, PICTURE_LONG_EDGE)).toEqual({ width: 2560, height: 1920 });
    expect(fitLongEdge(6000, 8000, 2560)).toEqual({ width: 1920, height: 2560 });
    expect(fitLongEdge(4032, 3024, 2560)).toEqual({ width: 2560, height: 1920 });
    expect(fitLongEdge(2561, 1000, 2560)).toEqual({ width: 2560, height: 1000 });
  });
  it("never upscales; a long edge of exactly 2560 stays; a sliver keeps at least 1 pixel", () => {
    expect(fitLongEdge(2560, 100, 2560)).toEqual({ width: 2560, height: 100 });
    expect(fitLongEdge(300, 200, 2560)).toEqual({ width: 300, height: 200 });
    expect(fitLongEdge(10000, 1, 480)).toEqual({ width: 480, height: 1 });
  });
});
