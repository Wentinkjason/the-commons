// What: the text-hash record of MODEL-DOCS-SPEC rule 4 and CAD1c "The text-hash record": one model_text_hashes row
// (doc_id, seq, sha256 of the new text's exact UTF-8, at) for every stored change to a model doc's text, the create
// included, written inside the doc store's own write transaction (docs/store.ts calls recordModelText for kind `model`
// right after its seq update or its insert), and that doc's rows past the newest MODEL_LIMITS.textHashesKept (500)
// deleted in the same statement's transaction. Hashes only, never text.
// Why: D1a folds old updates away, so the doc itself can't say which texts it has had. A build's badge ("Matches the
// text", "Behind the text", "Made from text that isn't in the doc") is computed from these rows, not claimed by the
// maker; and since every text change goes through the store (PUT /docs/:id/text, D2's typing, later D4a's edits), they
// all record without knowing about models.
// How to tell it works: models/source-state.test.ts (one row per PUT on a model doc and none for a markdown doc; the
// 501st write drops the oldest; CRLF hashes differently from LF; GET /docs/:id/model reads the newest hash without
// loading the doc into the store).
// What makes it stale: a text write that bypasses DocStore.write or DocStore.createDoc (it would leave no row), a
// change to the hash rule (the helper in CAD1e hashes the same bytes), CAD4's assembly kind if it stores text elsewhere.
import { createHash } from "node:crypto";
import { and, desc, eq, lte, type SQL } from "drizzle-orm";
import { MODEL_LIMITS } from "@commons/shared";
import type { Db } from "../db/index.js";
import { modelTextHashes } from "../db/schema.js";
import type { Tx } from "../core/common.js";

/** SHA-256 of a string's exact UTF-8 bytes, lowercase hex. No newline or BOM folding (rule 4). */
export function textSha256(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

/**
 * Inside the store's write transaction, after the docs row's seq moved to `seq`: the row for this text, then the doc's
 * rows older than the newest `keep` deleted. `at` is the write's own timestamp (an SQL stamp from the app clock).
 */
export async function recordModelText(
  tx: Tx, docId: string, seq: number, text: string, at: SQL, keep: number = MODEL_LIMITS.textHashesKept,
): Promise<void> {
  await tx.insert(modelTextHashes).values({ docId, seq, sha256: textSha256(text), at });
  // Seqs only rise, so "older than the newest `keep`" is every row at or below seq - keep.
  if (seq > keep) await tx.delete(modelTextHashes).where(and(eq(modelTextHashes.docId, docId), lte(modelTextHashes.seq, seq - keep)));
}

/** The newest row of a model's record (its current text's hash and version), read from the table alone. */
export async function newestTextHash(db: Db | Tx, docId: string): Promise<{ seq: number; sha256: string; at: Date } | null> {
  const [row] = await db.select({ seq: modelTextHashes.seq, sha256: modelTextHashes.sha256, at: modelTextHashes.at })
    .from(modelTextHashes).where(eq(modelTextHashes.docId, docId)).orderBy(desc(modelTextHashes.seq)).limit(1);
  return row ?? null;
}

/** The newest row holding this hash (a text the doc had, perhaps more than once: its latest time counts). */
export async function textHashRow(db: Db | Tx, docId: string, sha256: string): Promise<{ seq: number; at: Date } | null> {
  const [row] = await db.select({ seq: modelTextHashes.seq, at: modelTextHashes.at }).from(modelTextHashes)
    .where(and(eq(modelTextHashes.docId, docId), eq(modelTextHashes.sha256, sha256)))
    .orderBy(desc(modelTextHashes.seq)).limit(1);
  return row ?? null;
}
