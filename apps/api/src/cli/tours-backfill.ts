// What: `npm run tours-backfill -w apps/api` (the first-time tour, 2026-12-05; FIRST-TIME-TOUR-SPEC "The backfill"): marks
// the three tours as skipped for every account that has none yet, so people who were here before the tour shipped are
// not stopped by it; `-- --undo` takes back exactly what it wrote. Opens the store the API would (cli/store.ts:
// DATABASE_URL, else PGLITE_DIR), prints which, runs the migrations, then one UPDATE, and prints how many rows changed.
// Why: the owner's decision (PLAN.md "Decided 2026-12-03", item 4: "First-time tour: not pushed on existing accounts (the
// backfill script marks them skipped; SHOW ME AROUND AGAIN on the profile)"). The migration itself writes no row (the
// house rule: generated SQL only); this is the separate, reversible step, run by hand at the deploy: after
// `db:migrate`, before `dc up -d` (docs/DEPLOY.md step 13).
// How it can be undone: every entry it writes carries `at` = BACKFILL_AT, a time before the tour existed, so no ending a
// person really made can carry it. --undo removes exactly the entries with that time, leaving any tour a person ended
// themselves (after SHOW ME AROUND AGAIN, say), and leaves `{}` where nothing else was.
// No audit row: the CLI has no actor (audit_log needs one), as cli/invite.ts.
// How to tell it works: cli/tours-backfill.test.ts.
// What makes it stale: a fourth tour (it writes TOUR_IDS), or the stored shape's version moving past 1.
import { pathToFileURL } from "node:url";
import { sql } from "drizzle-orm";
import { TOUR_IDS } from "@commons/shared";
import type { Db } from "../db/index.js";
import { openStore, type Store } from "./store.js";

export const USAGE = "Usage: npm run tours-backfill -w apps/api [-- --undo]";
/** The `at` of every entry the backfill writes: before the tour shipped, so no real ending carries it. */
export const BACKFILL_AT = "2026-12-01T00:00:00.000Z";

export interface BackfillDeps {
  open: (env: NodeJS.ProcessEnv) => Promise<Store>;
  out: (line: string) => void;
  err: (line: string) => void;
}

/** The value written: every tour skipped at BACKFILL_AT. */
export function backfillValue(): Record<string, { how: "skipped"; at: string; v: 1 }> {
  return Object.fromEntries(TOUR_IDS.map((id) => [id, { how: "skipped" as const, at: BACKFILL_AT, v: 1 as const }]));
}

/** Mark every account with no tour ended as having skipped all three. The rows changed. */
export async function backfill(db: Db): Promise<number> {
  const rows = await db.execute(sql`update users set tours = ${JSON.stringify(backfillValue())}::jsonb where tours = '{}'::jsonb returning id`);
  return countOf(rows);
}

/** Remove exactly the entries the backfill wrote (their `at` is BACKFILL_AT). The rows changed. */
export async function undoBackfill(db: Db): Promise<number> {
  const rows = await db.execute(sql`
    update users set tours = coalesce(
      (select jsonb_object_agg(e.key, e.value) from jsonb_each(users.tours) e where e.value->>'at' is distinct from ${BACKFILL_AT}),
      '{}'::jsonb)
    where exists (select 1 from jsonb_each(users.tours) e where e.value->>'at' = ${BACKFILL_AT})
    returning id`);
  return countOf(rows);
}

/** postgres-js answers an array of rows; PGlite an object with `rows`. */
function countOf(result: unknown): number {
  if (Array.isArray(result)) return result.length;
  const rows = (result as { rows?: unknown[] } | null)?.rows;
  return Array.isArray(rows) ? rows.length : 0;
}

export async function main(argv: string[], env: NodeJS.ProcessEnv, deps: BackfillDeps): Promise<number> {
  const args = argv.filter((a) => a !== "--");
  if (args.some((a) => a !== "--undo")) {
    deps.err(`Unknown argument: ${args.find((a) => a !== "--undo")}`);
    deps.err(USAGE);
    return 1;
  }
  const undo = args.includes("--undo");
  let store: Store;
  try {
    store = await deps.open(env);
  } catch (e) {
    const msg = (e as Error).message;
    deps.err(`Couldn't open the store: ${msg}`);
    if (/in use/.test(msg)) deps.err("The API is running on this store: stop it, run this, then start it again.");
    return 1;
  }
  try {
    deps.out(`Store: ${store.describe}`);
    await store.migrate();
    if (undo) {
      const n = await undoBackfill(store.db);
      deps.out(`Took the backfill back from ${n} account${n === 1 ? "" : "s"} (tours a person ended themselves are kept).`);
    } else {
      const n = await backfill(store.db);
      deps.out(`Marked the tours as skipped for ${n} account${n === 1 ? "" : "s"} that had none ended. Run it again: it changes nothing.`);
    }
    return 0;
  } catch (e) {
    deps.err(`Couldn't ${undo ? "undo the backfill" : "backfill the tours"}: ${(e as Error).message}`);
    return 1;
  } finally {
    await store.close();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await main(process.argv.slice(2), process.env, {
    open: openStore,
    out: (l) => console.log(l),
    err: (l) => console.error(l),
  });
}
