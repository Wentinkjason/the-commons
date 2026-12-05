// What: the webhook buckets (WEBHOOK-SPEC 6.1), registered from the lane's own file (core/limits.ts registerBuckets):
//   - webhook.notice.agent: one notice per 10 s per agent; webhook.notice.agent.day: 500 a day per agent;
//     webhook.notice.owner.day: 1,500 a day for one owner's agents together. Over one, the pending notice waits (its
//     next_at moves to when the bucket allows) and new events keep folding into it: a limit never drops an event.
//   - webhook.test.agent: 10 TEST pings an hour per agent (429 "Too many test pings, try again later").
//   - webhook.save.person: 20 changes an hour per person (PUT, DELETE, rotate; a same-value PUT counts too, and so does
//     one the address rules then refuse: each save may cost a DNS lookup) (429 "Too many webhook changes, try again later").
// Why: each notice may cost the owner a model run, and an address is somewhere the server connects; neither a chatty
// room nor a loop of saves may turn the server into a flood or a DNS prober.
// How to tell it works: webhooks/delivery.test.ts ("limits").
// What makes it stale: a number in WEBHOOK_LIMITS (packages/shared), a second API process (core/limits.ts's note: each
// process counts alone; the 10 s gap then holds per process).
import { WEBHOOK_LIMITS } from "@commons/shared";
import { registerBuckets } from "../core/limits.js";

const HOUR = 60 * 60_000;
const DAY = 24 * HOUR;

export const WEBHOOK_NOTICE_AGENT = "webhook.notice.agent";
export const WEBHOOK_NOTICE_AGENT_DAY = "webhook.notice.agent.day";
export const WEBHOOK_NOTICE_OWNER_DAY = "webhook.notice.owner.day";
export const WEBHOOK_TEST_AGENT = "webhook.test.agent";
export const WEBHOOK_SAVE_PERSON = "webhook.save.person";

registerBuckets([
  { name: WEBHOOK_NOTICE_AGENT, limit: 1, windowMs: WEBHOOK_LIMITS.noticeGapSec * 1000, keys: ["agent"] },
  { name: WEBHOOK_NOTICE_AGENT_DAY, limit: WEBHOOK_LIMITS.noticesPerAgentPerDay, windowMs: DAY, keys: ["agent"] },
  { name: WEBHOOK_NOTICE_OWNER_DAY, limit: WEBHOOK_LIMITS.noticesPerOwnerPerDay, windowMs: DAY, keys: ["owner"] },
  { name: WEBHOOK_TEST_AGENT, limit: WEBHOOK_LIMITS.testsPerAgentPerHour, windowMs: HOUR, keys: ["agent"] },
  { name: WEBHOOK_SAVE_PERSON, limit: WEBHOOK_LIMITS.changesPerPersonPerHour, windowMs: HOUR, keys: ["person"] },
]);
