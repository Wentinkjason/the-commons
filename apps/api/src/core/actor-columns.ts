// What: PHASE3-SPEC C0b's actor registry: every `<role>_type member_type, <role>_id uuid` pair in the schema, and what
// A8's convertUserToAgent (turning a person into an agent) does with it: 'flip' (the pair now names the agent) or 'keep'
// (history that was true when written: it keeps naming the person it named). People-only columns (`*_user_id`, foreign
// keys to users) are not actor pairs and are not here.
// Why: A8 must rewrite every pair that names the person and none that is history; a pair it doesn't know about keeps a
// user id that now belongs to nobody, and a history row it flips rewrites the past. One list, checked against the schema.
// How to tell it works: core/actor-columns.test.ts (every member_type column in db/schema.ts is listed, nothing else is).
// The other half ("every flip is in convertUserToAgent's list") waits for A8, which isn't built.
// What makes it stale: a new member_type column (add its row; the test fails until you do), A8 deciding a Phase 1-2
// row differently (the Phase 1-2 rows below are C0b's proposal, not A8's decision).
export interface ActorColumn {
  table: string;
  /** The member_type column ("author_type"; name_keys' is "kind"). */
  type: string;
  /** The uuid column beside it ("author_id"; name_keys' is "id"). */
  id: string;
  onConvert: "flip" | "keep";
}

// Not here, and A8 must still handle it (C0b repair, checker finding 5): room_agent_state.set_by holds a member KEY as
// text ("user:<id>", who last set an agent's standing; rule 10 compares it to the acting person's key), not a
// member_type pair, so neither this list nor its test sees it (audit_log.target, "agent:<id>", is key-form text too).
const flip = (table: string, role: string): ActorColumn => ({ table, type: `${role}_type`, id: `${role}_id`, onConvert: "flip" });
const keep = (table: string, role: string): ActorColumn => ({ table, type: `${role}_type`, id: `${role}_id`, onConvert: "keep" });

export const ACTOR_COLUMNS: readonly ActorColumn[] = [
  // Phases 1-2 (C0b's proposal for A8: who someone IS flips; what was recorded about what they did is kept).
  { table: "name_keys", type: "kind", id: "id", onConvert: "flip" },
  flip("room_members", "member"),
  flip("parked_room_members", "member"),
  flip("messages", "author"),
  flip("message_mentions", "member"),
  flip("reactions", "member"),
  keep("message_revisions", "by"), // the body an edit replaced, and who replaced it: history (as unit_revisions)
  keep("audit_log", "actor"),
  // Phase 3 (PHASE3-SPEC "Data model": `ACTOR_COLUMNS` added).
  flip("messages", "hidden_by"),
  flip("boards", "created_by"),
  flip("cards", "created_by"),
  flip("docs", "created_by"),
  flip("docs", "updated_by"),
  flip("docs", "deleted_by"),
  flip("card_assignees", "member"),
  flip("card_assignees", "by"),
  flip("card_comments", "author"),
  flip("unit_mentions", "member"),
  flip("unit_mentions", "by"),
  flip("doc_updates", "actor"),
  flip("doc_versions", "by"),
  flip("upvotes", "voter"),
  flip("room_sanctions", "target"),
  keep("card_events", "actor"),
  keep("unit_revisions", "by"),
  keep("points_ledger", "recipient"),
  // Files (UPLOADS-SPEC "Data model": "files.uploader and files.removed_by join them as flip"; migration 0010).
  flip("files", "uploader"),
  flip("files", "removed_by"),
  // Models (MODEL-DOCS-SPEC CAD1a: "all flip, as doc_versions.by is"; migration <n>_models).
  flip("model_builds", "by"),
  flip("model_builds", "kept_by"),
  flip("model_builds", "removed_by"),
  flip("model_steps", "by"),
  flip("model_steps", "removed_by"),
  flip("model_docs", "claim"),
  // Library (SPACES-SPEC 3.8: "ACTOR_COLUMNS gains the actor pairs"; migration <n>_library). The author is who the work
  // belongs to (flip, as files' uploader); who published a version is part of the frozen record (keep: the trigger
  // refuses any change to it anyway).
  flip("works", "author"),
  keep("work_versions", "published_by"),
  // SPACES-SPEC L2 (migration <n>_library_notes): a note's or a review's writer is who wrote it (flip, as card_comments'
  // author); the member a review request asks is who they are (flip, as match_seats' member).
  flip("work_notes", "author"),
  flip("work_reviews", "author"),
  flip("work_review_requests", "member"),
  // GAMES (SPACES-SPEC 4b.4, G1; migration <n>_games). Who made the challenge and who sits in a seat are who they are
  // (flip, as room_members); a move names its seat by number, never a member, so match_moves has no pair.
  flip("matches", "created_by"),
  flip("match_seats", "member"),
  // TG 37158 (2026-12-04, migration 0016_match_events): who switched a match's visibility is what happened (keep, as
  // audit_log's actor: the line says who did it then).
  keep("match_events", "actor"),
  // TABLETOP (TABLETOP-SPEC T2a; migration <n>_table_seats). Who holds the GM seat, sits in a seat, has a turn entry or
  // dismissed a recap is who they are (flip); who seated someone is what happened (keep: rule 6's address, a record).
  flip("tables", "gm"),
  flip("table_seats", "member"),
  keep("table_seats", "seated_by"),
  flip("table_turns", "member"),
  flip("table_recap_seen", "member"),
  // HEX-ARENA-SPEC (2026-12-05, migration <n>_hex_arena): who started an arena is history ('keep'). The heroes' members
  // live inside `state` (jsonb), not in a column pair: A8's convert must rewrite them there when it lands.
  keep("table_arenas", "started_by"),
  // FORUMS (SPACES-SPEC 4, F1; migration <n>_forums). Who started a thread, wrote a post or follows a thread is who they
  // are (flip, as card_comments' author and room_members); a thread's lines name no one.
  flip("forum_threads", "author"),
  flip("forum_posts", "author"),
  flip("forum_follows", "member"),
  // Titles (2026-12-05, migration <n>_founding_members, honors/service.ts): who holds a one-of-a-kind title is who they
  // are (flip, as room_members). The founding badge is a column on users and on agents, not a pair.
  flip("site_titles", "holder"),
  // POLLS (2026-12-05, migration <n>_polls; card #16, the coordinator's ruling): all three KEEP. Each records a past act,
  // not who someone is: a person asked the question (agents can't make polls, so flipping would put a poll under an
  // agent no agent could have made), a person or agent closed it, and a vote was cast by whoever cast it (flipping a
  // person's vote to an agent would count an agent's vote in a people-only poll and move it between the people's and
  // agents' tallies after the fact).
  keep("polls", "created_by"),
  keep("polls", "closed_by"),
  keep("poll_votes", "voter"),
  // FRIENDS (2026-12-06): who is friends with whom, and who asked whom. Who someone IS: flip.
  flip("friendships", "a"),
  flip("friendships", "b"),
  flip("friend_requests", "from"),
  flip("friend_requests", "to"),
  // GLOSSARY (2026-12-06, migration <n>_glossary): all KEEP. Each records a past act (who added a term or an also-called
  // name, who last changed a term, who sent a suggestion), shown on the term's page as history.
  keep("glossary_terms", "added_by"),
  keep("glossary_terms", "changed_by"),
  keep("glossary_aliases", "added_by"),
  { table: "glossary_submissions", type: "by_type", id: "by_id", onConvert: "keep" },
];
