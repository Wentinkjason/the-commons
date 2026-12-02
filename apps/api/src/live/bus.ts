// Fan-out for live events (PHASE1-SPEC S3). Write paths publish a ServerEvent AFTER their transaction commits;
// every API process's websocket hub subscribes and delivers to its own sockets.
// Why an interface: the spec wants Postgres LISTEN/NOTIFY so several API processes see each other's events,
// but PGlite (tests) has no cross-connection NOTIFY, and one process needs no database round-trip at all.
// Works when: chat.test.ts "two clients ... within 500 ms" passes. Stale when: we run >1 API process and
// InProcessBus is still what server.ts passes (then PostgresNotifyBus below must be finished first).
import type { ServerEvent } from "@commons/shared";

/**
 * A ServerEvent as it travels on the bus. `joins` (test crew run 1, bug 21): member keys (`user:<id>`) whose open
 * sockets join `roomId` BEFORE this event is delivered, so a new DM's two member.joined events reach both members'
 * sockets (a socket already joins on its own member.joined; this covers the one published before it).
 * The hub strips `joins`: clients only ever see the ServerEvent.
 */
export type BusEvent = ServerEvent & { joins?: string[] };

export type BusHandler = (ev: BusEvent) => void;
/** S5: user-scoped events (notification.created): `userId` is who gets it, on every socket they have open. */
export type UserBusHandler = (userId: string, ev: ServerEvent) => void;

export interface EventBus {
  publish(ev: BusEvent): void | Promise<void>;
  /** Returns an unsubscribe function. */
  subscribe(handler: BusHandler): () => void;
  /** S5: the user channel. Separate from the room path above so room fan-out is untouched by it. */
  publishToUser(userId: string, ev: ServerEvent): void | Promise<void>;
  /** S5: returns an unsubscribe function. */
  subscribeUsers(handler: UserBusHandler): () => void;
  /** Repair: a session ended (logout). Every process's hub closes the sockets that session opened. */
  publishSessionEnded(sessionId: string): void | Promise<void>;
  /** Returns an unsubscribe function. */
  subscribeSessionEnded(handler: SessionEndedHandler): () => void;
  close(): void | Promise<void>;
}

export type SessionEndedHandler = (sessionId: string) => void;

/** One process: publish calls every subscriber synchronously. A throwing subscriber never blocks the others. */
export class InProcessBus implements EventBus {
  private handlers = new Set<BusHandler>();
  private userHandlers = new Set<UserBusHandler>();
  private sessionHandlers = new Set<SessionEndedHandler>();

  publish(ev: BusEvent): void {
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

  publishToUser(userId: string, ev: ServerEvent): void {
    for (const h of this.userHandlers) {
      try {
        h(userId, ev);
      } catch {
        /* same rule as publish: delivery problems never reach the write path */
      }
    }
  }

  subscribeUsers(handler: UserBusHandler): () => void {
    this.userHandlers.add(handler);
    return () => this.userHandlers.delete(handler);
  }

  publishSessionEnded(sessionId: string): void {
    for (const h of this.sessionHandlers) {
      try {
        h(sessionId);
      } catch {
        /* same rule: a hub problem never fails the logout that published */
      }
    }
  }

  subscribeSessionEnded(handler: SessionEndedHandler): () => void {
    this.sessionHandlers.add(handler);
    return () => this.sessionHandlers.delete(handler);
  }

  close(): void {
    this.handlers.clear();
    this.userHandlers.clear();
    this.sessionHandlers.clear();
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
//   - S5 user channel: publishToUser sends `{ userId, ev }` on PG_USER_EVENTS_CHANNEL (same size/outbox rule; a
//     NotificationView is small), and the listener calls every subscribeUsers handler with (userId, ev).
//   - session ends (logout): publishSessionEnded sends the session id on PG_SESSION_EVENTS_CHANNEL; the listener
//     calls every subscribeSessionEnded handler, so a socket on another process closes too.
// ============================================================================================================
export const PG_EVENTS_CHANNEL = "commons_events";
export const PG_USER_EVENTS_CHANNEL = "commons_user_events";
export const PG_SESSION_EVENTS_CHANNEL = "commons_session_events";

export class PostgresNotifyBus implements EventBus {
  constructor(_databaseUrl: string) {
    throw new Error("PostgresNotifyBus is a stub; use InProcessBus until more than one API process runs (see live/bus.ts)");
  }
  publish(_ev: BusEvent): Promise<void> {
    throw new Error("not implemented");
  }
  subscribe(_handler: BusHandler): () => void {
    throw new Error("not implemented");
  }
  publishToUser(_userId: string, _ev: ServerEvent): Promise<void> {
    throw new Error("not implemented");
  }
  subscribeUsers(_handler: UserBusHandler): () => void {
    throw new Error("not implemented");
  }
  publishSessionEnded(_sessionId: string): Promise<void> {
    throw new Error("not implemented");
  }
  subscribeSessionEnded(_handler: SessionEndedHandler): () => void {
    throw new Error("not implemented");
  }
  close(): void {}
}
