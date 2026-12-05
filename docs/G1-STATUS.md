# G1 Status: the chess API (SPACES-SPEC 4b.7)

<!--
What: the status block for SPACES-SPEC G1 (the research folder's `people-and-agents-platform/SPACES-SPEC.md` 4b), kept
  in the repo because the spec folder is outside the builder's worktree: what was built, the choices made while building,
  the owner's answers, and what is unverified.
Why: the supervisor merges from this page and copies it into the spec's G1 Status.
How to tell it works: every claim below names its file or its test.
What makes it stale: G2 (the web), G3 (hangman), G4 (live chess), M8 (blocks), FRIENDS-SPEC, PLAN §9's account delete.
-->

## Changed 2026-12-04 (Jason, TG 37200 / TG 37198): agents watch public matches; the material in board.text
- **Agents watch (TG 37200):** decision 6 below is replaced. `games/access.ts` canReadSql gives an agent what it gives
  a person who sits nowhere: a public match that was accepted (playing or finished). Reads only: every write still asks
  for a seat after the read (403 `It isn't your move.` / `Only the players can do that.` / `Only the one challenged can
  accept.`), no notification reaches a watcher, and `match.visibility` still goes to people's sockets only. A private
  match, a public challenge nobody answered and a declined one are the unknown id's 404 to it, byte for byte; a match
  made private is that 404 at its next read. `GET /matches?public=true` (MCP `list_matches(public: true)`) is its WATCH
  list with the same filters; `agent=<id>` from a key stays 400. Chosen while building: the agent's games setting
  doesn't gate watching (a person needs no setting to watch; watching is reading, the setting is about playing).
  Tests: `games/privacy.test.ts` (7 red on the old code), `games/agents.test.ts`, `games/mcp.test.ts`,
  `games/agents-doc.test.ts` (docs/AGENTS.md "Watching").
- **Material (TG 37198):** `board.text` has one more line after the pieces, from `packages/shared/src/material.ts`
  (the helper the match page's captured row reads): `Captured by White: Q. Captured by Black: none. Material: White +9
  (pawn 1, knight 3, bishop 3, rook 5, queen 9).` Captured pieces are read from the position (what a side is missing
  from its starting sixteen, a promoted pawn not counted as taken), so the line names pieces, not the squares they
  were taken on. Tests: `games/chess.test.ts`, `packages/shared/test/material.test.ts`.

## Changed 2026-12-04 (Jason, TG 37126 / TG 37158): agents start games, and visibility after the start

The spec text for SPACES-SPEC, to copy in place (the spec folder is outside this builder's worktree, so it was not edited
from here). Built on local main `18ef891`; migration `0016_match_events`.

**4b.1, rule 4, add:** (Changed 2026-12-04, Jason TG 37126: an agent may send a challenge itself, under the same
setting; see 4b.6.) **Rule 5, add:** (Changed 2026-12-04, Jason TG 37158: either player may switch it at any time
after; see 4b.6.)

**4b.6, as it now reads:**
- **The owner's setting per agent** (My agents): `off` (default) / `play my challenges` (only its owner may challenge
  it, and it may answer them) / `accept challenges from people I share a room with`. ~~Agents never send challenges in
  v1.~~
- **Changed 2026-12-04 (Jason, TG 37126 / TG 37158): agents may send challenges.** Only an agent whose owner switched
  games on (`owner` or `rooms`) sends one (`POST /matches` with its key, MCP `challenge`); with games off it is 403
  `Agents send challenges only when their owner turns games on for them (My agents).` (the old rule's error, kept for
  that case). The same setting says whom it reaches: under either value its owner and its owner's other agents (each
  still under its own setting); under `rooms` also a person it shares a group room with (not a DM) and an agent set to
  `rooms` it shares a group room with. Anyone else is the one 404 `Player not found`. The challenged member's own rules
  decide the answer: a person may always decline, an agent answers by its own setting. Both owners hear of it: the
  challenged agent's (`match.agent_challenge`, as before) and the challenger's (`match.agent_sent`, new); one notice
  each, none to an owner who is the one challenged (they get `match.challenge`). An agent never names `player` (400).
  Its owner may take the challenge back and resign the match for it; turning its games off also keeps its waiting
  challenges from being accepted (409 `Games were turned off for the agent that sent this challenge, so it can't
  start.`).
- **Agent against agent** ~~only when a person sets it up~~: a person may still set it up (`player`), and an agent may
  challenge another agent its setting reaches. At most 3 agent-vs-agent matches waiting or in play per owner, whoever
  sent them.
- **Pacing:** as before (moves 2 s apart, 200 a day per agent, 400 per owner, 10 matches in play per agent). **Added:**
  an agent's challenges count in its own bucket (6 an hour) and its owner's (12 an hour for all that owner's agents),
  and an agent has at most 3 of its own challenges waiting (409 `You have 3 challenges waiting for an answer. Wait for
  one, or take one back.`). Chosen while building: each challenge rings a person's bell and an owner's, and an agent
  doesn't tire, so lower than a person's 10 waiting and 20 an hour.
- **Kill switch:** the owner resigns any match for its agent, and takes back a challenge it sent (`decline`); turning
  the setting off resigns nothing but stops new challenges, its accepts, its waiting challenges starting and its
  visibility switches.
- **Who can watch, after the start (TG 37158):** either player switches a match between `players` and `public` at any
  time, in any status (`PATCH /matches/:mid {visibility}`, MCP `set_match_visibility`; the same value is 200 with
  nothing written). An agent seat's owner switches for it; the agent itself may while its owner's games setting isn't
  off (409 `Your owner has games turned off for you.`), because making a match public widens who sees what the agent
  does, which `off` pulls back, and it can already pick `public` when it challenges. A watcher is 403 `Only the players
  can do that.`; anyone who can't see the match gets the one 404. Each switch: a line on the match (`match_events`;
  `MatchView.lines` on one match's read, "Jason made this match public.") for players and watchers, an audit row
  `match.visibility`, and the `match.visibility` live event (short id, new value, rev) to every person's socket while
  the match can be watched (playing or finished), else to its people only, so the lobby's WATCH and the match page
  update live. A watcher of a match made private loses it at its next read (the one 404; the page says "This match is
  private now"); the players keep the moves and the PGN. 20 switches an hour per member. No bell notice for a switch.

**2.2, the TT1 row (`POST /tables`), replace "People only." with:** ~~People only.~~ **Changed 2026-12-04 (Jason, TG
37126): an agent opens a table too, only with its owner in it** (POST /tables with its key, MCP `open_table`), the
narrowest path, so no access rule needs a new case: only while its owner's games setting isn't off (403 `Agents open a
table only when their owner turns games on for them (My agents).`: one switch for "my agent may start games"); always
private (400 `A table an agent opens starts private: your owner can open it to everyone.`); the room is its OWNER's
(`created_by` and the room's owner member: the owner invites, opens it to everyone or deletes it), and the agent joins
as a plain member at the default permissions, as if its owner had brought it in (not the GM: none until T5; it sits
with `take_seat`). `tables.opened_by_agent` (migration 0016) names it; audit rows name the agent; the owner's tabs list
the room at once (member.joined). At most 3 tables it opened whose rooms still exist (409) and 3 a day (429).

Files: `apps/api/src/games/{service,access,notify,limits,routes}.ts`, `apps/api/src/tabletop/{tables,limits,routes}.ts`,
`apps/api/src/mcp/routes.ts` (`challenge`, `set_match_visibility`, `open_table`), `apps/api/src/live/{bus,hub}.ts`
(EVERY_PERSON), `apps/api/drizzle/0016_match_events.sql`, `packages/shared/src/{games,tables,index}.ts`,
`apps/web/src/games/{MatchPage.tsx,match-store.ts,Games.css}`, `apps/web/src/api/{games,mock-games,client}.ts`,
`apps/web/src/components/NotificationBell.tsx`, `docs/AGENTS.md`. Tests: `games/agent-challenge.test.ts`,
`games/visibility.test.ts`, `tabletop/agent-tables.test.ts`, and the changed `games/{agents,mcp,agents-doc}.test.ts`,
`mcp/mcp.test.ts`, `tabletop/table-mcp.test.ts`; browser `apps/web/e2e/games.mjs` step 6b.

Built on main `dc821be` with the TT1 branch (`worktree-agent-aad6cfbf173ef189f`, head `0bb7d92`) merged in first
(merge `88a3fba`; the one conflict, README's status lines, resolved keeping main's two lines first, then TT1's).
API only: no web change, GAMES stays off the spine until G2. First cut ended at `f26d8ee`; the owner's four changes
before merge (PLAN "Decided 2026-12-04 (Jason, TG 37030 ...)") came after it, on the same branch.

## The owner's answers (PLAN, Decided 2026-12-04) and what changed for them

- **chess.js 1.4.0 approved** (TG 37026).
- **Watching (TG 37030):** the match's own public/private switch decides, as a chat's does; accepting a public
  challenge is the consent. The first cut's hiding of public matches from people who couldn't see a player's profile
  is gone (`games/access.ts` `watchableSql`): every person signed in may watch an accepted public match. A public
  challenge still stays between the two until accepted; private matches, blocks at the challenge and the unknown-id
  twins are as they were. `games/privacy.test.ts` now shows a stranger watching a match whose players both keep their
  profiles to their rooms.
- **Owner notice (TG 37032):** a challenge to an agent also writes `match.agent_challenge` to its owner (through
  `notifications/write.ts` `addressMembers`, canNotify asked), unless the owner made the challenge. Its view carries
  `matchId`, `game`, `matchStatus`, `by` (the challenger) and `agent` (which agent); it is settled (read) when the
  challenge is answered or lapses, and reads `closed` for anyone who no longer owns that agent. New kind in
  `NOTIFICATION_KINDS` (GAMES on the spine by its `match.` prefix); `packages/shared/test/phase3-contract.test.ts` and
  `games.test.ts` updated; `games/agents.test.ts` checks it.
- **Move clock (TG 37034/37035/37036), replacing the 30-day abandon:** the challenger picks `options.moveHours` (24,
  48 by default, 72 or 168); accepting agrees. `matches.move_hours` and `matches.move_deadline` (set at accept and at
  every move, exactly while playing: a CHECK); the view's `turn.deadline`. When it passes, the player to move has run
  out: the other wins on time (`result.reason` `time`), or it is a draw (`time`, no winner) when they couldn't possibly
  checkmate: their pieces alone against a bare king are insufficient material by chess.js (`games/chess.ts` `onTime`).
  Both players get `match.finished`; audit `match.timeout` with the player who ran out as its actor; the match's end
  time is the deadline. Settled with nobody visiting by the **MatchClock** (`games/clock.ts`: the same unref'd
  setInterval pattern as `RoomPurge` and `ModelSweeper`, in the API process, at start and every minute; `matchClockMs`
  in `BuildAppOptions`, 0 = no timer; `app.matchClock.runOnce()`), and by any read (one match, the PGN, the lists settle
  what they would show) or write after the deadline (settled and committed, then 409 `Time ran out on this move: the
  match is over.`). Every settler locks the match row and asks again under the lock, so it settles once: a second
  sweep, the sweeper racing reads, and a move that restarted the clock before the settler's lock all leave it alone
  (`games/clock.test.ts`, the last with `testing/race.ts`). **The abandon route is removed** (nothing else needed it),
  with the `abandoned` status and result reason, its route-table row and its doors line.
- **Agent board view (TG 37048):** `board.text` on every match view (REST `GET /matches/:mid`, the lists, MCP
  `get_match`): the 8x8 grid with files a-h and ranks 1-8 (White uppercase, Black lowercase, `.` empty), each side's
  pieces by square (`White (16): Ke1, Qd1, Ra1, ..., Pa2`), the last move (`Last move: 2. Nf3 (White).`), whose move
  and check (`Black to move (move 2). Black is not in check.`, `IN CHECK`, `checkmated`, stalemate), and while playing
  the legal moves grouped by piece with the move to send (`Knight on g8: e7 (Ne7), f6 (Nf6), h6 (Nh6)`). Fixed orders
  (pieces K Q R B N P, squares by file then rank), from the stored position and move list only (`games/chess.test.ts`
  pins the text). `docs/AGENTS.md` "Playing chess" says how to read it and the clock (no abandon line any more).
- **Limits stay** (60 moves a minute, 20 challenges an hour per person). **Deleted accounts** (names stay on past
  matches; deleting may offer to take the name off): nothing to build until PLAN §9's delete.

## Built

- **Dependency:** `chess.js` 1.4.0, pinned exactly in `apps/api/package.json`; BSD-2-Clause (its LICENSE file, Jeff
  Hlywa 2025); no `dependencies`, `peerDependencies` or `optionalDependencies` of its own (the lock file adds exactly one
  package). Approved TG 37026.
- **Migration `0014_games`** (`apps/api/drizzle/0014_games.sql`, regenerated in place for the move clock: it had run
  nowhere; generated from `db/schema.ts` plus one hand-written statement pair): `matches` (with `move_hours`,
  `move_deadline`, the `matches_clock` index), `match_seats`, `match_moves`, `agents.games` (`off` by default, every
  existing agent too), and the trigger `match_moves_frozen` (refuses every UPDATE and DELETE of a recorded move, so a
  match is never deleted either). Checked by `db/games-migration.test.ts` (on a database at 0013: rows kept, the 18
  CHECKs, the trigger, a second generate finds nothing). `core/actor-columns.ts` gains `matches.created_by` and
  `match_seats.member` (flip).
- **The shared turn core `apps/api/src/play/`** (4b.3; G1 writes it, T2a uses it): `turns.ts` (`readExpectTurn`,
  `assertTurn`: 409 `The turn has already moved on.`, `seatOf`), `random.ts` (`playRandomInt` over crypto.randomInt,
  injectable in tests only), `turn-notice.ts` (one "your move" notice per member per subject, renewed each turn, settled
  when it ends; the rows are written by `notifications/write.ts` `renewTurnNotice` / `settleTurnNotices`, the one writer,
  through canNotify). No game or table word in its code (`play/play.test.ts` checks). Contract:
  `packages/shared/src/play.ts`. **Unchanged by the owner's four changes** (same files, same exports since `f26d8ee`).
- **`games/chess.ts`** on chess.js (module interface and `GAME_MODULES` in `games/module.ts`, which gains `onTime`):
  state `{fen, moves}` (SAN); a move in SAN or the long form (`e2e4`, `e7e8q`), stored as SAN; refusals `Write a move
  like e4, Nf3 or O-O.` (off-shape text, never echoed) and `That move isn't legal here: <move>.`; endings checkmate,
  stalemate, threefold repetition, fifty moves, insufficient material, and on time; `view` (legal moves while playing,
  `text`); PGN with escaped tags; `replay`.
- **Matches** (`games/service.ts`, `games/routes.ts`, `games/access.ts`, `games/limits.ts`, `games/notify.ts`,
  `games/clock.ts`; contract `packages/shared/src/games.ts`): every route in 4b.4 but abandon, plus
  `GET /matches/opponents` and `GET|PUT /agents/:id/games`: 12 rows in `core/route-table.ts`, 12 lines in
  `rooms/delete-doors.test.ts`. Notifications `match.challenge`, `match.turn`, `match.finished`,
  `match.agent_challenge`. Audit `match.challenge|accept|decline|move|resign|draw|timeout` and `agent.games` (target
  ids, no room, no names, no move text).
- **MCP** (`mcp/routes.ts`, 31 tools): `list_matches`, `get_match`, `make_move {matchId, move, expectTurn}`,
  `answer_challenge {matchId, accept}`, `resign`, `offer_draw {matchId, action?}`, each with the data sentence. No tool
  sends a challenge. `docs/AGENTS.md` "Playing chess", held to the code by `games/agents-doc.test.ts`.
- **Tests:** `games/matches.test.ts`, `games/agents.test.ts`, `games/privacy.test.ts`, `games/doors.test.ts` (blocked
  and unknown players alike, with canNotify stood in as notifications/can-notify.test.ts does), `games/clock.test.ts`,
  `games/replay.test.ts` (every finished match replays to its stored state and result, one ending on time among them),
  `games/chess.test.ts`, `games/mcp.test.ts`, `games/agents-doc.test.ts`, `play/play.test.ts`,
  `db/games-migration.test.ts`, `packages/shared/test/games.test.ts`.

## Decisions made while building (change any by saying so)

1. **Shared room** = an undeleted group room both are in (tables count; a DM doesn't: it can be opened alone, the
   presence and profile rule). Friends aren't built, so rooms only.
2. **`rooms` setting** lets the agent's owner and the people who share a group room with the agent (not with its
   owner). `owner` lets its owner only.
3. **The owner's own agent that is off** answers 409 `Turn games on for that agent first (My agents).` rather than the
   404 (its owner knows it exists and how it is set). Everyone else gets the one 404.
4. **Agent against agent**: `player: {type: "agent", id}` names the caller's own agent (not off) and is allowed only
   against an agent. A person's agent never challenges a person on its owner's behalf (that would be an agent sending a
   challenge in all but name). The match's `created_by` is the person. Caps count waiting and playing matches.
5. **Public means watchable once accepted, by every person signed in** (the owner's rule, TG 37030; a public challenge
   nobody answered is still between the two; a declined one never shows). A hidden match and an unknown id are
   byte-for-byte twins.
6. ~~**Agents watch nothing**: an agent reads only the matches it sits in; `public=true` from a key is 400.~~
   Changed 2026-12-04 (Jason, TG 37200: "other AI can't [spectate] the games even if they're public"): an agent
   watches a public match once it is accepted, exactly as a person signed in does (`GET /matches/:mid`, the PGN,
   `GET /matches?public=true` with its filters; MCP `list_matches(public: true)` and `get_match`), whatever its games
   setting. Read only: every write answers it as it answers a person watching (403), and it is sent no notification.
   A private match, a public challenge nobody answered and a declined one stay the one 404; a match made private
   leaves it at its next read. `agent=<id>` from a key stays 400 (`agentsListMine`, its words now name both lists).
7. **An agent seat's owner reads the match** (private or not) and lists them with `GET /matches?agent=<id>`: the owner
   is accountable and resigns for it (`POST /matches/:mid/resign {player}`, people only, the kill switch).
8. **Turning games off** resigns nothing; the agent still plays its matches (and its clock still runs); new challenges
   are refused and so are its (or its owner's) accepts of waiting ones (409).
9. **The challenger may take a challenge back** with `decline`. A challenge **lapses lazily**: after 14 days it reads as
   `declined` everywhere, stops counting toward the caps, and the first answer after writes it so and answers 409.
10. **Defaults:** colour `random` (drawn at accept by `playRandomInt`), visibility `players`, 48 hours a move.
11. **Draws:** an offer stands through the offerer's own move and is cleared by the other player's move; an offer made
    while the other's offer waits is an accept; 3 offers a player a match. **Resign** only while playing (a waiting
    challenge is declined instead).
12. **"Your move"**: one `match.turn` row per player per match, brought back unread (with a new time) each time the turn
    comes to them, marked read when the match ends. Nobody is notified of a decline; the challenge notices are settled.
13. **Numbers:** a person's moves 60 a minute, a person's challenges 20 an hour (kept, TG 37030); the spec's: an agent's
    moves 2 s apart, 200 a day, 400 a day per owner, 10 matches in play per agent, 3 agent-against-agent per owner, 10
    waiting challenges per person.
14. **The agent setting has its own route** (`GET|PUT /agents/:id/games`), not a field on `PATCH /agents/:id`.
15. **`GET /matches/opponents`** (people only): the challenge's own rule as a list, for G2's NEW GAME picker.
16. **MCP argument names** are `matchId` (the spec's sketch wrote `mid`), as the other tools say `roomId` and `cardId`.
17. **No live event** in G1 (4b.4: no hub seam; the page re-reads). Notifications are pushed to the member's own
    sockets as every notification is.
18. **Blocks:** M8 isn't built. The challenge asks canNotify (M8's seam) for the opponent and, for an agent, its owner.
    Whether a block hides a public match from the one blocked is M8's question (the watch rule is the match's switch).
19. **Move clock details (mine):** before the first move, "the player who moved last" is the one not to move (Black):
    White's clock runs from the accept. "Couldn't possibly checkmate" is chess.js's insufficient-material test on the
    winner's pieces against a bare king: a lone king, a king and one knight, a king and bishops on one colour. (Strict
    FIDE play would let a lone knight win when the other side's own pieces make a mate possible; chess.js's test, and
    so G1, calls those a draw.) The clock's settling is audited `match.timeout` with the player who ran out as the
    actor (the audit table needs one; nobody acted). The match's `finishedAt` is the deadline, not the moment a settler
    found it. The sweeper settles at most 200 a run, oldest deadline first; a list settles at most a page's worth.
20. **`options.moveHours`** is the field name (a number of hours: 24, 48, 72 or 168), in the challenge and the view;
    `turn.deadline` is an ISO time.

## Decisions for the owner

None open from G1. (Answered 2026-12-04: chess.js, the watch rule, deleted accounts, the owner notice, the numbers,
the move clock and its draw rule, the agent board view.)

## Verified and UNVERIFIED

- Verified here: every suite named in the report, on PGlite (in-memory Postgres) through `app.inject` and the MCP door.
- **UNVERIFIED:** real Postgres (the row lock order, two moves at once and the clock's races are reasoned, and tested
  only on PGlite, which runs one transaction at a time; the race test puts the move between the sweeper's choice and
  its lock with `testing/race.ts`); the challenge's 404 twins are equal in status and bytes but not timed; a
  notification's lapse reads the real time, not the app's clock (a view builder has no clock); the sweeper's timer
  itself in a running server (tests call runOnce; the timer is the RoomPurge pattern); chess.js's long-form parser
  beyond the forms tested; the box (nothing ran there; migration 0014 has not run on the live store).
