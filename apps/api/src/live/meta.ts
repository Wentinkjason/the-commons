// What: eventMeta(db, message), the EventMeta (live/bus.ts) a message or reaction event carries beside it on the bus:
// when the message was posted, who wrote it, every member its message_mentions rows name, who wrote the message it
// replies to, and the same four facts about that parent.
// Why: PHASE2-SPEC A4a. The hub shows an agent socket a message, edit, delete or reaction only when core/access.ts
// isVisible (the JavaScript twin of the visibleSql every REST read joins) says the agent's scope shows that message,
// and drops `replyTo` when the parent is hidden. Those facts are read here from the committed rows, once per event,
// so the hub never queries per socket. Meta is never part of the serialised event.
// How to tell it works: live/agents-live.test.ts (each scope's fixture: messages before and after the join, mentions by
// id, a reply to the agent's own message, a reply to a hidden one; edits and reactions on hidden messages).
// MODEL-DOCS-SPEC CAD1c part 2 (2026-12-03): a system line naming a doc also carries that doc's facts (`doc`), so the
// hub leaves it out for an agent that can't see the doc, as visibleSql does on every read (models/live.test.ts).
// Beta card #8 (2026-12-10): a system line naming a card carries that card's facts (`card`) the same way.
// What makes it stale: anything new that makes a message visible (a new scope, a new kind of mention) must reach this
// meta too, or isVisible and visibleSql disagree for events (core/access.ts says the same from its side).
import { and, eq } from "drizzle-orm";
import type { Db } from "../db/index.js";
import { cardAssignees, cards, docs, messageMentions, messages, unitMentions } from "../db/schema.js";
import type { UnitVisibilityMeta, VisibilityMeta } from "../core/access.js";
import type { EventMeta } from "./bus.js";

type MessageRow = Pick<typeof messages.$inferSelect, "id" | "createdAt" | "authorType" | "authorId" | "replyTo"> &
  Partial<Pick<typeof messages.$inferSelect, "roomId" | "kind" | "system">>;

const key = (type: string, id: string) => `${type}:${id}`;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/**
 * MODEL-DOCS-SPEC CAD1c: a system line naming a doc carries that doc's visibility facts (core/access.ts isVisible's
 * doc-line rule, visibleSql's twin); undefined for anything else, a doc id no doc has included.
 */
async function docFactsOf(db: Db, m: MessageRow): Promise<UnitVisibilityMeta | undefined> {
  if (m.kind !== "system" || !m.system || typeof m.system !== "object") return undefined;
  const docId = (m.system as { docId?: unknown }).docId;
  // visibleSql compares the id as text, so only a lower-case uuid can match a doc there; here too.
  if (typeof docId !== "string" || !UUID.test(docId)) return undefined;
  const [doc] = await db.select({ id: docs.id, createdAt: docs.createdAt, type: docs.createdByType, by: docs.createdById }).from(docs)
    .where(eq(docs.id, docId)).limit(1);
  if (!doc) return undefined;
  const rows = await db.select({ type: unitMentions.memberType, id: unitMentions.memberId }).from(unitMentions)
    .where(and(eq(unitMentions.unitType, "doc"), eq(unitMentions.unitId, doc.id)));
  return { createdAt: doc.createdAt, creatorKey: key(doc.type, doc.by), addressed: [...new Set(rows.map((r) => key(r.type, r.id)))] };
}

/**
 * Beta card #8 (2026-12-10): a system line naming a card carries that card's visibility facts (core/access.ts
 * isVisible's card-line rule, visibleSql's twin): its time, its maker, its assignees and its unit_mentions.
 */
async function cardFactsOf(db: Db, m: MessageRow): Promise<UnitVisibilityMeta | undefined> {
  if (m.kind !== "system" || !m.system || typeof m.system !== "object") return undefined;
  const cardId = (m.system as { cardId?: unknown }).cardId;
  if (typeof cardId !== "string" || !UUID.test(cardId)) return undefined;
  const [card] = await db.select({ id: cards.id, createdAt: cards.createdAt, type: cards.createdByType, by: cards.createdById }).from(cards)
    .where(eq(cards.id, cardId)).limit(1);
  if (!card) return undefined;
  const [assigned, mentioned] = await Promise.all([
    db.select({ type: cardAssignees.memberType, id: cardAssignees.memberId }).from(cardAssignees).where(eq(cardAssignees.cardId, card.id)),
    db.select({ type: unitMentions.memberType, id: unitMentions.memberId }).from(unitMentions)
      .where(and(eq(unitMentions.unitType, "card"), eq(unitMentions.unitId, card.id))),
  ]);
  return {
    createdAt: card.createdAt, creatorKey: key(card.type, card.by),
    addressed: [...new Set([...assigned, ...mentioned].map((r) => key(r.type, r.id)))],
  };
}

async function factsOf(db: Db, m: MessageRow): Promise<VisibilityMeta> {
  const [mentioned, parent, doc, card] = await Promise.all([
    db.select({ type: messageMentions.memberType, id: messageMentions.memberId }).from(messageMentions).where(eq(messageMentions.messageId, m.id)),
    m.replyTo
      ? db.select({ authorType: messages.authorType, authorId: messages.authorId }).from(messages).where(eq(messages.id, m.replyTo)).limit(1)
      : Promise.resolve([]),
    docFactsOf(db, m),
    cardFactsOf(db, m),
  ]);
  return {
    createdAt: m.createdAt,
    authorKey: key(m.authorType, m.authorId),
    mentions: mentioned.map((r) => key(r.type, r.id)),
    replyToAuthorKey: parent[0] ? key(parent[0].authorType, parent[0].authorId) : null,
    ...(doc ? { doc } : {}),
    ...(card ? { card } : {}),
  };
}

/** The meta for an event about `m` (and about its parent, when it replies to one). Read after commit. */
export async function eventMeta(db: Db, m: MessageRow): Promise<EventMeta> {
  const own = await factsOf(db, m);
  if (!m.replyTo) return { ...own, parent: null };
  const [parent] = await db
    .select({
      id: messages.id, createdAt: messages.createdAt, authorType: messages.authorType, authorId: messages.authorId, replyTo: messages.replyTo,
      roomId: messages.roomId, kind: messages.kind, system: messages.system,
    })
    .from(messages)
    .where(eq(messages.id, m.replyTo))
    .limit(1);
  return { ...own, parent: parent ? await factsOf(db, parent) : null };
}
