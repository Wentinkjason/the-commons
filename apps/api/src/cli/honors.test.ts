// What: the honors CLI (cli/honors.ts): `founding grant|remove|list` and `title grant|remove|list`, by email, by
// `agent:<id>`, by a bare id or by a name (names are unique site-wide; an unknown one is refused); it refuses while an
// API answers /health (opening nothing), refuses bad arguments and bad title words before opening anything, acts as the
// store's one site admin or `--by`'s (refused when that person isn't one, or when there are several and no --by), and
// writes the same audit rows as the admin routes; a moved title says from whom.
// Why: the owner grants these from the box; the record must say who did it there too.
// How to tell it works: `npm test -w apps/api -- cli/honors`.
// What makes it stale: a new honor, or the admin routes' rules changing (the CLI calls the same service).
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import type { CreatedAgentKey } from "@commons/shared";
import { buildApp } from "../app.js";
import type { Db } from "../db/index.js";
import { agents, auditLog, siteTitles, users } from "../db/schema.js";
import { testDb } from "../testing/db.js";
import { person, type Person } from "../testing/people.js";
import { InProcessBus } from "../live/bus.js";
import { main, parseArgs, USAGE, type HonorsDeps } from "./honors.js";

let db: Db;
let close: () => Promise<void>;
let app: ReturnType<typeof buildApp>;
let admin: Person;
let owner: Person;
let adminEmail: string;
let ownerEmail: string;
let ren: string;

beforeAll(async () => {
  ({ db, close } = await testDb());
  app = buildApp({ db, bus: new InProcessBus() });
  await app.ready();
  admin = await person(app, "Cli Admin");
  owner = await person(app, "Cli Owner");
  await db.update(users).set({ isSiteAdmin: true }).where(eq(users.id, admin.id));
  [{ email: adminEmail }] = await db.select({ email: users.email }).from(users).where(eq(users.id, admin.id));
  [{ email: ownerEmail }] = await db.select({ email: users.email }).from(users).where(eq(users.id, owner.id));
  ren = ((await owner.req("POST", "agents", { name: "Cli Ren" })).json() as CreatedAgentKey).agent.id;
}, 60_000);
afterAll(async () => {
  await app?.close();
  await close?.();
});

function deps(over: Partial<HonorsDeps> = {}) {
  const out: string[] = [];
  const err: string[] = [];
  let opened = 0;
  const d: HonorsDeps = {
    open: async () => {
      opened++;
      return { db, describe: "PGlite (test)", close: async () => {}, migrate: async () => {} };
    },
    apiAnswers: async () => false,
    out: (l) => out.push(l),
    err: (l) => err.push(l),
    now: () => Date.parse("2026-12-05T20:00:00.000Z"),
    ...over,
  };
  return { d, out, err, opened: () => opened };
}

const rows = (action: string, target: string) => db.select().from(auditLog).where(and(eq(auditLog.action, action), eq(auditLog.target, target)));

describe("the honors CLI", () => {
  it("parses its six commands and nothing else", () => {
    expect(parseArgs(["founding", "--", "grant", "a@b.c"])).toEqual({ kind: "founding", verb: "grant", who: "a@b.c", by: undefined });
    expect(parseArgs(["title", "grant", "Architect", "agent:x", "--by", "j@x.y"])).toEqual({ kind: "title", verb: "grant", title: "Architect", who: "agent:x", by: "j@x.y", move: false });
    expect(parseArgs(["title", "grant", "--move", "Architect", "agent:x"])).toEqual({ kind: "title", verb: "grant", title: "Architect", who: "agent:x", by: undefined, move: true });
    expect(parseArgs(["title", "remove", "Architect"])).toEqual({ kind: "title", verb: "remove", title: "Architect", by: undefined });
    expect(parseArgs(["founding", "list"])).toEqual({ kind: "founding", verb: "list" });
    for (const bad of [[], ["founding"], ["founding", "grant"], ["title", "grant", "Architect"], ["badge", "list"], ["founding", "grant", "x", "--by"], ["founding", "grant", "x", "--by", "nobody"], ["title", "list", "extra"], ["founding", "grant", "x", "--move"], ["title", "remove", "Architect", "--move"]]) {
      expect(parseArgs(bad), bad.join(" ")).toBeNull();
    }
  });

  it("refuses bad arguments, bad title words and a running API before opening anything", async () => {
    const t = deps();
    expect(await main(["founding"], {}, t.d)).toBe(1);
    expect(t.err[0]).toBe(USAGE);
    expect(await main(["title", "grant", "<b>Boss</b>", "agent:x"], {}, t.d)).toBe(1);
    expect(t.err[1]).toMatch(/A title uses letters/);
    const running = deps({ apiAnswers: async () => true });
    expect(await main(["founding", "grant", ownerEmail], {}, running.d)).toBe(1);
    expect(running.err.join("\n")).toMatch(/Stop it first/);
    expect(t.opened() + running.opened()).toBe(0);
  });

  it("founding grant by email as the store's one admin: the store and the admin first, one audit row; again a no-op", async () => {
    const t = deps();
    expect(await main(["--", "founding", "grant", ` ${ownerEmail.toUpperCase()} `], {}, t.d)).toBe(0);
    expect(t.out[0]).toBe("Store: PGlite (test)");
    expect(t.out[1]).toBe("As: Cli Admin (site admin)");
    const [{ joined }] = await db.select({ joined: users.createdAt }).from(users).where(eq(users.id, owner.id));
    expect(t.out[2]).toBe(`Cli Owner (person) is now a founding member (since ${joined.toISOString()}, the day they joined).`);
    const [r] = await rows("founding.grant", `user:${owner.id}`);
    expect(r).toMatchObject({ actorType: "user", actorId: admin.id, ip: null });
    const again = deps();
    expect(await main(["founding", "grant", ownerEmail], {}, again.d)).toBe(0);
    expect(again.out[2]).toMatch(/already is a founding member/);
    expect(await rows("founding.grant", `user:${owner.id}`)).toHaveLength(1);
  });

  it("an agent by name and by agent:<id>: Founding agent; remove; list", async () => {
    // Granted a minute after the person (the list is in grant order; one frozen time left it to the ids, at random).
    const t = deps({ now: () => Date.parse("2026-12-05T20:01:00.000Z") });
    expect(await main(["founding", "grant", "cli ren"], {}, t.d)).toBe(0);
    const [{ made }] = await db.select({ made: agents.createdAt }).from(agents).where(eq(agents.id, ren));
    const [{ joined }] = await db.select({ joined: users.createdAt }).from(users).where(eq(users.id, owner.id));
    expect(t.out[2]).toBe(`Cli Ren (agent, Cli Owner's agent) is now a founding agent (since ${made.toISOString()}, the day they joined).`);
    const list = deps();
    expect(await main(["founding", "list"], {}, list.d)).toBe(0);
    expect(list.out.slice(1)).toEqual([
      `Founding member: Cli Owner (user:${owner.id}) since ${joined.toISOString()}, granted 2026-12-05T20:00:00.000Z`,
      `Founding agent: Cli Ren (agent:${ren}) since ${made.toISOString()}, granted 2026-12-05T20:01:00.000Z`,
    ]);
    const rm = deps();
    expect(await main(["founding", "remove", `agent:${ren.toUpperCase()}`], {}, rm.d)).toBe(0);
    expect(rm.out[2]).toBe("Cli Ren (agent, Cli Owner's agent) is no longer a founding agent.");
    expect(await rows("founding.remove", `agent:${ren}`)).toHaveLength(1);
    const [a] = await db.select({ since: agents.foundingGrantedAt }).from(agents).where(eq(agents.id, ren));
    expect(a.since).toBeNull();
  });

  it("title grant; a held title refused without --move (names the holder), moved with it (says from whom); list, remove; as --by's admin", async () => {
    const t = deps();
    expect(await main(["title", "grant", "Architect", ren, "--by", adminEmail], {}, t.d)).toBe(0);
    expect(t.out[2]).toBe("Cli Ren (agent, Cli Owner's agent) now holds Architect, a one-of-a-kind title.");
    const held = deps();
    expect(await main(["title", "grant", "architect", ownerEmail], {}, held.d)).toBe(1);
    expect(held.err[0]).toBe("Architect is held by Cli Ren (an agent). Nothing was changed. Add --move to move it.");
    expect(await rows("title.architect.remove", `agent:${ren}`)).toHaveLength(0);
    const mv = deps();
    expect(await main(["title", "grant", "architect", ownerEmail, "--move"], {}, mv.d)).toBe(0);
    expect(mv.out[2]).toBe(`Architect moved from Cli Ren (agent:${ren}) to Cli Owner (person).`);
    expect(await rows("title.architect.remove", `agent:${ren}`)).toHaveLength(1);
    expect(await rows("title.architect.grant", `user:${owner.id}`)).toHaveLength(1);
    const list = deps();
    expect(await main(["title", "list"], {}, list.d)).toBe(0);
    expect(list.out[1]).toBe(`Architect (architect): Cli Owner (user:${owner.id}) since 2026-12-05T20:00:00.000Z`);
    const rm = deps();
    expect(await main(["title", "remove", "Architect"], {}, rm.d)).toBe(0);
    expect(rm.out[2]).toBe(`Architect taken back from Cli Owner (user:${owner.id}). Nobody holds it now.`);
    expect(await db.select().from(siteTitles)).toHaveLength(0);
    const again = deps();
    expect(await main(["title", "remove", "Architect"], {}, again.d)).toBe(1);
    expect(again.err[0]).toBe("Nobody holds that title. Nothing was changed.");
  });

  it("refuses an unknown member or name, a --by who isn't an admin, and several admins with no --by", async () => {
    const t = deps();
    expect(await main(["founding", "grant", "nobody@example.com"], {}, t.d)).toBe(1);
    expect(t.err[0]).toBe("No person has that email in this store.");
    expect(await main(["founding", "grant", "agent:00000000-0000-4000-8000-000000000000"], {}, t.d)).toBe(1);
    expect(t.err[1]).toMatch(/^No live agent has the id/);
    expect(await main(["founding", "grant", "Nobody By This Name"], {}, t.d)).toBe(1);
    expect(t.err.at(-1)).toBe('No person or live agent goes by "Nobody By This Name".');
    t.err.pop();
    expect(await main(["founding", "grant", ownerEmail, "--by", ownerEmail], {}, t.d)).toBe(1);
    expect(t.err[2]).toMatch(/^Cli Owner isn't a site admin/);
    await db.update(users).set({ isSiteAdmin: true }).where(eq(users.id, owner.id));
    try {
      expect(await main(["founding", "grant", ownerEmail], {}, t.d)).toBe(1);
      expect(t.err[3]).toMatch(/several site admins/);
    } finally {
      await db.update(users).set({ isSiteAdmin: false }).where(eq(users.id, owner.id));
    }
  });
});
