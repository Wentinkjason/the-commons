// What: the model page's two byte helpers (MODEL-DOCS-SPEC CAD1d "Timeline" and "Live"). ByteCache keeps fetched model
// files as ArrayBuffers up to 48 MiB, dropping the least recently used, and drops a build's files at once when it is
// removed. LatestFetch runs one fetch at a time for the view: starting a new one aborts the one in flight
// (AbortController), and a superseded answer never resolves as the current one, so a fast maker or a fast scrub never
// queues redraws.
// Why: file answers are `private, no-store` (the browser's disk cache never holds a private room's bytes), so scrubbing
// back and forth is served from this page's memory; a removed build must not keep drawing from it.
// How to tell it works: model/bytes.test.ts. What makes it stale: CAD11 (a GLB view per build: keys are build and
// format already), a change to the 48 MiB budget in the spec.

export const MODEL_CACHE_BYTES = 48 * 1024 * 1024;

export class ByteCache {
  private map = new Map<string, ArrayBuffer>();
  private total = 0;
  constructor(readonly maxBytes: number = MODEL_CACHE_BYTES) {}

  static key(buildId: string, format: string) { return `${buildId}/${format}`; }
  get bytes(): number { return this.total; }
  get size(): number { return this.map.size; }
  has(buildId: string, format: string): boolean { return this.map.has(ByteCache.key(buildId, format)); }

  /** The bytes, made the most recently used. */
  get(buildId: string, format: string): ArrayBuffer | undefined {
    const k = ByteCache.key(buildId, format);
    const v = this.map.get(k);
    if (v) { this.map.delete(k); this.map.set(k, v); }
    return v;
  }

  /** Keep the bytes, dropping the least recently used until the total fits. A file over the budget alone isn't kept. */
  set(buildId: string, format: string, buf: ArrayBuffer): void {
    const k = ByteCache.key(buildId, format);
    const had = this.map.get(k);
    if (had) { this.total -= had.byteLength; this.map.delete(k); }
    if (buf.byteLength > this.maxBytes) return;
    this.map.set(k, buf);
    this.total += buf.byteLength;
    for (const [old, v] of this.map) {
      if (this.total <= this.maxBytes) break;
      this.map.delete(old);
      this.total -= v.byteLength;
    }
  }

  /** Every file of one build, gone at once (a removal). */
  dropBuild(buildId: string): void {
    for (const [k, v] of [...this.map]) {
      if (k.startsWith(`${buildId}/`)) { this.map.delete(k); this.total -= v.byteLength; }
    }
  }

  clear(): void { this.map.clear(); this.total = 0; }
}

/** Thrown (as the rejection) for a fetch a newer one superseded. */
export class Superseded extends Error {
  constructor() { super("superseded"); this.name = "Superseded"; }
}

export class LatestFetch {
  private ctl?: AbortController;
  private gen = 0;

  /** Run `fetcher` as the current fetch, aborting the one before. Resolves only while still the current one. */
  async run<T>(fetcher: (signal: AbortSignal) => Promise<T>): Promise<T> {
    this.ctl?.abort();
    const ctl = new AbortController();
    this.ctl = ctl;
    const mine = ++this.gen;
    try {
      const v = await fetcher(ctl.signal);
      if (mine !== this.gen) throw new Superseded();
      return v;
    } catch (e) {
      if (mine !== this.gen || ctl.signal.aborted) throw new Superseded();
      throw e;
    } finally {
      if (this.ctl === ctl) this.ctl = undefined;
    }
  }

  /** Abort whatever is in flight (the page closing). */
  stop(): void { this.gen++; this.ctl?.abort(); this.ctl = undefined; }
}
