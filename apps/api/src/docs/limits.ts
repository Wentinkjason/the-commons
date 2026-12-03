// What: the docs lane's rate-limit buckets (PHASE3-SPEC "Rate limits and caps", the "Doc writes" and "Doc creates"
// rows), registered from the lane's own file as C0a planned (core/limits.ts registerBuckets), and the doc line window.
//   - A person's whole-text writes (PUT /docs/:id/text) and other changes to one doc (rename, the agentsWrite switch,
//     delete, restore): 30 a minute per person per doc.
//   - An agent's whole-text writes: 20 a minute per agent per doc and 60 a minute per agent over all docs; one owner's
//     agents together 90 a minute; all agents together 40 a minute on one doc and 120 a minute in one room.
//   - Creates: a person 30 an hour per room; an agent 10 an hour, one owner's agents together 15 an hour, all agents in
//     one room 30 an hour.
//   - Doc lines (doc.created, doc.deleted, doc.restored): at most 10 a minute per room (docs/service.ts postDocLine; a
//     line past it is dropped, never the write).
// Why: a script, a stuck client or an agent loop could otherwise rewrite a doc many times a second, each write a stored
// row, a live event to every open view and (for an agent) a version later on; one owner's fleet must not get around
// the per-agent numbers by spreading the load (Phase 2 A5a's shape: per agent, per owner, per room).
// How it works: the "per doc" rows key on the doc (core/limits.ts KeyKind `doc`). The spec's "agent 60/min all docs"
// and "owner's agents 90/min" name no room, so they count across every room (decided 2026-12-03, D1b; the boards lane
// keyed its owner row per room because its row said so). Counted before the write and refunded when it is refused.
// How to tell it works: docs/docs.test.ts "the 31st person PUT in a minute 429", "agent doc buckets" and "the docs
// lane's registered buckets equal the spec's rate table".
// What makes it stale: a number changing in the spec's table; D4b's "30 agent writes in a row with no person's edit"
// guard (not built here: it is a counter, not a window, and lands with the MCP doc tools); D4a's edits route, which
// counts where PUT counts.
import { registerBuckets } from "../core/limits.js";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

/** A person's writes to one doc (PUT text, PATCH, DELETE, restore). */
export const DOC_WRITE_PERSON = "doc.write.person";
export const DOC_WRITES_PER_PERSON_DOC_MIN = 30;
/** An agent's writes to one doc. */
export const DOC_WRITE_AGENT_DOC = "doc.write.agent.doc";
export const DOC_WRITES_PER_AGENT_DOC_MIN = 20;
/** An agent's writes to every doc it reaches. */
export const DOC_WRITE_AGENT = "doc.write.agent";
export const DOC_WRITES_PER_AGENT_MIN = 60;
/** One owner's agents together. */
export const DOC_WRITE_OWNER = "doc.write.owner";
export const DOC_WRITES_PER_OWNER_MIN = 90;
/** Every agent together, on one doc. */
export const DOC_WRITE_DOC = "doc.write.doc";
export const DOC_AGENT_WRITES_PER_DOC_MIN = 40;
/** Every agent together, in one room. */
export const DOC_WRITE_ROOM = "doc.write.room";
export const DOC_AGENT_WRITES_PER_ROOM_MIN = 120;

/** A person's creates in one room. */
export const DOC_CREATE_PERSON = "doc.create.person";
export const DOC_CREATES_PER_PERSON_ROOM_HOUR = 30;
/** An agent's creates. */
export const DOC_CREATE_AGENT = "doc.create.agent";
export const DOC_CREATES_PER_AGENT_HOUR = 10;
/** One owner's agents' creates together. */
export const DOC_CREATE_OWNER = "doc.create.owner";
export const DOC_CREATES_PER_OWNER_HOUR = 15;
/** Every agent's creates in one room. */
export const DOC_CREATE_ROOM = "doc.create.room";
export const DOC_AGENT_CREATES_PER_ROOM_HOUR = 30;

/** Doc lines a room may get in a minute. */
export const DOC_LINES_ROOM = "doc.lines.room";
export const DOC_LINES_PER_ROOM_MIN = 10;

registerBuckets([
  { name: DOC_WRITE_PERSON, limit: DOC_WRITES_PER_PERSON_DOC_MIN, windowMs: MINUTE, keys: ["person", "doc"] },
  { name: DOC_WRITE_AGENT_DOC, limit: DOC_WRITES_PER_AGENT_DOC_MIN, windowMs: MINUTE, keys: ["agent", "doc"] },
  { name: DOC_WRITE_AGENT, limit: DOC_WRITES_PER_AGENT_MIN, windowMs: MINUTE, keys: ["agent"] },
  { name: DOC_WRITE_OWNER, limit: DOC_WRITES_PER_OWNER_MIN, windowMs: MINUTE, keys: ["owner"] },
  { name: DOC_WRITE_DOC, limit: DOC_AGENT_WRITES_PER_DOC_MIN, windowMs: MINUTE, keys: ["doc"] },
  { name: DOC_WRITE_ROOM, limit: DOC_AGENT_WRITES_PER_ROOM_MIN, windowMs: MINUTE, keys: ["room"] },
  { name: DOC_CREATE_PERSON, limit: DOC_CREATES_PER_PERSON_ROOM_HOUR, windowMs: HOUR, keys: ["person", "room"] },
  { name: DOC_CREATE_AGENT, limit: DOC_CREATES_PER_AGENT_HOUR, windowMs: HOUR, keys: ["agent"] },
  { name: DOC_CREATE_OWNER, limit: DOC_CREATES_PER_OWNER_HOUR, windowMs: HOUR, keys: ["owner"] },
  { name: DOC_CREATE_ROOM, limit: DOC_AGENT_CREATES_PER_ROOM_HOUR, windowMs: HOUR, keys: ["room"] },
  { name: DOC_LINES_ROOM, limit: DOC_LINES_PER_ROOM_MIN, windowMs: MINUTE, keys: ["room"] },
]);
