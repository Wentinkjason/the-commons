// What: the buffered file reader and writer the two walkers share. The reader knows the file's own length from fstat
// and refuses (as "couldn't be read") any read, skip or copy that would pass it, before it allocates or moves.
// Why: UPLOADS-SPEC F1b, "allocate nothing sized by a number the file claims beyond the file's own length; streamed
// temp file to temp file". A walker only ever holds one 64 KiB read buffer, one 64 KiB write buffer and, for a JPEG
// segment, at most the segment (a 16-bit length, so under 64 KiB).
// How to tell it works: walk.test.ts (the 30000 x 30000 PNG and the 65535 x 65535 JPEG refused with a flat heap; the
// fuzz loop's truncations all end as the refusal).
// Stale when: a walker needs to read backwards or to seek (nothing here supports it), or the store's `put` starts
// taking the walker's stream directly instead of its output file.
import { createHash, type Hash } from "node:crypto";
import { open, type FileHandle } from "node:fs/promises";
import { refuse } from "./refusal.js";

const CHUNK = 64 * 1024;

/** A forward-only reader over a file of known length. Every overrun is the "couldn't be read" refusal. */
export class ByteReader {
  private buf = Buffer.allocUnsafe(CHUNK);
  /** File offset of buf[0]. */
  private start = 0;
  /** Bytes valid in buf. */
  private len = 0;
  /** Current file offset. */
  pos = 0;

  private constructor(
    private readonly fh: FileHandle,
    readonly size: number,
  ) {}

  static async open(path: string): Promise<ByteReader> {
    const fh = await open(path, "r");
    try {
      const st = await fh.stat();
      return new ByteReader(fh, st.size);
    } catch (e) {
      await fh.close();
      throw e;
    }
  }

  close(): Promise<void> {
    return this.fh.close();
  }

  get remaining(): number {
    return this.size - this.pos;
  }

  /** Make at least `min` bytes (and as many as fit) available at `pos`; refuse when the file has fewer. */
  private async ensure(min: number): Promise<void> {
    if (min > this.remaining) throw refuse.unreadable();
    const have = this.start + this.len - this.pos;
    if (this.pos >= this.start && have >= min) return;
    const want = Math.min(CHUNK, this.remaining);
    let got = 0;
    while (got < want) {
      const { bytesRead } = await this.fh.read(this.buf, got, want - got, this.pos + got);
      if (bytesRead === 0) break; // the file shrank under us
      got += bytesRead;
    }
    this.start = this.pos;
    this.len = got;
    if (got < min) throw refuse.unreadable();
  }

  /**
   * The buffered bytes from `pos` on, at least `min` of them (refused when the file has fewer). The view is only good
   * until the next call on this reader; a caller consumes it, then calls `advance`.
   */
  async view(min = 1): Promise<Buffer> {
    await this.ensure(min);
    return this.buf.subarray(this.pos - this.start, this.len);
  }

  advance(n: number): void {
    if (n < 0 || n > this.remaining) throw refuse.unreadable();
    this.pos += n;
  }

  async u8(): Promise<number> {
    await this.ensure(1);
    return this.buf[this.pos++ - this.start];
  }

  async u16(): Promise<number> {
    await this.ensure(2);
    const v = this.buf.readUInt16BE(this.pos - this.start);
    this.pos += 2;
    return v;
  }

  /**
   * Exactly `n` bytes as a new Buffer. `n` is checked against the bytes left in the file BEFORE anything is
   * allocated, and against `cap` (the caller's own bound, so no claimed length sizes a buffer past it).
   */
  async take(n: number, cap = CHUNK): Promise<Buffer> {
    if (!Number.isSafeInteger(n) || n < 0 || n > cap || n > this.remaining) throw refuse.unreadable();
    const out = Buffer.allocUnsafe(n);
    let done = 0;
    while (done < n) {
      const v = await this.view(1);
      const k = Math.min(v.length, n - done);
      v.copy(out, done, 0, k);
      this.pos += k;
      done += k;
    }
    return out;
  }

  /** Pass the next `n` bytes to `sink` in pieces (each piece is only good during the call), without holding them. */
  async stream(n: number, sink: (piece: Buffer) => void | Promise<void>): Promise<void> {
    if (!Number.isSafeInteger(n) || n < 0 || n > this.remaining) throw refuse.unreadable();
    let left = n;
    while (left > 0) {
      const v = await this.view(1);
      const k = Math.min(v.length, left);
      await sink(v.subarray(0, k));
      this.pos += k;
      left -= k;
    }
  }
}

/** A buffered writer that also hashes what it writes (the SHA-256 of the stored copy, for F1c). */
export class ByteWriter {
  private buf = Buffer.allocUnsafe(CHUNK);
  private n = 0;
  private hash: Hash = createHash("sha256");
  /** Bytes written so far. */
  written = 0;

  private constructor(private readonly fh: FileHandle) {}

  /** Opens `path` for writing; `wx`, so a walker never writes over a file that is already there. */
  static async create(path: string): Promise<ByteWriter> {
    return new ByteWriter(await open(path, "wx"));
  }

  /** Copies `bytes` before returning, so the caller may reuse its buffer at once. */
  async write(bytes: Uint8Array): Promise<void> {
    let off = 0;
    while (off < bytes.length) {
      const k = Math.min(CHUNK - this.n, bytes.length - off);
      this.buf.set(bytes.subarray(off, off + k), this.n);
      this.n += k;
      off += k;
      if (this.n === CHUNK) await this.flush();
    }
  }

  private async flush(): Promise<void> {
    if (this.n === 0) return;
    const piece = this.buf.subarray(0, this.n);
    this.hash.update(piece);
    let done = 0;
    while (done < this.n) {
      const { bytesWritten } = await this.fh.write(this.buf, done, this.n - done);
      if (!(bytesWritten > 0)) throw new Error("files: a write wrote no bytes"); // never loop forever on a stuck write
      done += bytesWritten;
    }
    this.written += this.n;
    this.n = 0;
  }

  /**
   * Flush and close; returns the SHA-256 (hex) of everything written. No fsync: the output is a temp file that the
   * store's `put` copies with its own temp name, fsync and rename (F1a), so syncing here would only pay twice.
   */
  async finish(): Promise<string> {
    try {
      await this.flush();
    } finally {
      await this.fh.close();
    }
    return this.hash.digest("hex");
  }

  /** Close without flushing (a refusal; the caller removes the file). */
  async abandon(): Promise<void> {
    this.n = 0;
    await this.fh.close();
  }
}
