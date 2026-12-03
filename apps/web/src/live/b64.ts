// What: Yjs bytes to and from base64, as D2's frames carry them (PHASE3-SPEC D2, D3).
// Why: its own file so the mock (api/mock-docs.ts) can use it without pulling yjs into the app's first chunk.
// How to tell it works: live/doc-session.test.ts (every frame of the fake server goes through these).
// What makes it stale: the frames carrying bytes another way.

export function toB64(u: Uint8Array): string {
  let s = "";
  for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode(...u.subarray(i, i + 0x8000));
  return btoa(s);
}

/** Plain or URL-safe base64 to bytes, or undefined when it isn't base64. */
export function fromB64(s: string): Uint8Array | undefined {
  try {
    const bin = atob(s.replace(/-/g, "+").replace(/_/g, "/"));
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  } catch {
    return undefined;
  }
}
