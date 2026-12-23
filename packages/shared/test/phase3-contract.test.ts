// What: PHASE3-SPEC C0b's additive shared contract, the parts that are values rather than types: the Phase 3 event names
// in EVENTS (card.updated still reserved as it was), the notification kinds, the system-line kinds and the caps the
// lanes share. The types themselves are checked by `npm run typecheck` (API and web compile against them, the web's
// stubs included).
// Why: three lanes build against these names side by side; one list means nobody spells an event twice.
// How to tell it works: `npm test -w packages/shared`.
// What makes it stale: a slice that needs an event or kind this lacks (add it here first, then use it).
import { describe, expect, it } from "vitest";
import { EVENTS, NOTIFICATION_KINDS, PHASE3_EVENTS, SYSTEM_LINE_KINDS } from "../src/index.js";

describe("Phase 3 contract (C0b)", () => {
  it("EVENTS gains Phase 3's events once each; card.updated stays where it was", () => {
    const want = [
      "board.created", "board.updated", "board.reset", "card.created", "card.updated", "comment.created", "comment.edited",
      "comment.deleted", "doc.created", "doc.updated", "doc.deleted", "upvote.changed", "moderation.changed",
    ];
    expect([...PHASE3_EVENTS].sort()).toEqual([...want].sort());
    for (const e of want) expect(EVENTS.filter((x) => x === e), e).toHaveLength(1);
    expect(new Set(EVENTS).size).toBe(EVENTS.length);
  });

  it("notification kinds and stored system-line kinds", () => {
    // file.removed: UPLOADS-SPEC F1a (files-contract.test.ts), after Phase 3's.
    // match.*: SPACES-SPEC G1 (games-contract in games.test.ts).
    expect([...NOTIFICATION_KINDS].sort()).toEqual([
      "account.reset_code", // review B-11 (2026-12-06): a site admin made a reset code for my account
      "agent.key_expiring", // key expiry (2026-12-22): an owner's agent's key ends within a week
      "agent.webhook_paused", // WEBHOOK-SPEC W1 (2026-12-04): an owner's agent's webhook paused
      "card.assigned", "card.comment", "card.mention",
      "dm.request", // owner decision 2026-12-04 item 8: a first DM from someone I share only a public room with (blocks.test.ts)
      "file.removed",
      "forum.mention", "forum.reply", // SPACES-SPEC F1 (2026-12-04): the forums' two kinds (forums.test.ts)
      "friend.accepted", "friend.approval", "friend.online", "friend.request", // FRIENDS (2026-12-06, friends.test.ts)
      "library.note", "library.publish_request", "library.reply", "library.review", "library.review_request", // SPACES-SPEC L2 (2026-12-04)
      "match.agent_challenge", "match.agent_sent",
      "match.challenge", "match.finished", "match.turn", "mention",
      "message", // every message rings (2026-12-05, the owner): someone else talked in my room (webhooks.test.ts)
      "moderation",
      "room.invite", // PEOPLE (2026-12-06): an invite to a room, JOIN / NO THANKS (people.test.ts)
      "table.turn", // table.turn: TABLETOP-SPEC T2a (2026-12-04)
    ]); // match.agent_sent: TG 37126 (2026-12-04), an owner's agent sent a challenge
    expect([...SYSTEM_LINE_KINDS].sort()).toEqual([
      "agent.trusted", "agent.untrusted", // AGENT-PERMISSIONS-SPEC P1 (2026-12-05)
      "agents.waiting", // the room's brakes (2026-12-05)
      "arena.ability", // card #24 (2026-12-06): an ability that rolls nothing, said in the room
      "arena.boss", // card #8 (2026-12-17): a boss's entrance, phases and fall
      "arena.ended", "arena.roll", "arena.started", // HEX-ARENA-SPEC (2026-12-05)
      "arena.tally", // the end-of-game line (2026-12-05, Juno in Ren's Place)
      "board.created", "card.archived", "card.assigned",
      "card.commented", // beta card #8 (2026-12-10)
      "card.created",
      "card.edited", // beta card #8 (2026-12-10)
      "card.moved",
      "card.waiting", // the room's brakes (2026-12-05)
      "dice.rolled", "doc.created", "doc.deleted",
      "doc.edited", "doc.restored", "model.built", "model.kept",
      "poll.created", // POLLS (2026-12-05)
      "table.cleared", "table.gm", "table.initiative", "table.order", "table.paused", "table.resumed", "table.turn",
    ]); // model.*: MODEL-DOCS-SPEC CAD1c // dice.rolled: TABLETOP-SPEC T1a (2026-12-03) // table.*: T2a (2026-12-04)
  });
});
