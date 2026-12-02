// What: the shared table of typed-mention cases (test crew run 2, bug 16). For each body: who the server notifies
// (findMentions) and exactly which text the web highlights (findMentionSpans through apps/web's mentionSegments).
// Why: the web's highlight and the server's notification disagreed ("@Zoë" never lit up, "x@Tess Web" lit up with
// nobody notified). Both sides now use one function in packages/shared; this table is run against the shared function
// (packages/shared/test/mentions.test.ts) and against the web's rendering path
// (apps/web/src/components/mention-highlight.test.ts), so a change on either side that splits them goes red.
// How to tell it works: both test files pass. Stale when: the mention rule changes (add the case here first).
// Pure data, no imports: the web test imports this file across the workspace.

export interface MentionCase {
  body: string;
  /** Ids of the room's members the server notifies. */
  notified: string[];
  /** The exact substrings of `body` the web highlights, in order. */
  highlighted: string[];
  /** Agents the message mentions by id (MessageView.agentMentions): highlighted, never notified by the typed rule. */
  agentIds?: string[];
}

/** The room every case runs in. Agents are members too: typed text never mentions them (PHASE2-SPEC A3, rule 2). */
export const MENTION_ROOM = [
  { type: "user", id: "zoe", name: "Zoë" },
  { type: "user", id: "tess", name: "Tess Web" },
  { type: "user", id: "lilei", name: "李雷" },
  { type: "user", id: "dana", name: "Dana Jr." },
  { type: "user", id: "ren", name: "Ren" },
  { type: "user", id: "sam", name: "Sam" },
  { type: "user", id: "samlee", name: "Sam Lee" },
  { type: "user", id: "sigma", name: "ΑΣ" },
  { type: "agent", id: "bot", name: "Helper Bot" },
];

export const MENTION_CASES: MentionCase[] = [
  // The run-2 report's bodies (bug 16).
  { body: "@Zoë are you there", notified: ["zoe"], highlighted: ["@Zoë"] },
  { body: "mail me at tess@Tess Web.example", notified: [], highlighted: [] },
  { body: "@李雷 hello", notified: ["lilei"], highlighted: ["@李雷"] },
  { body: "@Dana Jr. are you there", notified: ["dana"], highlighted: ["@Dana Jr."] },
  { body: "@Renée hi", notified: [], highlighted: [] },
  // Glue on either side, case, width, spacing and invisible characters.
  { body: "x@Ren", notified: [], highlighted: [] },
  { body: "@Ren_x and @Ren2", notified: [], highlighted: [] },
  { body: "hi @REN!", notified: ["ren"], highlighted: ["@REN"] },
  { body: "(@ren)", notified: ["ren"], highlighted: ["@ren"] },
  { body: "＠Ren full-width at", notified: ["ren"], highlighted: ["＠Ren"] },
  { body: "@Tess  Web two spaces", notified: ["tess"], highlighted: ["@Tess  Web"] },
  { body: "@Zo​ë zero-width inside", notified: ["zoe"], highlighted: ["@Zo​ë"] },
  { body: "@Zoë combining diaeresis", notified: ["zoe"], highlighted: ["@Zoë"] },
  { body: "\u{1F44D}@Ren after an emoji", notified: ["ren"], highlighted: ["@Ren"] },
  // Longest name first; a word-boundary prefix is mentioned too (Phase 1), one span.
  { body: "@Sam Lee hi", notified: ["sam", "samlee"], highlighted: ["@Sam Lee"] },
  { body: "@Sam hi", notified: ["sam"], highlighted: ["@Sam"] },
  { body: "@Sam and @Ren", notified: ["ren", "sam"], highlighted: ["@Sam", "@Ren"] },
  // Greek final sigma folds the same alone and inside a body.
  { body: "@ΑΣ's car", notified: ["sigma"], highlighted: ["@ΑΣ"] },
  // People only: an agent's name typed with "@" is no mention, and doesn't hide a person.
  { body: "@Helper Bot hi", notified: [], highlighted: [] },
  // An agent picked in the composer (mentioned by id) lights up by the same rule (review of run 2, finding 2); typed
  // without the pick it doesn't (the case above), because the server doesn't mention it.
  { body: "@Helper Bot please summarise", notified: [], highlighted: ["@Helper Bot"], agentIds: ["bot"] },
  { body: "@Ren and @Helper Bot", notified: ["ren"], highlighted: ["@Ren", "@Helper Bot"], agentIds: ["bot"] },
  { body: "x@Helper Bot glued", notified: [], highlighted: [], agentIds: ["bot"] },
  { body: "nothing here", notified: [], highlighted: [] },
];
