// Fan-out for live events (PHASE1-SPEC S3). Write paths publish a ServerEvent AFTER their transaction commits;
// every API process's websocket hub subscribes and delivers to its own sockets.
// Why an interface: the spec wants Postgres LISTEN/NOTIFY so several API processes see each other's events,
// but PGlite (tests) has no cross-connection NOTIFY, and one process needs no database round-trip at all.
// Works when: chat.test.ts "two clients ... within 500 ms" passes. Stale when: we run >1 API process and
// InProcessBus is still what server.ts passes (then PostgresNotifyBus below must be finished first).
import type { ServerEvent } from "@commons/shared";

export type BusHandler = (ev: ServerEvent) => void;

export interface EventBus {
  publish(ev: ServerEvent): void | Promise<void>;
  /** Returns an unsubscribe function. */
  subscribe(handler: BusHandler): () => void;
  close(): void | Promise<void>;
}

/** One process: publish calls every subscriber synchronously. A throwing subscriber never blocks the others. */
export class InProcessBus implements EventBus {
  private handlers = new Set<BusHandler>();

  publish(ev: ServerEvent): void {
    for (const h of this.handlers) {
      try {
        h(ev);
      } catch {
        /* a broken socket handler must not break the write path that published */
      }
    }
  }

  subscribe(handler: BusHandler): () => void {
    this.handlers.add(handler);
    return () => this.handlers.delete(handler);
  }

  close(): void {
    this.handlers.clear();
  }
}

// ============================================================================================================
// STUB -- PostgresNotifyBus (production, more than one API process). NOT IMPLEMENTED; nothing constructs it yet.
// Plan when it's needed:
//   - one dedicated postgres-js connection: sql.listen(CHANNEL, (payload) => handlers.forEach(h => h(JSON.parse(payload))))
//   - publish: `select pg_notify(CHANNEL, json)`; NOTIFY payloads cap at 8000 bytes, so events bigger than ~7.5 KB
//     (a 4000-char message body plus author + reactions can get close) go as { ref: <outbox id> } and the
//     listener re-reads the row from an `event_outbox` table (to add then).
//   - NOTIFY is transactional: publishing after commit (as the services already do) is what we want.
//   - the publisher's own process also receives its NOTIFY, so it must NOT also deliver locally (no double send).
// ============================================================================================================
export const PG_EVENTS_CHANNEL = "commons_events";

export class PostgresNotifyBus implements EventBus {
  constructor(_databaseUrl: string) {
    throw new Error("PostgresNotifyBus is a stub; use InProcessBus until more than one API process runs (see live/bus.ts)");
  }
  publish(_ev: ServerEvent): Promise<void> {
    throw new Error("not implemented");
  }
  subscribe(_handler: BusHandler): () => void {
    throw new Error("not implemented");
  }
  close(): void {}
}
