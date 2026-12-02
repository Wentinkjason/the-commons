// What: `npm run invite -w apps/api -- --uses 1 --note "for a friend" [--expires-days 7]` (closed beta gate,
// docs/PHASE1-SPEC.md): mints one site invite and prints its code once (plus a ready link when PUBLIC_ORIGIN is set).
// Opens the store the API would (cli/store.ts: DATABASE_URL, else PGLITE_DIR), prints which, runs the migrations, mints.
// Exit 0 with a code; 1 on any refusal (bad arguments are refused before anything opens).
// Why: on a fresh box nobody can sign up yet, so nobody is a site admin yet: the first code must come from the shell.
// The decision (the task asked: refuse while the API holds the store, or mint through the running API):
//   - On Postgres (DATABASE_URL, the deployed box) it mints straight into the database even while the API runs. That is
//     safe: Postgres takes concurrent writers, and the API keeps nothing about invites in memory (every sign-up reads the
//     row under its own lock), so a code minted here works at once. No health check, unlike make-admin.
//   - On PGlite it takes the directory's lock (db/pglite-lock.ts) and refuses while dev-server.ts holds it: PGlite has
//     no lock of its own, and a second process's writes would be invisible to the running API (and the reverse).
//   - It does NOT mint through the running API: that would need a site admin's session in the shell (a password or a
//     cookie in a terminal's history), and a site admin already has /admin/invites in the browser. The refusal says so.
// No audit row: the CLI has no actor (audit_log needs one); the invite's created_by is NULL ("the shell" in the list).
// How to tell it works: cli/invite.test.ts (main() with an injected store; openStore on throwaway PGlite directories).
// What makes it stale: an admin API token for scripts (then minting through the API becomes the better door), or the
// store choice changing (cli/store.ts).
import { pathToFileURL } from "node:url";
import { SITE_INVITE_MAX_DAYS, SITE_INVITE_MAX_USES, type CreateSiteInviteRequest } from "@commons/shared";
import { HttpError } from "../errors.js";
import { checkMint, mintSiteInvite } from "../beta/site-invites.js";
import { openStore, type Store } from "./store.js";

export const USAGE = `Usage: npm run invite -w apps/api -- [--uses 1..${SITE_INVITE_MAX_USES}] [--expires-days 1..${SITE_INVITE_MAX_DAYS}] [--note "who it is for"]`;

export interface InviteDeps {
  open: (env: NodeJS.ProcessEnv) => Promise<Store>;
  out: (line: string) => void;
  err: (line: string) => void;
  now: () => number;
}

/** The flags as a mint request, or a sentence saying what is wrong with them. */
export function parseArgs(argv: string[]): CreateSiteInviteRequest | string {
  const args = argv.filter((a) => a !== "--");
  const req: CreateSiteInviteRequest = {};
  for (let i = 0; i < args.length; i++) {
    const flag = args[i];
    const value = args[i + 1];
    if (flag !== "--uses" && flag !== "--expires-days" && flag !== "--note") return `Unknown argument: ${flag}`;
    if (value === undefined || value.startsWith("--")) return `${flag} needs a value`;
    i++;
    if (flag === "--note") {
      req.note = value;
      continue;
    }
    if (!/^\d+$/.test(value)) return `${flag} must be a whole number`;
    if (flag === "--uses") req.uses = Number(value);
    else req.expiresInDays = Number(value);
  }
  try {
    checkMint(req);
  } catch (e) {
    return e instanceof HttpError ? e.message : String(e);
  }
  return req;
}

export async function main(argv: string[], env: NodeJS.ProcessEnv, deps: InviteDeps): Promise<number> {
  const req = parseArgs(argv);
  if (typeof req === "string") {
    deps.err(req);
    deps.err(USAGE);
    return 1;
  }
  let store: Store;
  try {
    store = await deps.open(env);
  } catch (e) {
    const msg = (e as Error).message;
    deps.err(`Couldn't open the store: ${msg}`);
    if (/in use/.test(msg)) deps.err("The API is running on this store: mint the code as a site admin at /admin/invites, or stop the API and run this again.");
    return 1;
  }
  try {
    deps.out(`Store: ${store.describe}`);
    await store.migrate();
    const { invite, code } = await mintSiteInvite(store.db, null, req, deps.now());
    deps.out(code);
    const uses = `${invite.maxUses} use${invite.maxUses === 1 ? "" : "s"}`;
    const expires = invite.expiresAt ? `expires ${invite.expiresAt.slice(0, 10)}` : "never expires";
    deps.out(`(${uses}, ${expires}${invite.note ? `, note "${invite.note}"` : ""}; shown once, only its hash is stored)`);
    const origin = env.PUBLIC_ORIGIN?.replace(/\/+$/, "");
    if (origin) deps.out(`Link: ${origin}/signup?code=${code}`);
    return 0;
  } catch (e) {
    deps.err(`Couldn't mint the invite: ${(e as Error).message}`);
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
    now: Date.now,
  });
}
