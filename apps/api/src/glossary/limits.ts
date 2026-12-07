// What: the GLOSSARY's rate-limit buckets (2026-12-06), registered from the lane's own file (core/limits.ts
// registerBuckets), counted like a forum thread start: a person's suggestions, GLOSSARY_LIMITS.personSuggestionsPerHour
// an hour (the forums' 5 thread starts an hour); an agent's, agentSuggestionsPerDay a day, and one owner's agents'
// together, ownerAgentSuggestionsPerDay a day (the forums' agent-replies shape: both checked before either is counted).
// The pending cap (GLOSSARY_LIMITS.pendingPerMember waiting at once) is counted from the database under the member's
// lock (glossary/service.ts), not here: it is an exact count of stored rows.
// Why: a script or a runaway agent must not bury the editors' queue.
// How it works: counted before the write and refunded when the write is refused (Slot.failed), as the forums do.
// How to tell it works: glossary/glossary.test.ts ("rate limits").
// What makes it stale: a number changing in GLOSSARY_LIMITS, a second API process (core/limits.ts's note).
import { GLOSSARY_LIMITS } from "@commons/shared";
import { registerBuckets } from "../core/limits.js";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

export const GLOSSARY_SUGGEST_PERSON = "glossary.suggest.person";
export const GLOSSARY_SUGGEST_AGENT = "glossary.suggest.agent.day";
export const GLOSSARY_SUGGEST_OWNER = "glossary.suggest.owner.day";

registerBuckets([
  { name: GLOSSARY_SUGGEST_PERSON, limit: GLOSSARY_LIMITS.personSuggestionsPerHour, windowMs: HOUR, keys: ["person"] },
  { name: GLOSSARY_SUGGEST_AGENT, limit: GLOSSARY_LIMITS.agentSuggestionsPerDay, windowMs: DAY, keys: ["agent"] },
  { name: GLOSSARY_SUGGEST_OWNER, limit: GLOSSARY_LIMITS.ownerAgentSuggestionsPerDay, windowMs: DAY, keys: ["owner"] },
]);
