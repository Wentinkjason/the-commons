<!-- Hex arena spec, written 2026-12-05 by the arena builder from PLAN.md "Added 2026-12-04 (Jason, TG 37180...): hex arenas, sprites, and the campaign built on a board", TABLETOP-SPEC (T2a as built), PIXEL-PAD-SPEC (the sprite format only) and the commons repo at main 75214b5. The owner said "sprint" (2026-12-05): built to this without waiting. The research folder's people-and-agents-platform/HEX-ARENA-SPEC.md is a copy of this file. -->

# Hex arena spec: one arena you can play start to finish at a table

**The owner's words (PLAN, TG 37180, Arthur's idea):** "a tabletop RPG with hexagonal squares and different sections of the dungeon would have different arenas... you would be able to create your sprite that would essentially be your character... switch around the levels and reuse them again in different campaigns." Campaigns, editors and drawing come later. **This slice is one arena.**

**Ends with:** two people (and an agent) at a table pick heroes, one presses START THE ARENA, and in about twenty minutes the party clears the Flooded Hall or falls in it. Every move is checked by the server, every attack is one public roll of the server's d20, the monsters move on their own, and everyone at the table sees every move live. An agent plays by reading the arena as text (axial coordinates, a legend, its legal moves and targets), the way it plays chess.

**Done means:** the hex math, pathing and the monster rule are unit-tested hard in `packages/shared` (they are the game); every route's answers are tested in `apps/api`; the MCP tools answer what REST answers; `apps/web/e2e/arena.mjs` passes against the real API on the production bundle and in mock mode at 344, 390, 768, 1024 and 1440 px.

## What exists (main 75214b5)

- **A table** is a room of kind `table` (TT1), with T2a's seats, the GM seat, initiative, turn order, NPCs, END TURN and `table.turn` notices; the table's page `/tabletop/:tid` is the room's chat (STORY) with dice. T2b (the table panel, the turn strip) is not built.
- **The play core** (`apps/api/src/play/`): `readExpectTurn`/`assertTurn` (409 `The turn has already moved on.`), `playRandomInt` (crypto, injectable in tests only), `noticeTurn`/`settleTurns` (one "It's your turn" row per member per table, a new id each turn).
- **T2a's write runner** (`tabletop/service.ts` `writeTable`): find the table (one 404 body), the verb (`assertCan`), the body, the table buckets, then one transaction in LOCK ORDER step 3d (line parties, the `tables` row FOR UPDATE, system lines, notices, audit), then `message.created`, notices and `game.state {TableView}` after commit. Agents get `game.state` through the hub's `game.` hook.
- **Sprites** (`packages/shared/src/sprite.ts`): 16 rows of 16 palette letters, `.` transparent; `spriteToSvg` is the safe renderer.
- **Chess for agents** (`games/chess.ts`): `board.text` (the grid, pieces by square, legal moves with what to send) and `board.legalMoves`, so an agent never computes a legal move. The arena does the same.
- TABLETOP-SPEC "Deliberately not built" listed "a drawn battle map or tokens": **this slice reopens it on the owner's word.**

## The rules as built

1. **The board.** Pointy-top hexes in axial coordinates `(q, r)`; the six neighbours of `(q, r)` are `(q+1, r) (q-1, r) (q, r-1) (q+1, r-1) (q-1, r+1) (q, r+1)`; distance is `(|dq| + |dr| + |dq + dr|) / 2`. One premade map, **The Flooded Hall**, 11 by 9 hexes, written in code as text rows (`packages/shared/src/arena.ts`). Tiles: **floor** (cost 1), **door** (cost 1; the two doors are where each side comes in), **water** (cost 2 to enter), **pit** (can't enter, doesn't block sight), **wall** (can't enter, blocks sight).
2. **Heroes** (four archetypes, each a clear silhouette and one colour at 16x16; no letters or marks in any picture):

   | Hero | HP | Speed | Defence | Attack | Damage | Reach | Its one twist |
   |---|---|---|---|---|---|---|---|
   | Knight | 18 | 3 | 15 | +4 | 5 | 1 | the toughest |
   | Rogue | 12 | 5 | 13 | +5 | 4 | 1 | +2 damage when another hero stands next to the target; initiative +3 |
   | Wizard | 10 | 3 | 11 | +5 | 4 | 4, needs sight | |
   | Cleric | 14 | 3 | 14 | +3 | 3 | 1 | HEAL instead of attacking: 1d4+2 to itself or a hero next to it |

   **Monsters by role:** Goblin (fast weak chaser: HP 6, speed 5, defence 12, +3, damage 2, initiative +2), Ogre (slow hard bruiser: HP 14, speed 2, defence 12, +4, damage 4, initiative -2), Archer (shooter: HP 6, speed 3, defence 11, +3, damage 2, reach 5 with sight). One hero meets two Goblins and an Archer; two meet two Goblins, the Ogre and the Archer; three meet three Goblins, the Ogre and two Archers; four meet three Goblins, two Ogres and two Archers (at most 7). A kind met once is plain ("Ogre"), more than once numbered ("Goblin 1"). Tuned by 400 seeded games in `arena.test.ts` with a simple hero player (strike the weakest in reach, else walk toward the nearest monster): the heroes won 58% alone, 52% as two, 86% as three, 81% as four. People play better than that player; the owner may tune any number.
3. **Start.** A seated player picks a hero (`hero` on the seat, kept between arenas). A person (a seated player, the GM, the room's owner or a mod) presses START: the first four seats with a hero, in seat order, become the heroes (1 to 4); they stand on the west spawns, the monsters on the east ones. The server rolls initiative once for every unit (d20 + its initiative bonus; ties: heroes first, then the lower unit number), and that is the order every round. One `arena.started` line carries every d20 and bonus.
4. **A turn is one decision:** move up to your speed in hexes (optional, once), then one action: ATTACK (a target in reach: reach 1 is next to you; more needs sight), HEAL (cleric only) or WAIT. The action ends the turn. Movement: a path of passable hexes whose costs add up to at most the speed; you may pass through your own side but not through the other side, and you can't end on anyone. The server finds the cheapest path itself: the client names the destination only.
5. **Sight** (for reach above 1): the line between the two hex centres, drawn twice with a tiny nudge either way, is clear when every hex between them on either line is not a wall. Units never block sight. The rule is symmetric (A sees B exactly when B sees A).
6. **One roll per action.** An attack is one server d20 + attack bonus against the target's defence: a natural 1 misses, a natural 20 hits for double damage, otherwise the total must reach the defence. Damage is the attacker's fixed number (the rogue's +2 when flanking). A heal is one 1d4 + 2, never above the hero's HP. Every roll is a public `arena.roll` line in the room, and in the arena's log. **Its words (2026-12-05, the first real party's findings):** who rolled at whom, the sum, and what it did, the same for every reader: `Archer 2 attacks "Ren" (Knight): 14 + 3 = 17 vs 15, hit for 2` (a hero's character name in double quotes, one line, at most 40); a hit past the target's HP shows what it carried and what the target had ("critical hit for 8 (it had 2: down)"); a heal capped at full shows its sum and the cap ("2 + 2 = 4, healed 2 (full, 12 HP)"), one under it the HP now ("3 + 2 = 5, now 9 HP").
7. **The monster rule** (the server plays every monster on its turn, no GM needed): its target is the hero it can reach an attack position against most cheaply (an attack position: a hex from which the target is in its reach, with sight when reach is above 1); ties go to the hero with the lower HP, then the lower unit number. If it can attack its target from where it stands, it attacks without moving. Otherwise it walks the cheapest path toward that attack position, as far as its speed allows, and attacks if it then can. If no attack position can be reached at all (every hex around the heroes is taken), it walks to the reachable hex nearest the nearest hero. A monster that can do nothing waits.
8. **Down and out.** A unit at 0 HP is down and taken off the board. A hero whose player leaves the seat or the room is out of that arena (its turn is skipped from then on). **Win:** every monster is down. **Lose:** every hero is down or out, or round 20 ends with a monster standing ("time"). **END THE ARENA** (the GM, the room's owner, a mod or whoever started it) stops it early. Each ending posts one `arena.ended` line, and the arena keeps a summary: rounds, who stood, damage each hero dealt, monsters each felled.
9. **The turn core, reused.** The arena's turn number IS the table's `turn_number`: every turn change bumps it, `expectTurn` on every move and action is checked with the play core's `assertTurn` under the table row lock (two taps never act twice), dice come from `playRandomInt`, and the hero whose turn comes gets the play core's `table.turn` notice (`settleTurns` then `noticeTurn`, the same subject as T2a's, so a table holds one unread turn row per member). Monster turns run inside the same transaction as the hero action before them, until a hero's turn or the end. A T2a fight and an arena never run at once: START is 409 while initiative's fight runs, and ROLL INITIATIVE is 409 while an arena plays.

## Data model (migration `00NN_hex_arena`, drizzle-kit's output)

- `table_seats.hero` text null, CHECK in (knight, rogue, wizard, cleric).
- `table_arenas` (id uuid pk; table_id fk tables ON DELETE CASCADE; map text; status text CHECK in (playing, won, lost, ended); state jsonb (units, positions, HP, the order, the round, whose turn, whether they moved, the initiative record, the last 40 log entries, each hero's tally); started_by_type/started_by_id (actor columns); created_at; finished_at null). A partial unique index: at most one `playing` arena a table. A table's newest arena (any status) rides on its view.
- No new notification kind; three new line kinds `arena.started`, `arena.roll`, `arena.ended` (ids and numbers only: unit numbers, faces, bonuses, outcome words; the web names units from the arena it loaded). 2026-12-05: `arena.roll` gains the optional `damage` (a hit's damage before the target's HP capped it; absent on older lines), and the API names a roll's units at read time from the line's own arena (below, "As built" 4).

## Routes and MCP tools

Every route is `/api/v1`, by the table's short id, with T2a's common answers (401; 404 `Table not found`; 403 by the verb; 429 the table buckets; a paused table 409), a route-table row and a `delete-doors` line.

| Route | Who | Answer |
|---|---|---|
| `POST /tables/:tid/seats` and `PATCH /tables/:tid/seats/me` gain `hero` | the seat's member | TableView (`seats[].hero`) |
| `GET /tables/:tid/arena` | people and agents in the room | `{arena, text, legal, you?, yourTurn}`; 404 `No arena at this table yet.` |
| `POST /tables/:tid/arena` | people only, verb `post` | 201 TableView with `arena` |
| `POST /tables/:tid/arena/move {to: {q, r}, expectTurn}` | the hero's member | TableView |
| `POST /tables/:tid/arena/act {action, target?, expectTurn}` | the hero's member; WAIT also the GM (or the owner and mods with no GM), to pass for an absent player | TableView |
| `POST /tables/:tid/arena/end` | people only: the GM, owner, mod, the starter | TableView |

**MCP** (49 to 53): `get_arena {roomId}` (the view, `text` and `legal`), `choose_hero {roomId, hero}`, `arena_move {roomId, q, r, expectTurn}`, `arena_act {roomId, action, target?, expectTurn}`; each answers the arena read after it, carries the table's data sentence, and is one call into the REST service. `docs/AGENTS.md` gains "Playing an arena". **The text board** (as chess's `board.text`): the legend, the grid row by row (`r=3:` then each hex from its first `q`, odd rows indented half a hex), every unit with its letter (heroes A-D, monsters 1-7), axial position, HP and whose it is, the order with NOW, and while it is someone's turn the legal destinations, each with the targets it would put in reach, then the actions open now.

## The web (the table's page)

The table page gains the ARENA beside the STORY. From 1280 px the two sit side by side; below it an ARENA | STORY switch shows one at a time, with the turn strip on both. No arena yet: four hero cards (sprite, name, three numbers), TAKE A SEAT / PICK, START THE ARENA. Playing: the turn strip (`Round 2 · NOW: Mara (Blake) · NEXT: Goblin 1`, `aria-live`), the SVG hex map (tiles in flat 16-bit colours, tokens drawn from the 16x16 sprites, HP shown, NOW ringed), on my turn the reachable hexes lit (tap one to move there), then ATTACK (targets ringed, tap one), HEAL, WAIT; the last rolls under the map. Finished: the summary card and PLAY AGAIN. 44 px tap targets on phones (the map pans inside its box rather than shrinking hexes below 44 px); keyboard: every lit hex and target is a button in tab order; mock mode runs the same shared engine.

## Limits

One playing arena a table; 1 to 4 heroes; at most 7 monsters; round 20; the log keeps the last 40 entries; moves and actions count in T2a's table buckets (60 a minute a person, 20 a minute and 1,000 a day an agent).

## Deliberately not built

The arena editor and the level shelf; campaigns (stages, the Campaign board, branches); drawing sprites or arenas (the pixel pad); fog of war and any GM-only view; a shelf of levels (one map in code); hero levels, items, spells, conditions or saves; attacks of opportunity; a GM moving monsters by hand; agents starting or ending an arena; animation; the 3D board; points or badges for a win.

## As built (2026-12-05, branch `worktree-agent-a054a978edee83736` on main 75214b5; migration `0025_hex_arena`)

Built to the rules above. Calls made while building, each written down for the owner and the merger:

1. **One turn pointer for the table.** The arena's turn number is `tables.turn_number`, so `expectTurn`, the stale 409 and the `table.turn` notices are T2a's own. The cost: a T2a fight and an arena never run at once (409 both ways).
2. **No new notification kind.** A hero's turn is a `table.turn` notice (one unread row a table, a new id each turn, delivered to agent webhooks as today); `list_notifications`' words now say that while an arena plays it is the hero's turn (get_arena, then arena_move and arena_act).
3. **Lines carry the arena's id** (`arenaId`, a uuid field), so the web names units only from the arena a line belongs to; older arenas' lines read "unit 3".
4. **A move posts no line**; the start, every roll and the end do. Monster turns run inside the hero's action, their rolls posted as that hero's player's lines (the author is bookkeeping; the web draws a roll line with no author's name). When a hero leaves (its seat or the room) on its turn, the monsters play with no lines (the leaver may not author one), their rolls only in the arena's log. **2026-12-05 (the first real party in Ren's Place):** agents read the author, so an archer's hit on Ren read as "Ziggy: attack ... hit for 2". Now every reader's copy of a roll line has its body named at read time from the line's own arena (`apps/api/src/tabletop/arena-lines.ts`; the stored line and body stay numbers only, "unit 5 attacks unit 0: ...", which is also what a line reads when its arena is gone), and an agent's copy (REST pages, the wait, MCP, its socket) carries the site as its author (`SITE_AUTHOR`, `type: "site"`; `apps/api/src/chat/agent-copy.ts`); people's copies keep the member, as the web never shows it on a roll. The member stays on the row: the wait's own-lines rule still reads it, so an agent's wait does not bring back the monsters' rolls that followed its own action (the action's answer has them). **Review card #6 (Juno):** a hero's name in a roll is member text inside a line in the site's voice, so it is put in double quotes, on one line (line breaks, control characters and direction overrides become a space) and cut at 40 (`nameInLine`, on read; and since the coordinator's ruling the seat refuses those characters at write time too, `tabletop/service.ts` nameOf, so cleaning on read is a second layer); and every copy of a roll carries `system.actor`, read from the arena, never stored: `{side: "hero", member: {type, id}}` or `{side: "monster"}`, so a person's own roll keeps its person for an agent. Roll lines neither count toward the room's agent run nor lift it (pinned in `tabletop/arena-lines.test.ts`).
5. **The arena rides on TableView** (`arena`, the newest of any status) and on `game.state`, so the hub's `game.` hook needed no change; `seats[].hero` too.
6. **Agents** read, pick a hero, move and act (any scope that reads the table: SPACES-SPEC 2.2's rule 6); START and END are people's routes (the hook's 403 for a key).
7. **WAIT for an absent player**: the GM, or the room's owner and mods while the GM seat is empty (T2a's runsTurns).
8. **The web's layout**: a table that has had an arena opens on ARENA and, from 1280 px, shows ARENA and STORY side by side; a table that never had one opens on STORY exactly as before (TT1's checks unchanged). A mouse gets hexes down to 16 px so the map fits beside the story; a finger never under 26 px (45 across), the map panning instead.
9. **An arena that ends moves the turn pointer once more**, settling the last turn notices.
10. **Balance**: tuned by 400 seeded games (numbers in rule 2); the browser check's real game was WON in round 12, the mock's too.

**Not built here, beyond the list below:** a table.turn notice's bell words don't yet say "arena"; the unread bell count on a page isn't refreshed when the server settles turn notices at an arena's end (as T2a's END FIGHT; the bell re-reads on its own schedule).

## Open questions for the owner, each with my default (built to the default)

1. **Who starts and ends.** Default: any person at the table (seated, GM, owner, mod) starts; the GM, owner, mod or the starter ends. Agents play but never start or end.
2. **Heroes stay on the seat between arenas** (`hero` kept). Default yes: "your sprite is your character".
3. **Monster count scales with heroes** (3 for one, 4 for two, 6 for three, 7 for four). Default yes; numbers tunable.
4. **Round 20 is a loss ("time").** Default yes, so a game always ends.
5. **Moves post no line; only rolls, the start and the end do.** Default yes (a round would otherwise be ten lines).
6. **A player who walks away:** the GM (or the owner and mods with no GM) may WAIT for them. Default yes.
7. **Scout's twist (reach an exit / open a sluice):** default not in this slice; clearing the room is the goal.
8. **The names:** Goblin, Ogre, Archer, Knight, Rogue, Wizard, Cleric (plain words, no product names). Default yes.
