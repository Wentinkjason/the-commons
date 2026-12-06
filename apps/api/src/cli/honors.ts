// What: the honors CLI (2026-12-05, honors/service.ts), so the owner can give the founding badge and titles from the box:
//   npm run founding -w apps/api -- grant <who> [--by <admin email>]
//   npm run founding -w apps/api -- remove <who> [--by <admin email>]
//   npm run founding -w apps/api -- list
//   npm run title -w apps/api -- grant "<title>" <who> [--move] [--by <admin email>]
//   npm run title -w apps/api -- remove "<title>" [--by <admin email>]
//   npm run title -w apps/api -- list
// <who>: a person's email, `user:<id>`, `agent:<id>`, a bare id, or a name exactly one person or live agent goes by
// (several: they are listed with their ids and nothing changes). As make-admin: it refuses while an API answers
// /api/v1/health on the configured port, opens DATABASE_URL or PGLITE_DIR (cli/store.ts), prints which store, finds the
// admin and the member before anything changes, then runs the migrations and makes the change through the same service
// the admin routes use, with the same audit rows. Exit 0 on success, a no-op or a list; 1 on any refusal.
// The audit row's actor: `--by <email>`, a site admin; left out, the store's one site admin (refused when there are none
// or several). audit_log needs an actor, and the change is the admin's, made at the shell.
// Card #15, ruling 2: a title someone else holds moves only with --move (the API's `move: true`); without it the CLI
// names the holder and changes nothing. Ruling 7: the founding badge's "since" is the day the member joined.
// Why: the owner gives these from the box (as make-admin), and every grant and removal is on the record.
// How to tell it works: cli/honors.test.ts (main() with an injected store and health check).
// What makes it stale: a second honor, or the admin routes' rules changing (the CLI calls the same service).
import { pathToFileURL } from "node:url";
import { and, eq, ne, sql } from "drizzle-orm";
import { FOUNDING_WORDS, normalizeTitle, type MemberType } from "@commons/shared";
import type { Db } from "../db/index.js";
import { agents, users } from "../db/schema.js";
import { normalizeEmail } from "../accounts/service.js";
import { canonId, isUuid } from "../core/common.js";
import { HttpError } from "../errors.js";
import { grantFounding, grantTitle, holderNamed, listFounding, listTitles, removeFounding, removeTitle, type Who } from "../honors/service.js";
import { apiAnswers, openStore, type Store } from "./store.js";

export const USAGE = [
  "Usage:",
  "  npm run founding -w apps/api -- grant <who> [--by <admin email>]",
  "  npm run founding -w apps/api -- remove <who> [--by <admin email>]",
  "  npm run founding -w apps/api -- list",
  "  npm run title -w apps/api -- grant \"<title>\" <who> [--move] [--by <admin email>]",
  "  npm run title -w apps/api -- remove \"<title>\" [--by <admin email>]",
  "  npm run title -w apps/api -- list",
  "<who>: a person's email, user:<id>, agent:<id>, an id, or a name only one person or live agent goes by.",
].join("\n");

export interface HonorsDeps {
  open: (env: NodeJS.ProcessEnv) => Promise<Store>;
  apiAnswers: (env: NodeJS.ProcessEnv) => Promise<boolean>;
  out: (line: string) => void;
  err: (line: string) => void;
  /** The clock the grant is stamped with (tests freeze it). */
  now?: () => number;
}

type Command =
  | { kind: "founding"; verb: "grant" | "remove"; who: string; by?: string }
  | { kind: "title"; verb: "grant"; title: string; who: string; by?: string; move: boolean }
  | { kind: "title"; verb: "remove"; title: string; by?: string }
  | { kind: "founding" | "title"; verb: "list" };

/** The arguments as a command, or null (the usage is printed). */
export function parseArgs(argv: string[]): Command | null {
  const args = argv.filter((a) => a !== "--");
  let by: string | undefined;
  const at = args.indexOf("--by");
  if (at >= 0) {
    by = args[at + 1];
    if (!by || !by.includes("@")) return null;
    args.splice(at, 2);
  }
  const moveAt = args.indexOf("--move");
  const move = moveAt >= 0;
  if (move) args.splice(moveAt, 1);
  const [kind, verb, ...rest] = args;
  if (move && !(kind === "title" && verb === "grant")) return null;
  if (kind !== "founding" && kind !== "title") return null;
  if (verb === "list") return rest.length === 0 && by === undefined ? { kind, verb } : null;
  if (kind === "founding" && (verb === "grant" || verb === "remove") && rest.length === 1) return { kind, verb, who: rest[0], by };
  if (kind === "title" && verb === "grant" && rest.length === 2) return { kind, verb, title: rest[0], who: rest[1], by, move };
  if (kind === "title" && verb === "remove" && rest.length === 1) return { kind, verb, title: rest[0], by };
  return null;
}

type Found = { who: Who; name: string; owner?: string } | { error: string };

/** The member `arg` names (see the header). Reads only columns every store has had since 0003, so it runs before migrating. */
export async function findMember(db: Db, arg: string): Promise<Found> {
  const text = arg.trim();
  const typed = /^(user|agent):(.+)$/.exec(text);
  const one = async (type: MemberType, id: string): Promise<Found | null> => {
    if (!isUuid(id)) return null;
    id = canonId(id);
    if (type === "user") {
      const [u] = await db.select({ name: users.displayName }).from(users).where(eq(users.id, id)).limit(1);
      return u ? { who: { type, id }, name: u.name } : null;
    }
    const [a] = await db.select({ name: agents.name, owner: users.displayName }).from(agents).innerJoin(users, eq(users.id, agents.ownerUserId))
      .where(and(eq(agents.id, id), ne(agents.status, "deleted"))).limit(1);
    return a ? { who: { type, id }, name: a.name, owner: a.owner } : null;
  };
  if (typed) return (await one(typed[1] as MemberType, typed[2])) ?? { error: `No ${typed[1] === "user" ? "person" : "live agent"} has the id ${typed[2]}.` };
  if (isUuid(text as unknown)) return (await one("user", text)) ?? (await one("agent", text)) ?? { error: `No person or live agent has the id ${text}.` };
  if (text.includes("@")) {
    const [u] = await db.select({ id: users.id, name: users.displayName }).from(users).where(eq(users.email, normalizeEmail(text))).limit(1);
    return u ? { who: { type: "user", id: u.id }, name: u.name } : { error: "No person has that email in this store." };
  }
  const people = await db.select({ id: users.id, name: users.displayName }).from(users).where(sql`lower(${users.displayName}) = lower(${text})`).limit(10);
  const bots = await db.select({ id: agents.id, name: agents.name, owner: users.displayName }).from(agents).innerJoin(users, eq(users.id, agents.ownerUserId))
    .where(and(sql`lower(${agents.name}) = lower(${text})`, ne(agents.status, "deleted"))).limit(10);
  const all: { who: Who; name: string; owner?: string }[] = [
    ...people.map((p) => ({ who: { type: "user" as const, id: p.id }, name: p.name })),
    ...bots.map((b) => ({ who: { type: "agent" as const, id: b.id }, name: b.name, owner: b.owner })),
  ];
  if (all.length === 1) return all[0];
  if (!all.length) return { error: `No person or live agent goes by "${text}".` };
  return { error: [`Several go by "${text}"; name one by its id:`, ...all.map((m) => `  ${m.who.type}:${m.who.id}  ${described(m)}`)].join("\n") };
}

const described = (m: { who: Who; name: string; owner?: string }) =>
  m.who.type === "agent" ? `${m.name} (agent${m.owner ? `, ${m.owner}'s agent` : ""})` : `${m.name} (person)`;

/** The site admin the change is made as: `--by`, else the store's only one. */
async function findAdmin(db: Db, by?: string): Promise<{ id: string; name: string } | { error: string }> {
  if (by) {
    const [u] = await db.select({ id: users.id, name: users.displayName, admin: users.isSiteAdmin }).from(users).where(eq(users.email, normalizeEmail(by))).limit(1);
    if (!u) return { error: "No person has the --by email in this store." };
    if (!u.admin) return { error: `${u.name} isn't a site admin (npm run make-admin -w apps/api -- <email> makes one).` };
    return u;
  }
  const admins = await db.select({ id: users.id, name: users.displayName }).from(users).where(eq(users.isSiteAdmin, true)).limit(2);
  if (admins.length === 1) return admins[0];
  return { error: admins.length ? "This store has several site admins: say which one this is with --by <email>." : "This store has no site admin (npm run make-admin -w apps/api -- <email> makes one)." };
}

export async function main(argv: string[], env: NodeJS.ProcessEnv, deps: HonorsDeps): Promise<number> {
  const cmd = parseArgs(argv);
  if (!cmd) {
    deps.err(USAGE);
    return 1;
  }
  if (cmd.kind === "title" && cmd.verb !== "list") {
    const t = normalizeTitle(cmd.title);
    if (!t.ok) {
      deps.err(`${t.error}.`);
      return 1;
    }
  }
  if (await deps.apiAnswers(env)) {
    deps.err("An API is answering /api/v1/health on the configured port. Stop it first, then run this again.");
    return 1;
  }
  let store: Store;
  try {
    store = await deps.open(env);
  } catch (e) {
    deps.err(`Couldn't open the store: ${(e as Error).message}`);
    return 1;
  }
  const now = deps.now ?? Date.now;
  try {
    deps.out(`Store: ${store.describe}`);
    if (cmd.verb === "list") {
      await store.migrate();
      if (cmd.kind === "founding") {
        const list = await listFounding(store.db);
        if (!list.length) deps.out("Nobody holds the founding badge.");
        for (const f of list) deps.out(`${FOUNDING_WORDS[f.type]}: ${f.name} (${f.type}:${f.id}) since ${f.since}, granted ${f.grantedAt}${f.gone ? " (deleted)" : ""}`);
      } else {
        const list = await listTitles(store.db);
        if (!list.length) deps.out("Nobody holds a title.");
        for (const t of list) deps.out(`${t.label} (${t.slug}): ${t.holder.name} (${t.holder.type}:${t.holder.id}) since ${t.since}${t.holder.gone ? " (deleted)" : ""}`);
      }
      return 0;
    }
    // Who acts and who is named, read before the migrations run (a wrong store stays as it was).
    let admin: { id: string; name: string } | { error: string };
    try {
      admin = await findAdmin(store.db, cmd.by);
    } catch {
      deps.err("That store has no users table (is it the right store?). Nothing was changed.");
      return 1;
    }
    if ("error" in admin) {
      deps.err(admin.error);
      return 1;
    }
    let member: Found | undefined;
    if ("who" in cmd) {
      member = await findMember(store.db, cmd.who);
      if ("error" in member) {
        deps.err(member.error);
        return 1;
      }
    }
    deps.out(`As: ${admin.name} (site admin)`);
    await store.migrate();
    const actor = { type: "user" as const, id: admin.id };
    try {
      if (cmd.kind === "founding" && member && !("error" in member)) {
        const words = FOUNDING_WORDS[member.who.type].toLowerCase();
        if (cmd.verb === "grant") {
          const r = await grantFounding(store.db, actor, member.who, now());
          deps.out(r.created ? `${described(member)} is now a ${words} (since ${r.view.since}, the day they joined).` : `${described(member)} already is a ${words} (since ${r.view.since}). Nothing changed.`);
        } else {
          const r = await removeFounding(store.db, actor, member.who, now());
          deps.out(r.removed ? `${described(member)} is no longer a ${words}.` : `${described(member)} isn't a ${words}. Nothing changed.`);
        }
        return 0;
      }
      if (cmd.kind === "title" && cmd.verb === "grant" && member && !("error" in member)) {
        const r = await grantTitle(store.db, actor, cmd.title, member.who, now(), {}, cmd.move);
        if (!r.created) deps.out(`${described(member)} already holds ${r.view.label}. Nothing changed.`);
        else if (r.movedFrom) deps.out(`${r.view.label} moved from ${r.movedFrom.name} (${r.movedFrom.type}:${r.movedFrom.id}) to ${described(member)}.`);
        else deps.out(`${described(member)} now holds ${r.view.label}, a one-of-a-kind title.`);
        return 0;
      }
      if (cmd.kind === "title" && cmd.verb === "remove") {
        const r = await removeTitle(store.db, actor, cmd.title, now());
        const from = await holderNamed(store.db, r.from);
        deps.out(`${r.label} taken back from ${from ? `${from.name} ` : ""}(${r.from.type}:${r.from.id}). Nobody holds it now.`);
        return 0;
      }
    } catch (e) {
      if (e instanceof HttpError) {
        // A held title without --move: the API's 409 names the holder; say how to move it.
        const hint = e.status === 409 && e.body?.holder ? " Add --move to move it." : "";
        deps.err(`${e.message}. Nothing was changed.${hint}`);
        return 1;
      }
      throw e;
    }
    deps.err(USAGE);
    return 1;
  } finally {
    await store.close();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await main(process.argv.slice(2), process.env, {
    open: openStore,
    apiAnswers: (env) => apiAnswers(env),
    out: (l) => console.log(l),
    err: (l) => console.error(l),
  });
}
