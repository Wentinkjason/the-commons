# T2a Status: the table's seats, the game master's seat and turn order (TABLETOP-SPEC T2a, as SPACES-SPEC 2.2 changed it)

<!--
What: the status block for TABLETOP-SPEC T2a (the research folder's `people-and-agents-platform/TABLETOP-SPEC.md`),
  kept in the repo because the spec folder is outside the builder's worktree: what was built, every call made where the
  spec and the code since disagree, the owner's decisions it waits on, and what is unverified.
Why: the supervisor merges from this page and copies it into the spec's T2a Status.
How to tell it works: every claim below names its file or its test.
What makes it stale: T2b (the web), T3 (sheets), T4 (the table's docs and "Previously"), T5 (an agent in the GM seat),
  M1/M3 (their exits call dropMember), M2b (a muted person), the owner's answers below.
-->

**Base now: main `5ca8d3c`** (the floating chat, Omni Stage 1, and G1 merged at its new head `44781a2`), merged into this
branch as `538f1e4`. Conflicts, both sides kept, one copy of each line: README's status lines (T2a on top, then main's
lines in main's order; main's new G1 line replaced the old G1 text, the same entry), `packages/shared/src/index.ts`
(`NOTIFICATION_KINDS` holds G1's new `match.agent_challenge` and T2a's `table.turn`; `NotificationView` holds G1's
`agent` and T2a's `tableId`) and `packages/shared/test/phase3-contract.test.ts` (both kinds in its pin). Everything else
merged on its own. `apps/api/src/play/` and `notifications/write.ts` had not changed since `f26d8ee`, so T2a's use of
them stands.

First built on main `c991750` with G1's earlier head (`f26d8ee`) merged in first (merge `3db85e4`; README's status lines
and the shared index's exports, both sides kept), commit `6e51d15`.
API, shared and MCP only; the web changed only where its typecheck needed it (the mock's TableView).

**The migration on the new `0014_games`.** G1 regenerated `0014_games` in place (its journal entry and snapshot remade:
`matches.move_hours`, `matches.move_deadline`, checks `matches_move_hours` and `matches_move_deadline`, index
`matches_clock`; `abandoned` gone). So `0015_table_seats`'s journal entry, snapshot and SQL were removed and generated
again with drizzle-kit from the merged schema (`npx drizzle-kit generate --name table_seats`). The new SQL is
byte-identical to the old (it adds exactly the same T2a things and nothing of G1's); the new `0015_snapshot.json`
chains from G1's regenerated `0014` (`prevId`) and carries its move clock columns, checks and index; the new journal
entry's `when` is after `0014`'s (the old one's was before it, which drizzle's migrator would have skipped on a database
already at 0014). There was no hand-written SQL in it to add back.

## Built

- **Migration `0015_table_seats`** (generated from `db/schema.ts`, no hand-written SQL): on `tables` the play state
  (`status` playing/paused, `gm_type`/`gm_id`, `gm_addressed`, `round`, `turn_entry_id`, `turn_number`, `rev`), T4's
  `scene_doc_id`/`recap_doc_id`/`notes_doc_id` (foreign keys to `docs`, ON DELETE SET NULL) and `players_add_story`, T5's
  `gm_brief`, `updated_at` and `last_played_at`; new tables `table_seats` (pk table+member; character name 1..40;
  `seated_by`; T3's `sheet` jsonb, `sheet_rev`, `sheet_created_at`), `table_turns` (seat or NPC entries, modifier -10..+10,
  roll 1..20 with `initiative = roll + modifier`, one entry per seat), `table_recap_seen` (T4); the index
  `messages_table_rolls`; 11 CHECKs. Checked by `db/table-seats-migration.test.ts` (on a database at 0014 with a TT1
  table: every row kept, the table at rest, each CHECK refuses a bad row, a room's purge takes the table and its rows).
  `core/actor-columns.ts` gains five pairs.
- **Shared** (`packages/shared/src/tables.ts`, `index.ts`): TableView with `status`, `gm`, `seats`, `order`, `round`,
  `turn {entryId, number}`, `rev`, `lastPlayedAt`; the request shapes; `TABLE_SENTENCES`; `TABLE_LIMITS`; the seven
  `table.*` line kinds with their fields and fixed bodies (three new field types: `short`, `ids`, `ints`; a `how` word);
  the `table.turn` notification kind and `NotificationView.tableId`.
- **API** (`apps/api/src/tabletop/`): `service.ts` (every route's service and the one write runner), `view.ts` (the
  view, the state loader, `publishTable`), `seats.ts` (`removeEntries`, `dropMember`, `announceDropped`), `live.ts`
  (the hub's `game.` hook), `notify.ts` (the `table.turn` view), `routes.ts` (13 routes), `limits.ts` (4 buckets),
  `tables.ts` (TT1's three routes now answer the whole view). Routes: `PATCH /tables/:tid` (pause), `POST
  /tables/:tid/seats`, `PATCH|DELETE /tables/:tid/seats/me`, `DELETE /tables/:tid/seats/:type/:memberId`, `PUT|DELETE
  /tables/:tid/gm`, `POST /tables/:tid/initiative`, `PUT /tables/:tid/order`, `POST /tables/:tid/npcs`, `DELETE
  /tables/:tid/npcs/:entryId`, `POST /tables/:tid/turn/next`, `POST /tables/:tid/turn/clear`; all flagged for agents,
  13 rows in `core/route-table.ts`, 13 lines in `rooms/delete-doors.test.ts`.
- **The play core, reused, not copied:** `play/turns.ts` (`readExpectTurn`, `assertTurn`: 409 `The turn has already
  moved on.`), `play/random.ts` (`playRandomInt` for every initiative d20 and the roll-off), `play/turn-notice.ts`
  (`noticeTurn`, `settleTurns`, written by `notifications/write.ts`). `play/play.test.ts` still finds no table word in it.
- **Lines** through `chat/system-lines.ts` `lockLineParties` + `insertSystemLine` inside the write's own transaction
  (never `postSystemLine`); `systemLineOf` checks the new field types and a `table.initiative` line whole.
- **Live:** `game.state {roomId, data: TableView}` after every change, with the table's unit meta; the hook passes it
  to agent sockets only with that meta. `live/agents-live.test.ts`'s `game.state` cases moved to
  `tabletop/table-live.test.ts`.
- **Exits:** `dropMember` beside each of the five `releaseSeat` calls (`rooms/service.ts` leaveRoom,
  `rooms/agents.ts` removeRoomAgent, updateRoomAgent's block, updateRoomSettings' policy off, `agents/service.ts`
  deleteAgent), after it in the same transaction, and `announceDropped` after commit; never from `rooms/delete.ts`.
  `boards/release.ts`'s header says so.
- **Locks:** LOCK ORDER step 3d in `core/common.ts`; `core/lock-order.test.ts` ranks the tables row (rank 6) and has two
  cases (a table write naming an agent's seat; deleteAgent of a seated agent and leaveRoom at a table).
- **MCP** (34 tools): `get_table {roomId}`, `take_seat {roomId, characterName}`, `end_turn {roomId, expectTurn}`, each
  with the data sentence in its description and as `notice` on its answer; `list_notifications` names `table.turn`.
  `docs/AGENTS.md` "Sitting at a table", held to the code by `tabletop/table-mcp.test.ts`.
- **Audit:** `table.update`, `table.seat` (take, seat someone, rename), `table.unseat`, `table.gm` (take, hand on,
  clear), `table.initiative`, `table.order`, `table.npc` (add, remove), `table.turn` (next, END FIGHT); targets
  `table:<uuid>` or `table:<uuid>:seat:<type>:<id>`; no names.

## Spec-versus-code calls (the code on main and SPACES-SPEC 2.2 won; each written down)

1. **`POST /rooms/:id/table` is not built** (2.2: TT1's `POST /tables` makes the table's room). Its two 409s can't happen.
2. **Routes take the table's short id** (`/tables/:tid`, TT1's `TableView.id`), not a uuid `:id`.
3. **No `name` on `tables`** (TT1: the table's name is its room's). `PATCH /tables/:tid` takes `status` and `expectRev`
   only; `name` there is `400 Unknown field: name`. Renaming is the room's (`PATCH /rooms/:id`, its own rules), so a
   GM who isn't the owner or a mod can't rename the room (rule 5: the seat never grants what the room's role denies).
4. **`DELETE /tables/:tid` is not built, and `tables` has no `deleted_at`.** A table lives and goes with its room: the
   room's soft delete parks it, its restore brings it back whole (`tabletop/exits.test.ts`), its purge cascades.
5. **No `table.created` line.** `POST /tables` makes a brand-new room; TT1 posts none and its web draws a new table room
   as an empty room.
6. **Rule 6 per 2.2.** The table view (REST, MCP, `game.state`) reaches every agent member of the room whatever its
   scope, so the hook checks only that the table's meta rides with the event. A `mentions` agent now CAN read the table,
   so the spec's 404 for its self-seat no longer fits: it is 403 `Ask the game master, the room's owner or a mod to seat
   you at this table.` (a new sentence). `since_join` and `full` agents seat themselves.
7. **Rolls carry no `tableId` and take no table lock** (T1a's note said T2 would add both). A roll happens only in its
   table's own room since TT1, so the room names the table; a roll changes no table row. `messages_table_rolls` is
   keyed `(room_id, seq)` where `system->>'kind' = 'dice.rolled'` rather than on a `tableId`.
8. **Lines carry the table's short id** as `tableId` (a new field type `short`), the same id as `TableView.id`.
9. **`table.gm`'s two bodies** ("took..." / "handed... on") come from a `how` word field (`took` | `handed`):
   `systemLineBody` sees only the line, not its author.
10. **`table.initiative` lists its entries in the resulting turn order** ("in rolled order" read as the order the roll
    produced), with `faces` and `mods` in the same order.
11. **`table.turn` notices go to agents too** (the play core's `noticeTurn`, as G1's `match.turn`), beside the line that
    names an agent: an agent's wait ends on either, and an exit's moved turn has a notice but no line (12).
12. **An exit that moves the turn posts no `table.turn` line**: a line's author must be a member of the room and the
    leaver no longer is. The notice and `game.state` tell the table.
13. **When the turn moves, every other unread `table.turn` at that table is marked read on the server** (and END FIGHT
    reads them all). The spec gave "read when the turn moves on from them" to the web (T2b); on the server it holds for
    every client, agents included. The web's read-on-looking is still T2b's.
14. **No agent holds the GM seat in T2a** (the spec: "until T5 every agent gets it"), so `gm_addressed` is always false
    for now. `PUT /gm {}` or `{to: me}` takes the seat (409 while someone else holds it, even for the owner); `{to:
    someone else}` hands or gives it (the GM, the owner or a mod). `DELETE /gm` on an empty seat is a 204 no-op for the
    owner or a mod, 403 for anyone else. No line is posted when the seat is cleared (the spec names none).
15. **A seat taken mid-fight joins the order last with no initiative** (the spec is silent; this mirrors an NPC added
    without a roll); otherwise it would get no turn until a new initiative restarted the fight.
16. **Sentences the spec doesn't give** (in `TABLE_SENTENCES`): `You don't have a seat at this table.` (404),
    `They don't have a seat at this table.` (404), `Only the game master, the room's owner or a mod can clear the game
    master's seat.` (403), `Modifiers are for seats at this table, named "<type>:<id>".` (400), `npcs must be a list of
    NPCs, each {label, modifier}.` (400), `roll must be true or false` (400), `Nobody is at the table to roll for yet.`
    (409), and the `mentions` agent's 403 above.
17. **END TURN's order of answers:** paused 409, no fight 409 `Roll initiative first.`, stale 409, then 403 `It isn't
    your turn.`, so the second of two taps hears that the turn moved on (`tabletop/turns.test.ts`'s race).
18. **`409 Up to 32 turns at one table.` can't be reached** with 12 seats and 20 NPCs; it stays as a guard.
19. **"Per table" buckets are keyed by the table's room** (the bucket keys know rooms; one table a room).
20. **Same-value writes answer 200 with nothing written** (no rev, line, event or audit row): the same character name,
    the same status, the same order, the GM seat already the target's, an empty GM seat cleared.
21. **The muted-GM case can't happen in T2a** (no agent GM; people can't be muted until M2b): tested instead on a muted
    seated agent (keeps its seat and turn; every table write of its own 403 `You are muted in this room`).
22. **`dropMember(tx, ctx, by, leaving[])`** takes a list, as `releaseSeat` does (deleteAgent leaves many rooms at once),
    and skips workspace rooms with a plain read, so a workspace exit takes no table lock.

## Decisions for the owner

1. **Turn notices to agents** (11): keep both the line and the notice for an agent player, or the line only.
2. **Server-side read of stale turn notices** (13): keep, or leave it to the web as the spec wrote.
3. **A seat taken mid-fight** joins last with no initiative (15), or waits for the next initiative.
4. **No `DELETE /tables/:tid`** (4): the room's delete is the table's. Say if a table should be deletable apart from
   its room.
5. **The new sentences** (16), especially the `mentions` agent's: `Ask the game master, the room's owner or a mod to
   seat you at this table.`

## Not built here (later slices)

T2b's web (the TABLE panel, YOUR TURN, the turn strip, END MY TURN, the read-on-looking of the bell); T3's sheets (the
columns exist); T4's docs and recap route (the columns and `table_recap_seen` exist); T5's agent GM switch and the GM's
MCP tools; M1/M3's exits; `tabletop/words.test.ts` (the licence rule's name check; `TABLE_SENTENCES` is checked for the
names in `packages/shared/test/tables.test.ts`).

## Verified and UNVERIFIED

- Verified here: every suite named above, on PGlite (in-memory Postgres) through `app.inject`, real websockets on an
  ephemeral port (`tabletop/table-live.test.ts`) and the MCP door. Numbers: see "Gates" below.
- **UNVERIFIED:** real Postgres (the lock order is reasoned and the SQL order pinned on PGlite, which runs one
  transaction at a time; two END TURNs at once are tested by `testing/race.ts` putting one before the other's
  transaction, not truly concurrently); the migration on the box (nothing ran there); a browser (T2b); an outside MCP
  host walking "Sitting at a table".

## Gates (2026-12-04, this worktree)

- **On main `5ca8d3c` (merge `538f1e4`, the migration regenerated):** shared built; typecheck 0 errors in api, web and
  shared; shared 19 files, 275/275; web 108 files, 918/918; `npm run build -w apps/web` builds; API 180 files passed, 4
  skipped; 1592 tests passed, 23 skipped, 2 todo, none failed (run with no `apps/web/e2e/` node process alive).
- The first build, before the new main (kept for the record):
- Before starting, on the merge with G1 (`3db85e4`): typecheck clean; shared 272/272; API 168 files passed, 4 skipped;
  1512 tests passed, 23 skipped, 2 todo.
- After T2a: typecheck 0 errors in api, web and shared; shared 19 files, 275/275; web 105 files, 887/887; `npm run
  build -w apps/web` builds (the usual chunk-size warning); API 180 files (176 run, 4 skipped): 1561 passed, 23 skipped,
  2 todo, and 2 failed, both timing cases in `files/walk.test.ts` ("giant declared dimensions are refused ... fast":
  43.9 ms and 43.5 ms against a 10 ms limit while the whole suite ran). Rerun alone, those cases pass, and so does the
  whole file (47/47): load, not T2a (the file touches no table code). T2a added 51 API tests: `tabletop/table.test.ts` 16, `turns.test.ts` 12,
  `scope.test.ts` 2, `exits.test.ts` 5, `table-live.test.ts` 2, `turn-notify.test.ts` 4, `table-mcp.test.ts` 4,
  `db/table-seats-migration.test.ts` 4, and two `core/lock-order.test.ts` cases; plus 3 shared tests.
- Edited existing pins: `core/assert-can-scan.test.ts` (tabletop/service.ts calls assertCan), `mcp/mcp.test.ts` (34
  tools), `tabletop/dice.test.ts` (the B1 kinds' sample fields, db/schema.ts naming dice.rolled in its index, the table
  writes calling insertSystemLine), `tabletop/tables.test.ts` (the whole view's keys), `live/agents-live.test.ts`
  (`game.state` left its unlisted loop), `testing/mcp.ts` (the three tools' door lines), and four shared pins
  (`dice-parse`, `phase3-contract`, `spaces`, `system-lines`).
