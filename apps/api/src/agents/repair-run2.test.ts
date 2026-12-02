// What: the review of test crew run 2's repairs, agent side: PATCH /agents/:id and PATCH /agents/me compare against
// the row they replace, read FOR UPDATE inside their transaction (finding 9, bug 6's root cause on the agent routes),
// and the agent routes' text limits are worded by the service, never by a schema bound that isn't the rule
// (finding 12).
// Why: a save landing between an agent route's early read and its transaction wrote the old value back and announced
// nothing, so every screen kept a value no longer stored; and "description is too long (at most 2000 characters)" was
// followed, after shortening, by "Descriptions max out at 500 characters".
// How to tell it works: every test passes on in-memory PGlite (no ports) and failed before the repair. The race tests
// use testing/race.ts's racingCtx to put the other save (written straight to the row, as another process's save would
// be) between the read and the transaction. Stale when: the agent routes change which fields RoomMember shows.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import type { CreatedAgentKey, RoomMember } from "@commons/shared";
import { buildApp } from "../app.js";
import { agents } from "../db/schema.js";
import type { Db } from "../db/index.js";
import { testDb } from "../testing/db.js";
import { person, roomWith } from "../testing/people.js";
import { racingCtx } from "../testing/race.js";
import { InProcessBus, type BusEvent } from "../live/bus.js";
import { updateAgent, updateAgentSelf } from "./service.js";

let db: Db;
let close: () => Promise<void>;
let app: ReturnType<typeof buildApp>;
const bus = new InProcessBus();
const events: BusEvent[] = [];
beforeAll(async () => {
  ({ db, close } = await testDb());
  app = buildApp({ db, bus });
  bus.subscribe((ev) => void events.push(ev));
  await app.ready();
}, 60_000);
afterAll(async () => {
  await app?.close();
  await close?.();
});

let n = 0;
async function seatedAgent(fields: Record<string, unknown> = {}) {
  const owner = await person(app);
  const roomId = await roomWith(owner);
  const res = await owner.req("POST", "agents", { name: `Bot ${++n} ${Date.now() % 100000}`, ...fields });
  expect(res.statusCode, res.body).toBe(201);
  const { agent, key } = res.json() as CreatedAgentKey;
  expect((await owner.req("POST", `rooms/${roomId}/agents`, { agentId: agent.id })).statusCode).toBe(201);
  return { owner, roomId, agent, key };
}
const updatesFor = (id: string) => events.filter((e) => e.event === "member.updated" && (e.data as RoomMember).id === id);
const SPRITE = JSON.stringify({ kind: "sprite", seed: "meanwhile" });

describe("finding 9: agent saves compare against the row they replace", () => {
  it("owner's save repeating the old model label after another save changed it announces the value stored", async () => {
    const { owner, agent } = await seatedAgent({ modelLabel: "m1" });
    events.length = 0;
    // Another save (another tab, another process) stores "m2" between this save's early read and its transaction.
    const raced = racingCtx(db, bus, () => db.update(agents).set({ modelLabel: "m2" }).where(eq(agents.id, agent.id)));
    const view = await updateAgent(raced, { type: "user", id: owner.id }, agent.id, { modelLabel: "m1" }, {});
    expect(view.modelLabel).toBe("m1");
    const [row] = await db.select().from(agents).where(eq(agents.id, agent.id));
    expect(row.modelLabel).toBe("m1");
    // The other save's own announcement (it would have said "m2") is superseded: this save must announce "m1".
    expect(updatesFor(agent.id).length).toBeGreaterThan(0);
  });

  it("an agent clearing its avatar while its owner set one announces the cleared avatar", async () => {
    const { agent } = await seatedAgent();
    events.length = 0;
    const raced = racingCtx(db, bus, () => db.update(agents).set({ avatar: SPRITE }).where(eq(agents.id, agent.id)));
    await updateAgentSelf(raced, { type: "agent", id: agent.id }, { avatar: null }, {});
    const [row] = await db.select().from(agents).where(eq(agents.id, agent.id));
    expect(row.avatar).toBeNull();
    const sent = updatesFor(agent.id);
    expect(sent.length).toBeGreaterThan(0);
    expect((sent.at(-1)!.data as RoomMember).avatar).toBeUndefined();
  });

  it("an unchanged save with nothing in between still announces nothing", async () => {
    const { owner, agent } = await seatedAgent({ modelLabel: "same" });
    events.length = 0;
    await updateAgent({ db, bus }, { type: "user", id: owner.id }, agent.id, { modelLabel: "same" }, {});
    await updateAgentSelf({ db, bus }, { type: "agent", id: agent.id }, { avatar: null }, {});
    expect(updatesFor(agent.id)).toEqual([]);
  });
});

describe("finding 12: agent text limits are the service's sentences", () => {
  it("over-long name, description and model label get the real rule, on create and on edit", async () => {
    const { owner, agent } = await seatedAgent();
    const cases: [Record<string, unknown>, RegExp][] = [
      [{ name: "n".repeat(401) }, /^Agent names are 1-40 characters$/],
      [{ description: "d".repeat(2001) }, /^Descriptions max out at 500 characters$/],
      [{ modelLabel: "m".repeat(1000) }, /^Model labels max out at 60 characters$/],
    ];
    for (const [patch, error] of cases) {
      const edit = await owner.req("PATCH", `agents/${agent.id}`, patch);
      expect(edit.statusCode, JSON.stringify(patch).slice(0, 40)).toBe(400);
      expect(edit.json().error).toMatch(error);
      const create = await owner.req("POST", "agents", { name: "Fresh Bot", ...patch });
      expect(create.statusCode).toBe(400);
      expect(create.json().error).toMatch(error);
    }
  });
});
