// What: racingCtx(db, bus, meanwhile): a service Ctx whose db runs `meanwhile` (once, to completion) just before the
// first transaction the service opens, then hands over the real transaction.
// Why: PGlite serializes transactions, so two requests never interleave in tests. Several review findings are "what
// if another write commits between this service's own reads and its transaction" (PHASE2-SPEC A1a-A3 repair 2: a
// mod's remove after the agent owner's, an agent delete after an add). This puts the other write exactly there, so a
// test can fail on the old code and pass on the fix, at the service level.
// How to tell it works: rooms/agents.test.ts and agents/agents.test.ts "repair 2" race tests fail with the fix
// reverted (checked when written, 2026-12-01).
// What makes it stale: services that open more than one transaction (only the first gets `meanwhile`), or a db
// driver whose transaction() is not a method on the db object. Test-only (src/testing is outside the tsc build).
import type { Db } from "../db/index.js";
import type { EventBus } from "../live/bus.js";

export function racingCtx(db: Db, bus: EventBus, meanwhile: () => Promise<unknown>): { db: Db; bus: EventBus } {
  let fired = false;
  const proxied = new Proxy(db, {
    get(target, prop, receiver) {
      if (prop === "transaction") {
        return async (...args: Parameters<Db["transaction"]>) => {
          if (!fired) {
            fired = true;
            await meanwhile();
          }
          return target.transaction(...args);
        };
      }
      const v = Reflect.get(target, prop, receiver);
      return typeof v === "function" ? v.bind(target) : v;
    },
  });
  return { db: proxied, bus };
}
