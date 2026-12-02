// What: the review of test crew run 2's repairs, room side (finding 6): POST /rooms never answers 500 for a room it
// committed, because nothing after the commit reads the database (the creator's member view for bug 7's
// member.joined is read inside the transaction).
// Why: the bug 7 fix read the member view after commit, outside publish()'s best-effort guard; a dropped connection
// there answered 500 for a room that existed, and the person's second CREATE made a second room of the same name.
// How to tell it works: passes on in-memory PGlite (no ports); failed before the repair (the read after commit threw).
// Stale when: createRoom grows another step after its transaction, or publish() stops being best-effort.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import type { RoomMember } from "@commons/shared";
import { buildApp } from "../app.js";
import { rooms } from "../db/schema.js";
import type { Db } from "../db/index.js";
import { testDb } from "../testing/db.js";
import { person } from "../testing/people.js";
import { InProcessBus, type BusEvent } from "../live/bus.js";
import { createRoom } from "./service.js";

let db: Db;
let close: () => Promise<void>;
let app: ReturnType<typeof buildApp>;
beforeAll(async () => {
  ({ db, close } = await testDb());
  app = buildApp({ db });
  await app.ready();
}, 60_000);
afterAll(async () => {
  await app?.close();
  await close?.();
});

/** A db whose every use after its first transaction has committed throws, as a dropped connection would. */
function dropsAfterCommit(real: Db): Db {
  let committed = false;
  return new Proxy(real, {
    get(target, prop, receiver) {
      if (committed) throw new Error(`connection dropped (db.${String(prop)} after commit)`);
      if (prop === "transaction") {
        return async (...args: Parameters<Db["transaction"]>) => {
          const out = await target.transaction(...args);
          committed = true;
          return out;
        };
      }
      const v = Reflect.get(target, prop, receiver);
      return typeof v === "function" ? v.bind(target) : v;
    },
  });
}

describe("finding 6: a committed room is never a 500", () => {
  it("createRoom does no database work after its commit, and still announces the creator's member.joined", async () => {
    const p = await person(app);
    const bus = new InProcessBus();
    const events: BusEvent[] = [];
    bus.subscribe((ev) => void events.push(ev));
    const name = `committed ${Date.now()}`;
    const room = await createRoom({ db: dropsAfterCommit(db), bus }, { type: "user", id: p.id }, { name, visibility: "private" }, {});
    expect(room.name).toBe(name);
    expect(await db.select().from(rooms).where(eq(rooms.id, room.id))).toHaveLength(1);
    const joined = events.find((e) => e.event === "member.joined" && e.roomId === room.id);
    expect(joined?.data as RoomMember).toMatchObject({ type: "user", id: p.id, role: "owner", name: p.name });
  });
});
