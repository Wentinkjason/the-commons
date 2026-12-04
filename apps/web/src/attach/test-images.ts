// What: tiny hand-built picture headers for the tests (a PNG's IHDR, a JPEG with an optional EXIF orientation, a GIF),
// padded to any size. Only the header is real: nothing here decodes as pixels.
// Why: the mock and the queue tests need bytes the mock's completion accepts (or refuses) without fixture files.
// How to tell it works: the tests that use it pass. What makes it stale: image-size.ts reading more than the header.
// Imported by tests only (never by the app, so the build leaves it out).
const be16 = (n: number) => [(n >> 8) & 255, n & 255];
const be32 = (n: number) => [(n >>> 24) & 255, (n >> 16) & 255, (n >> 8) & 255, n & 255];

export function pngBytes(w: number, h: number, size = 64): Uint8Array {
  const head = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, ...be32(13), 0x49, 0x48, 0x44, 0x52, ...be32(w), ...be32(h), 8, 6, 0, 0, 0, 0, 0, 0, 0];
  const out = new Uint8Array(Math.max(size, head.length));
  out.set(head);
  return out;
}
export function jpegBytes(w: number, h: number, size = 64, orientation = 1): Uint8Array {
  const tiff = [0x4d, 0x4d, 0, 42, ...be32(8), ...be16(1), ...be16(0x0112), ...be16(3), ...be32(1), ...be16(orientation), 0, 0, ...be32(0)];
  const app1 = [0x45, 0x78, 0x69, 0x66, 0, 0, ...tiff];
  const head = [0xff, 0xd8, 0xff, 0xe1, ...be16(app1.length + 2), ...app1, 0xff, 0xc0, ...be16(11), 8, ...be16(h), ...be16(w), 1, 1, 0x11, 0, 0xff, 0xd9];
  const out = new Uint8Array(Math.max(size, head.length));
  out.set(head);
  return out;
}
export const gifBytes = () => new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 10, 0, 10, 0, 0, 0, 0]);
export const blobOf = (b: Uint8Array) => new Blob([b as BlobPart]);
