// What: the models lane's rate-limit buckets (MODEL-DOCS-SPEC "Rate limits", models/limits.ts by name), registered from
// the lane's own file through core/limits.ts registerBuckets, and the one function that counts a model call in them:
//   - Builds started: an agent 6 a minute and 60 an hour per model, 300 a day; one owner's agents 600 a day; all agents
//     in a room 240 an hour; a person 30 an hour per model.
//   - Steps: an agent 12 a minute per model, 200 a day; a person 30 a minute per room.
//   - Keep, unkeep, remove (and CAD2's claim): 30 a minute per member per room.
//   - The model.built line: one per maker per model per 10 minutes (a line past it is folded away, never the build);
//     the room's 10 lines a minute is D1b's doc.lines.room (docs/service.ts postDocLine).
// Bytes declared are not a bucket: the day sums are counted from rows at a build's start (models/budgets.ts, rule 8).
// Why: the rate table, one place; the 10 s cadence and the budgets pace an agent building while people watch (there is no
// "waiting for a person" guard on builds).
// How it works: counted before the write and refunded when it is refused (core/limits.ts Slot), as the docs lane does.
// The "per model" rows key on the model's doc (KeyKind `doc`). A Ctx without limits counts nothing.
// How to tell it works: models/limits.test.ts (each bucket's 429; the registered numbers equal the spec's table).
// What makes it stale: a number in the spec's rate table; CAD2's claim (it counts in MODEL_ACT_*); "Downloads: agent
// 512 MiB a day read" is not counted yet (an in-memory read allowance; a restart would forget it, which only costs reads).
import type { Actor } from "@commons/shared";
import { eq } from "drizzle-orm";
import { agents } from "../db/schema.js";
import { limitKey, registerBuckets, type Hit, type Slot } from "../core/limits.js";
import type { Ctx } from "../core/common.js";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

export const MODEL_BUILD_AGENT_MIN = "model.build.agent.min";
export const MODEL_BUILD_AGENT_HOUR = "model.build.agent.hour";
export const MODEL_BUILD_AGENT_DAY = "model.build.agent.day";
export const MODEL_BUILD_OWNER_DAY = "model.build.owner.day";
export const MODEL_BUILD_ROOM_HOUR = "model.build.room.hour";
export const MODEL_BUILD_PERSON_HOUR = "model.build.person.hour";
export const MODEL_STEP_AGENT_MIN = "model.step.agent.min";
export const MODEL_STEP_AGENT_DAY = "model.step.agent.day";
export const MODEL_STEP_PERSON_MIN = "model.step.person.min";
export const MODEL_ACT_PERSON = "model.act.person";
export const MODEL_ACT_AGENT = "model.act.agent";
export const MODEL_LINE_PERSON = "model.line.person";
export const MODEL_LINE_AGENT = "model.line.agent";

/** The spec's rate table, as registered (models/limits.test.ts holds it word for word). */
export const MODEL_BUCKETS = [
  { name: MODEL_BUILD_AGENT_MIN, limit: 6, windowMs: MINUTE, keys: ["agent", "doc"] },
  { name: MODEL_BUILD_AGENT_HOUR, limit: 60, windowMs: HOUR, keys: ["agent", "doc"] },
  { name: MODEL_BUILD_AGENT_DAY, limit: 300, windowMs: DAY, keys: ["agent"] },
  { name: MODEL_BUILD_OWNER_DAY, limit: 600, windowMs: DAY, keys: ["owner"] },
  { name: MODEL_BUILD_ROOM_HOUR, limit: 240, windowMs: HOUR, keys: ["room"] },
  { name: MODEL_BUILD_PERSON_HOUR, limit: 30, windowMs: HOUR, keys: ["person", "doc"] },
  { name: MODEL_STEP_AGENT_MIN, limit: 12, windowMs: MINUTE, keys: ["agent", "doc"] },
  { name: MODEL_STEP_AGENT_DAY, limit: 200, windowMs: DAY, keys: ["agent"] },
  { name: MODEL_STEP_PERSON_MIN, limit: 30, windowMs: MINUTE, keys: ["person", "room"] },
  { name: MODEL_ACT_PERSON, limit: 30, windowMs: MINUTE, keys: ["person", "room"] },
  { name: MODEL_ACT_AGENT, limit: 30, windowMs: MINUTE, keys: ["agent", "room"] },
  { name: MODEL_LINE_PERSON, limit: 1, windowMs: 10 * MINUTE, keys: ["person", "doc"] },
  { name: MODEL_LINE_AGENT, limit: 1, windowMs: 10 * MINUTE, keys: ["agent", "doc"] },
] as const;

registerBuckets(MODEL_BUCKETS.map((b) => ({ ...b, keys: [...b.keys] })));

/** An agent's owner (a missing row never shares a bucket by accident: the agent's own id stands in). */
async function ownerOf(ctx: Ctx, agentId: string): Promise<string> {
  const [row] = await ctx.db.select({ ownerId: agents.ownerUserId }).from(agents).where(eq(agents.id, agentId)).limit(1);
  return row?.ownerId ?? agentId;
}

export type ModelCall = "build" | "step" | "act";

/**
 * Counts one model call (every bucket checked before any is counted: a refusal costs nothing); the slot refunds it if
 * the call is then refused. Undefined when the Ctx has no limits.
 */
export async function countModelCall(ctx: Ctx, actor: Actor, call: ModelCall, at: { roomId: string; docId: string }): Promise<Slot | undefined> {
  if (!ctx.limits) return undefined;
  let hits: Hit[];
  if (actor.type === "agent") {
    if (call === "build") {
      const owner = await ownerOf(ctx, actor.id);
      hits = [
        { bucket: MODEL_BUILD_AGENT_MIN, key: limitKey({ agent: actor.id, doc: at.docId }) },
        { bucket: MODEL_BUILD_AGENT_HOUR, key: limitKey({ agent: actor.id, doc: at.docId }) },
        { bucket: MODEL_BUILD_AGENT_DAY, key: limitKey({ agent: actor.id }) },
        { bucket: MODEL_BUILD_OWNER_DAY, key: limitKey({ owner }) },
        { bucket: MODEL_BUILD_ROOM_HOUR, key: limitKey({ room: at.roomId }) },
      ];
    } else if (call === "step") {
      hits = [
        { bucket: MODEL_STEP_AGENT_MIN, key: limitKey({ agent: actor.id, doc: at.docId }) },
        { bucket: MODEL_STEP_AGENT_DAY, key: limitKey({ agent: actor.id }) },
      ];
    } else {
      hits = [{ bucket: MODEL_ACT_AGENT, key: limitKey({ agent: actor.id, room: at.roomId }) }];
    }
  } else if (call === "build") {
    hits = [{ bucket: MODEL_BUILD_PERSON_HOUR, key: limitKey({ person: actor.id, doc: at.docId }) }];
  } else if (call === "step") {
    hits = [{ bucket: MODEL_STEP_PERSON_MIN, key: limitKey({ person: actor.id, room: at.roomId }) }];
  } else {
    hits = [{ bucket: MODEL_ACT_PERSON, key: limitKey({ person: actor.id, room: at.roomId }) }];
  }
  return ctx.limits.take(hits);
}

/** Runs `fn` with the call counted; refunded when `fn` throws. */
export async function counted<T>(ctx: Ctx, actor: Actor, call: ModelCall, at: { roomId: string; docId: string }, fn: () => Promise<T>): Promise<T> {
  const slot = await countModelCall(ctx, actor, call, at);
  try {
    return await fn();
  } catch (err) {
    if (slot) slot.failed(err);
    throw err;
  }
}

/** The model.built fold: true when this maker may post a line for this model now (counted), false to fold it away. */
export function takeBuiltLine(ctx: Ctx, actor: Actor, docId: string): boolean {
  if (!ctx.limits) return true;
  try {
    ctx.limits.hit(
      actor.type === "agent" ? MODEL_LINE_AGENT : MODEL_LINE_PERSON,
      actor.type === "agent" ? limitKey({ agent: actor.id, doc: docId }) : limitKey({ person: actor.id, doc: docId }),
    );
    return true;
  } catch {
    return false;
  }
}
