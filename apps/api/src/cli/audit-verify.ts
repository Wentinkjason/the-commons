// What: `npm run audit:verify -w apps/api [-- --expect <seal>:<hash>]` (docs/AUDIT-CHAIN-SPEC.md): checks the audit
// chain (audit/chain.ts verifyAudit) and prints "audit chain intact: ..." and exits 0, or "audit chain BROKEN: <the
// first broken place>" and exits 1. It changes nothing and runs no migration; a store without migration 0057 is
// refused (exit 2), as is a store it can't open. `--expect` names the newest seal kept off the box (the nightly
// backup's restic tag, infra/backup.sh): it must be in the chain with that hash.
// Store: DATABASE_URL or PGLITE_DIR, as make-admin (cli/store.ts). It reads only, so it runs beside a live API on
// Postgres; on PGlite the store's own lock refuses while the API holds it.
// Why: the chain is only worth something when someone checks it; this is the check, for a person or a cron.
// How to tell it works: cli/audit-verify.test.ts (intact, broken, --expect right and wrong, a bad argument, a store
// without the table).
// What makes it stale: verifyAudit's result changing shape; a second database the audit log moves to.
// No audit row: it changes nothing, and the CLI has no actor.
import { pathToFileURL } from "node:url";
import { verifyAudit } from "../audit/chain.js";
import { openStore, type Store } from "./store.js";

export const USAGE = "Usage: npm run audit:verify -w apps/api -- [--expect <seal number>:<seal hash>]";

export interface AuditVerifyDeps {
  open: (env: NodeJS.ProcessEnv) => Promise<Store>;
  out: (line: string) => void;
  err: (line: string) => void;
}

/** The arguments, or a usage error. */
export function parseArgs(argv: string[]): { expect?: { seq: number; hash: string } } | string {
  const args = argv.filter((a) => a !== "--");
  if (!args.length) return {};
  if (args[0] !== "--expect" || args.length !== 2) return USAGE;
  const m = /^(\d+):([0-9a-fA-F]{16,64})$/.exec(args[1]);
  if (!m) return "--expect takes <seal number>:<hash>, like 412:3f9a... (the backup's audit-seal tag gives both)";
  return { expect: { seq: Number(m[1]), hash: m[2].toLowerCase() } };
}

export async function main(argv: string[], env: NodeJS.ProcessEnv, deps: AuditVerifyDeps): Promise<number> {
  const args = parseArgs(argv);
  if (typeof args === "string") {
    deps.err(args);
    return 2;
  }
  let store: Store;
  try {
    store = await deps.open(env);
  } catch (e) {
    deps.err(`Couldn't open the store: ${(e as Error).message}`);
    return 2;
  }
  try {
    deps.out(`Store: ${store.describe}`);
    let r;
    try {
      r = await verifyAudit(store.db, args);
    } catch (e) {
      const msg = (e as Error).message ?? "";
      if (/audit_seals|ip_commit/.test(msg)) {
        deps.err("This store has no audit chain yet (migration 0057 hasn't run: start the API once). Nothing was checked.");
        return 2;
      }
      throw e;
    }
    const tail = r.unsealed ? `; ${r.unsealed} newer row(s) not sealed yet (since ${r.unsealedSince})` : "; no rows waiting";
    if (!r.ok) {
      deps.out(`audit chain BROKEN: ${r.broken}`);
      deps.out(`(checked before it: ${r.seals} seal(s), ${r.sealedRows} row(s))`);
      return 1;
    }
    const newest = r.newest ? `newest seal #${r.newest.seq} ${r.newest.hash}` : "nothing sealed yet";
    const kept = args.expect ? `; matches the kept seal #${args.expect.seq}` : "";
    deps.out(`audit chain intact: ${r.seals} seal(s), ${r.sealedRows} row(s)${tail}; ${newest}${kept}`);
    return 0;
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
