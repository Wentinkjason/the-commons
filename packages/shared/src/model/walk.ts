// What: the model-file walker, CAD1b of MODEL-DOCS-SPEC (Research/people-and-agents-platform/MODEL-DOCS-SPEC.md).
// sniffModel names what a file is (only to pick the right refusal sentence); walkStl walks a binary STL and returns a
// rebuilt copy: fixed header, normals recomputed from the vertices, attribute bytes zeroed, vertices bit-for-bit.
// Why: rule 5, "walk, don't decode". The stored copy is the rebuilt one, so the file's structural hiding places
// (header, attribute words, normals) are emptied. Pure functions over Uint8Array with no Node or DOM API, so the API
// (before storing) and the browser (before drawing) run the same walk and see the same facts.
// How to tell it works: packages/shared/test/model-walk.test.ts (corpus, marker planting, fuzz, timing) and
// apps/web/src/model/model-walk.test.ts (the same corpus through the web's build of @commons/shared).
// What makes it stale: CAD11 (GLB walker, part ids) and CAD2 (3MF, STEP) replace the "coming" refusals.
// Nothing here throws, and nothing allocates a size a file claims: the one allocation is the file's own length.

/** Sent a GLB (CAD11 takes them). */
export const MODEL_GLB_LATER = "GLB views are coming. Send a binary STL for now.";
/** Sent an ASCII STL. */
export const MODEL_ASCII_STL = "ASCII STL isn't taken. Export a binary STL.";
/** Sent a 3MF (a zip) or a STEP file (CAD2 takes them). */
export const MODEL_3MF_STEP_LATER = "3MF and STEP files are coming. Send a binary STL for now.";
/** Anything else, including a binary STL whose triangle count does not match its length. */
export const MODEL_NOT_STL = "That isn't a binary STL file.";
/** A binary STL of exactly 84 bytes with a count of 0. */
export const MODEL_STL_EMPTY = "That STL has no triangles.";
/** More than MODEL_STL_MAX_TRIANGLES. */
export const MODEL_STL_TOO_MANY = "That STL has more than 2,000,000 triangles.";
/** A vertex float that is NaN or infinite. */
export const MODEL_STL_NOT_FINITE = "That STL has a vertex that isn't a number.";
/** A vertex coordinate past MODEL_MAX_COORD_MM. */
export const MODEL_STL_TOO_FAR = "That STL has a vertex more than 100,000 mm from the origin.";

export const MODEL_STL_MAX_TRIANGLES = 2_000_000;
export const MODEL_MAX_COORD_MM = 100_000;
/** The rebuilt copy's header text, zero-padded to 80 bytes. Never starts "solid". */
export const MODEL_STL_HEADER = "binary STL from The Commons";

export type ModelSniffKind = "glb" | "stl" | "stl-ascii" | "3mf" | "step" | "unknown";
export type ModelSniff = { ok: true; kind: "stl"; triangles: number } | { ok: false; kind: ModelSniffKind; error: string };

export interface ModelSize { x: number; y: number; z: number }
export type ModelWalk =
  | { ok: true; bytes: Uint8Array; triangles: number; size: ModelSize; parts: { id: string; triangles: number }[] }
  | { ok: false; error: string };

const STL_HEADER_LEN = 80;
const STL_PREFIX_LEN = 84;
const STL_RECORD_LEN = 50;

function startsWith(bytes: Uint8Array, ascii: string): boolean {
  if (bytes.length < ascii.length) return false;
  for (let i = 0; i < ascii.length; i++) if (bytes[i] !== ascii.charCodeAt(i)) return false;
  return true;
}

/** The triangle count a binary STL's length agrees with, or null. Reads one uint32; allocates nothing. */
function binaryStlCount(bytes: Uint8Array): number | null {
  if (bytes.length < STL_PREFIX_LEN) return null;
  const n = (bytes[80] | (bytes[81] << 8) | (bytes[82] << 16) | (bytes[83] << 24)) >>> 0;
  if (n < 1) return null;
  return bytes.length === STL_PREFIX_LEN + STL_RECORD_LEN * n ? n : null;
}

/**
 * What a file is, in the spec's order: glTF, then the binary-STL length rule (before any text test: some binary STLs
 * start "solid"), then ASCII STL, 3MF (a zip), STEP. Only `stl` is ok in CAD1; the rest carry their sentence.
 */
export function sniffModel(bytes: Uint8Array): ModelSniff {
  if (startsWith(bytes, "glTF")) return { ok: false, kind: "glb", error: MODEL_GLB_LATER };
  const n = binaryStlCount(bytes);
  if (n !== null) return { ok: true, kind: "stl", triangles: n };
  if (startsWith(bytes, "solid")) return { ok: false, kind: "stl-ascii", error: MODEL_ASCII_STL };
  if (startsWith(bytes, "PK\x03\x04")) return { ok: false, kind: "3mf", error: MODEL_3MF_STEP_LATER };
  if (startsWith(bytes, "ISO-10303-21;")) return { ok: false, kind: "step", error: MODEL_3MF_STEP_LATER };
  return { ok: false, kind: "unknown", error: MODEL_NOT_STL };
}

/** Walks a binary STL and returns the rebuilt copy and its facts (size in mm, printer axes, Z up). */
export function walkStl(bytes: Uint8Array): ModelWalk {
  if (!(bytes instanceof Uint8Array)) return { ok: false, error: MODEL_NOT_STL };
  if (bytes.length === STL_PREFIX_LEN && !startsWith(bytes, "glTF") && !startsWith(bytes, "solid")
      && (bytes[80] | bytes[81] | bytes[82] | bytes[83]) === 0) {
    return { ok: false, error: MODEL_STL_EMPTY };
  }
  const sniff = sniffModel(bytes);
  if (!sniff.ok) return { ok: false, error: sniff.error };
  const n = sniff.triangles;
  if (n > MODEL_STL_MAX_TRIANGLES) return { ok: false, error: MODEL_STL_TOO_MANY };

  const src = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const out = new Uint8Array(bytes.length); // the file's own length, checked against n above
  const dst = new DataView(out.buffer);
  for (let i = 0; i < MODEL_STL_HEADER.length; i++) out[i] = MODEL_STL_HEADER.charCodeAt(i);
  dst.setUint32(STL_HEADER_LEN, n, true);

  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  const v = new Float64Array(9);
  for (let t = 0; t < n; t++) {
    const rec = STL_PREFIX_LEN + t * STL_RECORD_LEN;
    // rec + 0..11: the sent normal, read for length only (dropped). rec + 12..47: three vertices. rec + 48..49: attribute.
    for (let k = 0; k < 9; k++) {
      const f = src.getFloat32(rec + 12 + k * 4, true);
      if (!Number.isFinite(f)) return { ok: false, error: MODEL_STL_NOT_FINITE };
      if (f > MODEL_MAX_COORD_MM || f < -MODEL_MAX_COORD_MM) return { ok: false, error: MODEL_STL_TOO_FAR };
      v[k] = f;
    }
    out.set(bytes.subarray(rec + 12, rec + 48), rec + 12); // vertices bit-for-bit as sent
    for (let k = 0; k < 9; k += 3) {
      const x = v[k], y = v[k + 1], z = v[k + 2];
      if (x < minX) minX = x; if (x > maxX) maxX = x;
      if (y < minY) minY = y; if (y > maxY) maxY = y;
      if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
    }
    const ax = v[3] - v[0], ay = v[4] - v[1], az = v[5] - v[2];
    const bx = v[6] - v[0], by = v[7] - v[1], bz = v[8] - v[2];
    const nx = ay * bz - az * by, ny = az * bx - ax * bz, nz = ax * by - ay * bx;
    const len = Math.sqrt(nx * nx + ny * ny + nz * nz);
    if (len > 0 && Number.isFinite(len)) {
      dst.setFloat32(rec, nx / len, true);
      dst.setFloat32(rec + 4, ny / len, true);
      dst.setFloat32(rec + 8, nz / len, true);
    } // else a zero-area triangle keeps 0, 0, 0 ("compute it" to a slicer); attribute bytes stay 0
  }
  return {
    ok: true,
    bytes: out,
    triangles: n,
    size: { x: maxX - minX, y: maxY - minY, z: maxZ - minZ },
    parts: [],
  };
}
