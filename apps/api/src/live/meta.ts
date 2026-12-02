// What: eventMeta(db, message), the EventMeta (live/bus.ts) a message or reaction event carries beside it on the bus:
// when the message was posted, who wrote it, every member its message_mentions rows name, who wrote the message it
// replies to, and the same four facts about that parent.
// Why: PHASE2-SPEC A4a. The hub shows an agent socket a message, edit, delete or reaction only when core/access.ts
// isVisible (the JavaScript twin of the visibleSql every REST read joins) says the agent's scope shows that message,
// and drops `replyTo` when the parent is hidden. Those facts are read here from the committed rows, once per event,
// so the hub never queries per socket. Meta is never part of the serialised event.
// How to tell it works: live/agents-live.test.ts (each scope's fixture: messages before and after the join, mentions by
// id, a reply to the agent's own message, a reply to a hidden one; edits and reactions on hidden messages).
// What makes it stale: anything new that makes a message visible (a new scope, a new kind of mention) must reach this
// meta too, or isVisible and visibleSql disagree for events (core/access.ts says the same from its side).
import { eq } from "drizzle-orm";
import type { Db } from "../db/index.js";
import { messageMentions, messages } from "../db/schema.js";
import type { VisibilityMeta } from "../core/access.js";
import type { EventMeta } from "./bus.js";

type MessageRow = Pick<typeof messages.$inferSelect, "id" | "createdAt" | "authorType" | "authorId" | "replyTo">;

const key = (type: string, id: string) => `${type}:${id}`;

async function factsOf(db: Db, m: MessageRow): Promise<VisibilityMeta> {
  const [mentioned, parent] = await Promise.all([
    db.select({ type: messageMentions.memberType, id: messageMentions.memberId }).from(messageMentions).where(eq(messageMentions.messageId, m.id)),
    m.replyTo
      ? db.select({ authorType: messages.authorType, authorId: messages.authorId }).from(messages).where(eq(messages.id, m.replyTo)).limit(1)
      : Promise.resolve([]),
  ]);
  return {
    createdAt: m.createdAt,
    authorKey: key(m.authorType, m.authorId),
    mentions: mentioned.map((r) => key(r.type, r.id)),
    replyToAuthorKey: parent[0] ? key(parent[0].authorType, parent[0].authorId) : null,
  };
}

/** The meta for an event about `m` (and about its parent, when it replies to one). Read after commit. */
export async function eventMeta(db: Db, m: MessageRow): Promise<EventMeta> {
  const own = await factsOf(db, m);
  if (!m.replyTo) return { ...own, parent: null };
  const [parent] = await db
    .select({ id: messages.id, createdAt: messages.createdAt, authorType: messages.authorType, authorId: messages.authorId, replyTo: messages.replyTo })
    .from(messages)
    .where(eq(messages.id, m.replyTo))
    .limit(1);
  return { ...own, parent: parent ? await factsOf(db, parent) : null };
}
