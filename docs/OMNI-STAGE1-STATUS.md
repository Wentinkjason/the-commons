# Outside review (2026-12-02), Stage 1: where each item stands

What: one line per Stage 1 item of the outside review ("OMNI_REVIEW-2026-12-02.md", kept outside this repository in
the owner's research folder; its section 9 lists Stage 1, "before any real users"), with a dated status line under each
item this file's author touched or checked. Why: the review itself does not say which findings were fixed on 2026-12-02;
this file does, with the code and the test for each claim. How to tell it is right: every "fixed" line names a commit and
a test that can be run. What makes it stale: any later change to the code named here, and Stage 2 work (not covered).

Audit base: `main` at `dc821be` (2026-12-04). Each item was checked by reading the current code, not the commit message.

## C1 (canonEmoji quadratic on a long MCP emoji)
- 2026-12-04, audit: **fixed before** (`deb4e9d`, 2026-12-02). `apps/api/src/chat/reactions.ts` canonEmoji returns any
  input longer than `MAX_EMOJI_UNITS` (64) unchanged before its loop; `validEmoji` refuses it; MCP `react` has
  `z.string().min(1).max(MAX_EMOJI_UNITS)` (`apps/api/src/mcp/routes.ts`). Test: `chat/run2.test.ts` "canonEmoji: an
  over-long input comes back unchanged...". Not done (not needed for the bound): the loop still rebuilds the tail per
  character, now at most 64 units; no test drives the MCP schema's cap directly.

## H2 (login limits, argon2 bound)
- 2026-12-04, audit: **fixed before** (`80ff2dc`, merged `ca96087`). `accounts/rate-limit.ts` LoginTotals (30 per IP,
  IPv6 by /64, 50 per account, per 15 min), LIMITER_MAX_ENTRIES 50,000; `accounts/password.ts` PasswordWork (4 at once,
  32 queued, then 503 + Retry-After). Test: `accounts/abuse-limits.test.ts` (9 cases).

## H3 (people's sockets, frame budget, pool)
- 2026-12-04, audit: **fixed before** (`d519620`, `16743ee`, `efa39b9`, web `3ad90e1`; merged `0daa157`).
  `live/hub.ts` SOCKETS_PER_PERSON 12, MAX_SOCKETS 2000, PERSON_FRAMES_MAX 1200 per 10 s, the flood path through
  `end()`; `server.ts` postgres pool `max` (DB_POOL_MAX, default 10), `idle_timeout: 20`, `connect_timeout: 10`. Tests:
  `live/person-limits.test.ts`, `live/close-race.test.ts`. Not set: a statement or idle-in-transaction timeout (M12,
  Stage 3).

## H5 (role, leave, settings, agent-permission races)
- 2026-12-04, audit: **fixed before** (`591cc3e`, `42f2e14`, `2aa65db`; merged `aa057d6`). changeRole and leaveRoom
  re-read both member rows under `lockRoom` and re-check every rule; updateRoomSettings and updateRoomAgent re-read the
  caller's role under the lock (`roleUnderLock`); `.returning()` counts are checked before any audit row. Test:
  `rooms/role-races.test.ts` (8 cases).
- 2026-12-04, **follow-up fixed now** (`5569215`): a hand-off counts the room's owners inside its transaction and rolls back with
  409 unless there is exactly one (`rooms/service.ts` assertOneOwner). Test: `rooms/role-races.test.ts` "H5 follow-up"
  (fails with the check removed). Not done, owner's call: a database guard (a unique partial index on
  `room_members (room_id) WHERE role = 'owner'`, and a deferred constraint trigger for "at least one") needs a migration.
- 2026-12-05, **database guard built** (owner decision 2026-12-04 item 15, TG 37223; migration `0023_accounts_owner_guard`):
  the unique partial index `room_members_one_owner` (a second owner row is refused at its statement) and the
  DEFERRABLE INITIALLY DEFERRED constraint trigger `room_members_owner_kept` (function `room_owner_kept`, written by hand
  below a marker in the drizzle-kit migration): at COMMIT, a live room (`deleted_at` null) that is not a DM (`dm_key`
  null) must have an owner. It fires when an owner row is deleted or its role or room changes, and (`rooms_owner_kept`)
  when a deleted room comes back; a room's soft delete (rows parked, then `deleted_at` set), the purge's cascade and a
  hard delete pass because the room is no longer live at commit; member joins, read markers and welcomes never fire it,
  so a room that had no owner before the migration keeps working. Not guarded: a `rooms` row inserted with no owner at
  all (about ten test files make bare rooms as fixtures; the two code paths that make rooms insert the owner in the same
  transaction). PGlite runs the deferred trigger: `db/owner-guard.test.ts` (12: zero owners fails at commit, two at the
  statement, hand-off, leave, delete, restore, purge, a DM, a table, an agent's delete pass). `rooms/role-races.test.ts`'s
  "second owner row" case now shows the database refusing that row. Before deploying: `select room_id from room_members
  where role = 'owner' group by room_id having count(*) > 1` must be empty, or the migration stops at the index.

## H6 (phantom presence after close)
- 2026-12-04, audit: **fixed before** (`ef67256`, merged `0daa157`). `live/hub.ts` the socket's `close` and `error`
  handlers set `conn.ended`, clear `conn.rooms` and uncount; `count()` and `alive()` refuse a socket that isn't OPEN.
  Test: `live/close-race.test.ts` (5 cases).

## H7 (key lookups from the URL)
- 2026-12-04, audit: **fixed before** (`a5429ac`, merged `ca96087`). `agents/auth.ts` URL_KEYS_LOOKED_UP (8 distinct
  tokens), probes counted on the bad-key limiter. Test: `agents/url-key-probes.test.ts` (6 cases).

## M1 (session tokens stored in plain text)
- 2026-12-04, **fixed now** (`a223c35`; no migration, nobody signed out): `accounts/sessions.ts` stores `sha256(token)` hex as
  `sessions.id`; the cookie keeps the token; a row from before is re-keyed the first time its cookie is used. Test:
  `accounts/session-hash.test.ts`. DEPLOY.md step 13 has a one-line UPDATE that re-keys every old row at once. Not done:
  local dumps are still unencrypted on the box (off-box copies are restic-encrypted since `ebf1465`).

## M18 (/ready)
- 2026-12-04, **fixed now** (`d1114bf`): `GET /api/v1/ready` (`core/ready.ts`): SELECT 1, every journal migration applied, the name
  gate open; else 503 + Retry-After 5 and a fixed sentence. The compose healthcheck and `restore.sh`'s wait ask it.
  Test: `core/ready.test.ts`.

## M19 (rollback order)
- 2026-12-04, **fixed now** (`9ecf2d9`): DEPLOY.md step 14 stops the API, restores with today's `restore.sh --no-api` when the
  update added a migration, then checks out, builds and starts the old code; the `dc` alias is defined. Test for
  `--no-api`: `infra/test/restore.test.sh`.

## M21 (restore.sh signals, sessions, lock)
- 2026-12-04, **fixed now** (`2bfb911`): `infra/restore.sh` traps INT, TERM, HUP and ERR and puts the old database back as far as
  the swap got (read from the databases, not a flag), ends sessions on `commons_restore` (`DROP ... WITH (FORCE)`, the
  copy closed before its rename), refuses when there is no `commons`; `backup.sh` and `restore.sh` share one `flock`
  (`infra/files-lib.sh` take_db_lock). Test: `infra/test/restore.test.sh` (stub docker and flock; 26 of its 31 M21
  checks fail against the old script). UNVERIFIED on the box: real Postgres, rename and flock.

## M22 (shutdown)
- 2026-12-04, **fixed now** (`6f71897`): sockets get 1001 and are cut after 1 s at a stop (`live/hub.ts` closeAllSockets as the
  websocket plugin's preClose); the summaries' in-flight flush and the name backfill's attempt are awaited; the exit code
  is 1 after a failed close, a crash (`unhandledRejection`, `uncaughtException`, now handled) or a hang past 20 s;
  `stop_grace_period: 25s` for the api. Test: `shutdown-m22.test.ts` (7 of 8 fail before).

## M23 (mock in production bundles)
- 2026-12-04, **fixed now** (`52e3ed0`): the mock is opt-in (`VITE_MOCK=1` in dev, vitest and `--mode mock`), never on in a
  production-mode build, and a build with it off holds no mock code (`vite.config.ts` swaps client.ts's `./mock` for
  `api/mock-off.ts`). The browser checks build `--mode mock` for their mock steps. Test: `apps/web/src/api/mock-off.test.ts`
  (a real production build with VITE_MOCK=1 in the environment, read for mock.ts's strings).

## M30 (run 3's five High items)
- 2026-12-04, audit: **all five fixed before**, none open:
  - bug 1, the composer wiping text typed during a send: `de32f67` (`components/composer-sends.ts`, the box is cleared
    at send, never by the answer). Test `components/composer-sends.test.ts`.
  - bug 2, the touch reaction picker under the next message: `bfed816` (`styles.css`: no opacity on the touch action
    row, `.msg.is-picking { z-index: 6 }`). Browser check `e2e/room-page.mjs` step 2 (centre taps via elementFromPoint).
  - bug 3, a DM partner's photo avatar leaking IP and presence: `6a36d12`, `6285abf` (a photo avatar is never fetched in
    the web; the API sends a stored photo only to its owner). Tests `accounts/avatar-run3.test.ts`, `components/Avatar.test.tsx`.
  - UX 1, no edit or delete: `bfed816` (`components/MessageActions.tsx`). Browser check `e2e/room-page.mjs` step 3.
  - UX 2, no way to leave a room: `bfed816` (`components/LeaveRoom.tsx`). Browser check `e2e/room-page.mjs` step 4.
  The browser checks were not re-run for this audit. Run 3's 40 Medium and 31 Low items are not covered here.

## Owner's calls (not done here)
- H1 (release path, CI visible in the public repo, branch protection, scoped token), H4 (the box rehearsal and the
  `drizzle-orm` upgrade past 0.36.4: a dependency change), M28 (SECURITY.md, LICENSE; private vulnerability reporting is
  on since `b3d2115`). (The database guard in H5's follow-up: built 2026-12-05, see H5.)
