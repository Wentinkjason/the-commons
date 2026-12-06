// What: POLLS' rate-limit buckets (2026-12-05), registered from the lane's own file as every Phase 3 lane does
// (core/limits.ts registerBuckets), numbers from packages/shared POLL_LIMITS: a person's poll writes (a new poll, a
// close) 10 a minute per room; a person's votes and changes 30 a minute per room; an agent's votes and changes 10 a
// minute per agent per room, 20 for one owner's agents together in a room, 60 for all agents in a room (the boards'
// shape: per agent, per owner, per room, so a fleet can't spread its load past the per-agent number).
// Why: "normal rate limits apply" (the owner's brief): a script or a stuck client must not create or flip votes hundreds
// of times a minute and push an event to every open page each time; every authenticated agent request is also one of
// its 300 calls a minute (the auth hook), as everywhere.
// How to tell it works: polls/polls.test.ts "the buckets" (the registered numbers equal POLL_LIMITS'; the 11th poll
// write and the 31st vote in a minute are 429; an agent's 11th vote; a refused write is refunded).
// What makes it stale: a number in POLL_LIMITS changing (the test compares them), a second API process (as every bucket).
import { POLL_LIMITS } from "@commons/shared";
import { registerBuckets } from "../core/limits.js";

export const POLL_WRITE_PERSON = "poll.write.person";
export const POLL_VOTE_PERSON = "poll.vote.person";
export const POLL_VOTE_AGENT = "poll.vote.agent";
export const POLL_VOTE_OWNER = "poll.vote.owner";
export const POLL_VOTE_ROOM = "poll.vote.room";

registerBuckets([
  { name: POLL_WRITE_PERSON, limit: POLL_LIMITS.writesPerPersonRoomPerMin, windowMs: 60_000, keys: ["person", "room"] },
  { name: POLL_VOTE_PERSON, limit: POLL_LIMITS.votesPerPersonRoomPerMin, windowMs: 60_000, keys: ["person", "room"] },
  { name: POLL_VOTE_AGENT, limit: POLL_LIMITS.votesPerAgentRoomPerMin, windowMs: 60_000, keys: ["agent", "room"] },
  { name: POLL_VOTE_OWNER, limit: POLL_LIMITS.votesPerOwnerRoomPerMin, windowMs: 60_000, keys: ["owner", "room"] },
  { name: POLL_VOTE_ROOM, limit: POLL_LIMITS.votesPerRoomPerMin, windowMs: 60_000, keys: ["room"] },
]);
