// Fan-out for live events (PHASE1-SPEC S3). Write paths publish a ServerEvent AFTER their transaction commits;
// every API process's websocket hub subscribes and delivers to its own sockets.
// Why an interface: the spec wants Postgres LISTEN/NOTIFY so several API processes see each other's events,
// but PGlite (tests) has no cross-connection NOTIFY, and one process needs no database round-trip at all.
// Works when: chat.test.ts "two clients ... within 500 ms" passes. Stale when: we run >1 API process and
// InProcessBus is still what server.ts passes (then PostgresNotifyBus below must be finished first).
// Phase 2 A2: a fourth channel, agent access ({agentId, reason}), published when an agent's membership or room
// permissions change (rooms/agents.ts).
// Phase 2 A4a (PHASE2-SPEC "A4a. Live", 2026-12-02), the shape S5 shipped:
//   - publish(ev, meta?): message and reaction events carry EventMeta (when the message was posted, who wrote it, who
//     it mentions, who wrote its parent) as a SECOND argument, so meta never rides the object that is serialised to a
//     socket. The hub decides an agent socket's view from it (core/access.ts isVisible); people never need it.
//   - publishToMember(key, ev): the member channel (S5's user channel, widened): key `user:<id>` or `agent:<id>`.
//   - agent.access is its own channel (publishAgentAccess), like session ends, so it can never be forwarded to a
//     socket: the hub closes that agent's sockets on it (4401 key or status, 4403 permissions or membership).
// PHASE3-SPEC D2 (2026-12-03): a fifth channel, the doc channel (publishDoc / subscribeDoc), for live co-editing's
// stored changes, resets and cursors (docs/socket.ts), kept off the room channel so it is never a ServerEvent.
// How to tell it works: live/agents-live.test.ts (no frame carries meta or agent.access) and every live/*.test.ts;
// docs/socket.test.ts for the doc channel.
// Stale when: a second API process (PostgresNotifyBus must carry meta beside the event, never inside it).
import type { ServerEvent } from "@commons/shared";
import type { UnitVisibilityMeta, VisibilityMeta } from "../core/access.js";

/**
 * A ServerEvent as it travels on the bus. `joins` (test crew run 1, bug 21): member keys (`user:<id>`) whose open
 * sockets join `roomId` BEFORE this event is delivered, so a new DM's two member.joined events reach both members'
 * sockets (a socket already joins on its own member.joined; this covers the one published before it).
 * The hub strips `joins`: clients only ever see the ServerEvent. Agents are never joined this way (A4a).
 */
export type BusEvent = ServerEvent & { joins?: string[] };

/**
 * A4a: what the hub needs to decide whether an agent may see a message or reaction event (core/access.ts isVisible),
 * about the message the event is about. `parent`: the same about the message it replies to, so a reply's `replyTo` is
 * dropped for an agent whose scope hides the parent (PHASE2-SPEC A3 repair note). Never serialised to a client.
 */
export interface EventMeta extends VisibilityMeta {
  parent?: VisibilityMeta | null;
  /**
   * 2026-12-05 (owner's call TG 36722): on a hide's message.edited only, the reason the mod gave and the keys of the
   * room's owner and mods who are people (read after commit). The hub adds it to those people's sockets' copy
   * (hub.ts withHiddenReason); the event's own data never holds it, and no agent socket ever gets it.
   */
  hiddenReason?: { reason: string; readers: string[] };
}

/**
 * PHASE3-SPEC C0b: what may ride beside an event: a message's EventMeta, or a card's or doc's UnitVisibilityMeta (when
 * it was made, who made it, who it is addressed to; core/access.ts isUnitVisible). The hub's visibility hook for the
 * event's prefix reads the second kind; neither is ever serialised to a client.
 */
export type BusMeta = EventMeta | UnitVisibilityMeta;
/** True for a message's meta (it names an author; a unit's names a creator). */
export const isMessageMeta = (m: BusMeta | undefined): m is EventMeta => !!m && "authorKey" in m;

/**
 * GAMES (TG 37158, 2026-12-04): the member-channel key that means every PERSON's sockets (never an agent's), for an
 * event about something everyone signed in may see: a public match's visibility switch (`match.visibility`, ids and
 * the new value only). Not a member key (those are `user:<id>` and `agent:<id>`), so it can't name anyone by accident.
 * The hub's deliverToMember reads it.
 */
export const EVERY_PERSON = "people:*";

export type BusHandler = (ev: BusEvent, meta?: BusMeta) => void;
/** The member channel: `key` (`user:<id>` or `agent:<id>`) is who gets it, on every socket they have open. */
export type MemberBusHandler = (key: string, ev: ServerEvent) => void;

export interface EventBus {
  /** A room event. `meta` (message and reaction events) travels beside it, never inside it. */
  publish(ev: BusEvent, meta?: BusMeta): void | Promise<void>;
  /** Returns an unsubscribe function. */
  subscribe(handler: BusHandler): () => void;
  /** S5's user channel, widened by A4a: notification.created to one member's sockets (`user:<id>` / `agent:<id>`). */
  publishToMember(key: string, ev: ServerEvent): void | Promise<void>;
  /** Returns an unsubscribe function. */
  subscribeMembers(handler: MemberBusHandler): () => void;
  /** Repair: a session ended (logout). Every process's hub closes the sockets that session opened. */
  publishSessionEnded(sessionId: string): void | Promise<void>;
  /** Returns an unsubscribe function. */
  subscribeSessionEnded(handler: SessionEndedHandler): () => void;
  /**
   * Phase 2 A2/A4a: an agent's access changed. Its own channel, like session ends, so it is never forwarded to a socket
   * as an event. The hub closes that agent's sockets on it, and the agent reconnects under the new rules.
   */
  publishAgentAccess(ev: AgentAccessEvent): void | Promise<void>;
  /** Returns an unsubscribe function. */
  subscribeAgentAccess(handler: AgentAccessHandler): () => void;
  /**
   * PHASE3-SPEC D2: live co-editing's own channel (docs/socket.ts): a stored Yjs change, a compact's reset, a cursor.
   * Never forwarded to a socket as it is: each process's DocLive turns it into frames for its own open editors.
   */
  publishDoc(ev: DocBusEvent): void | Promise<void>;
  /** Returns an unsubscribe function. */
  subscribeDoc(handler: DocBusHandler): () => void;
  close(): void | Promise<void>;
}

/**
 * D2's channel. `update`: a change stored at `version`, made in `epoch`, by `by`; `origin` is the sending socket (it
 * gets an ack, never its echo), or `rest:<actor>` for a change sent by POST (every socket gets that one), or absent
 * for a change the server wrote itself. `reset`: a compact raised the epoch. `presence`: a cursor of `socket` (server-stamped),
 * or `left` when that socket closed the doc. Bytes travel as bytes in one process (a NOTIFY bus would send them by
 * reference, see the stub below).
 */
export type DocBusEvent =
  | { kind: "update"; docId: string; roomId: string; epoch: number; version: number; update: Uint8Array; by: { type: "user" | "agent"; id: string }; origin?: string }
  | { kind: "reset"; docId: string; roomId: string; epoch: number }
  | { kind: "presence"; docId: string; epoch: number; actor: { type: "user" | "agent"; id: string }; socket: string; cursor: unknown; left?: true };
export type DocBusHandler = (ev: DocBusEvent) => void;

export type SessionEndedHandler = (sessionId: string) => void;
/**
 * Why an agent's access changed. `key`: rotated, revoked (by its owner or because it travelled in a URL), or its
 * allowed addresses changed. `status`: suspended or unsuspended (A5b publishes it). `permissions`: its room permissions
 * or role. `membership`: added, removed, blocked, left, its owner left, room policy `off`, or the agent deleted.
 */
export type AgentAccessReason = "membership" | "permissions" | "key" | "status";
/** Test crew run 3 (UX 32): `roomId` names the room whose membership or permissions changed, when it was one room. */
export interface AgentAccessEvent { agentId: string; reason: AgentAccessReason; roomId?: string }
export type AgentAccessHandler = (ev: AgentAccessEvent) => void;

/** One process: publish calls every subscriber synchronously. A throwing subscriber never blocks the others. */
export class InProcessBus implements EventBus {
  private handlers = new Set<BusHandler>();
  private memberHandlers = new Set<MemberBusHandler>();
  private sessionHandlers = new Set<SessionEndedHandler>();
  private agentAccessHandlers = new Set<AgentAccessHandler>();
  private docHandlers = new Set<DocBusHandler>();

  publish(ev: BusEvent, meta?: BusMeta): void {
    for (const h of this.handlers) {
      try {
        h(ev, meta);
      } catch {
        /* a broken socket handler must not break the write path that published */
      }
    }
  }

  subscribe(handler: BusHandler): () => void {
    this.handlers.add(handler);
    return () => this.handlers.delete(handler);
  }

  publishToMember(key: string, ev: ServerEvent): void {
    for (const h of this.memberHandlers) {
      try {
        h(key, ev);
      } catch {
        /* same rule as publish: delivery problems never reach the write path */
      }
    }
  }

  /**
   * S5's name for `publishToMember("user:<id>", ev)`, kept on this class only (not on EventBus) so the Phase 1 hub tests
   * that call it stay untouched. Write paths use publishToMember.
   */
  publishToUser(userId: string, ev: ServerEvent): void {
    this.publishToMember(`user:${userId}`, ev);
  }

  subscribeMembers(handler: MemberBusHandler): () => void {
    this.memberHandlers.add(handler);
    return () => this.memberHandlers.delete(handler);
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

  publishAgentAccess(ev: AgentAccessEvent): void {
    for (const h of this.agentAccessHandlers) {
      try {
        h(ev);
      } catch {
        /* same rule: a hub problem never fails the write that published */
      }
    }
  }

  subscribeAgentAccess(handler: AgentAccessHandler): () => void {
    this.agentAccessHandlers.add(handler);
    return () => this.agentAccessHandlers.delete(handler);
  }

  /** D2: synchronous, like publish, so a change is relayed in the order the doc's chain stored it. */
  publishDoc(ev: DocBusEvent): void {
    for (const h of this.docHandlers) {
      try {
        h(ev);
      } catch {
        /* same rule: relaying never fails the write that stored the change */
      }
    }
  }

  subscribeDoc(handler: DocBusHandler): () => void {
    this.docHandlers.add(handler);
    return () => this.docHandlers.delete(handler);
  }

  close(): void {
    this.handlers.clear();
    this.memberHandlers.clear();
    this.sessionHandlers.clear();
    this.agentAccessHandlers.clear();
    this.docHandlers.clear();
  }
}

// ============================================================================================================
// STUB -- PostgresNotifyBus (production, more than one API process). NOT IMPLEMENTED; nothing constructs it yet.
// Plan when it's needed:
//   - one dedicated postgres-js connection: sql.listen(CHANNEL, (payload) => handlers.forEach(h => h(JSON.parse(payload))))
//   - publish: `select pg_notify(CHANNEL, json)`; NOTIFY payloads cap at 8000 bytes, so events bigger than ~7.5 KB
//     (a 4000-char message body plus author + reactions can get close) go as { ref: <outbox id> } and the
//     listener re-reads the row from an `event_outbox` table (to add then).
//   - A4a: the payload is `{ ev, meta }`, and the listener calls each handler as h(ev, meta): meta stays a separate
//     argument on the receiving side too, so the hub never serialises it to a socket.
//   - NOTIFY is transactional: publishing after commit (as the services already do) is what we want.
//   - the publisher's own process also receives its NOTIFY, so it must NOT also deliver locally (no double send).
//   - member channel (S5's user channel, A4a): publishToMember sends `{ key, ev }` on PG_MEMBER_EVENTS_CHANNEL (same
//     size/outbox rule; a NotificationView is small), and the listener calls every subscribeMembers handler with (key, ev).
//   - session ends (logout): publishSessionEnded sends the session id on PG_SESSION_EVENTS_CHANNEL; the listener
//     calls every subscribeSessionEnded handler, so a socket on another process closes too.
//   - agent access (Phase 2 A2/A4a): publishAgentAccess sends {agentId, reason, roomId?} on PG_AGENT_ACCESS_CHANNEL, same shape.
//   - doc channel (PHASE3-SPEC D2): publishDoc on PG_DOC_EVENTS_CHANNEL. An update is up to 512 KB of bytes, far past
//     NOTIFY's 8,000, so it goes by reference ({docId, version}: the listener reads doc_updates' row, or the folded
//     state when the row was folded meanwhile); resets and cursors fit as they are. Order per doc follows `version`.
// ============================================================================================================
export const PG_EVENTS_CHANNEL = "commons_events";
export const PG_MEMBER_EVENTS_CHANNEL = "commons_member_events";
export const PG_SESSION_EVENTS_CHANNEL = "commons_session_events";
export const PG_AGENT_ACCESS_CHANNEL = "commons_agent_access";
export const PG_DOC_EVENTS_CHANNEL = "commons_doc_events";

export class PostgresNotifyBus implements EventBus {
  constructor(_databaseUrl: string) {
    throw new Error("PostgresNotifyBus is a stub; use InProcessBus until more than one API process runs (see live/bus.ts)");
  }
  publish(_ev: BusEvent, _meta?: BusMeta): Promise<void> {
    throw new Error("not implemented");
  }
  subscribe(_handler: BusHandler): () => void {
    throw new Error("not implemented");
  }
  publishToMember(_key: string, _ev: ServerEvent): Promise<void> {
    throw new Error("not implemented");
  }
  subscribeMembers(_handler: MemberBusHandler): () => void {
    throw new Error("not implemented");
  }
  publishSessionEnded(_sessionId: string): Promise<void> {
    throw new Error("not implemented");
  }
  subscribeSessionEnded(_handler: SessionEndedHandler): () => void {
    throw new Error("not implemented");
  }
  publishAgentAccess(_ev: AgentAccessEvent): Promise<void> {
    throw new Error("not implemented");
  }
  subscribeAgentAccess(_handler: AgentAccessHandler): () => void {
    throw new Error("not implemented");
  }
  publishDoc(_ev: DocBusEvent): Promise<void> {
    throw new Error("not implemented");
  }
  subscribeDoc(_handler: DocBusHandler): () => void {
    throw new Error("not implemented");
  }
  close(): void {}
}
