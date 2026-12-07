# Outside review (2026-12-02), Stage 2: where each item stands

What: one section per Stage 2 item of the outside review ("OMNI_REVIEW-2026-12-02.md", kept outside this repository in
the owner's research folder; its section 9 lists Stage 2, items 8 to 12, "before public rooms are widely used"), with a
dated status line under each. Why: the review does not say which findings later work fixed; this file does, with the
code and the test for each claim, and names the owner's question where an item waits on him. How to tell it is right:
every "fixed" line names a commit and a test that can be run. What makes it stale: any later change to the code named
here, MOD-CONTROLS-SPEC (MC) or FRIENDS-SPEC landing, and Stage 3 work (not covered).

Audit base: `main` at `c313dd5` (2026-12-04). Each item was checked by reading the current code, not commit messages.
Status words: **fixed before** (by earlier work), **fixed now** (this pass), **open, needs the owner** (with the question),
**open, needs a migration**, **open, deferred** (with why).

Tally (2026-12-04, branch head at the time of writing; each line below has the detail):
- Fixed before: M6, M14; M11's post, edit and react re-checks; M9's avatar and profile-field limits; M20's `USER node`.
- Fixed now: M3 (`ab8c5dc`), M4 (`ae9b40c`), M5 (`248f96d`), M11's delete and reaction gaps (`f5e32c2`), M15
  (`6b24d25`), M24 (`3cbcb60`), M25 (`0afe81a`), M26 (`fc0b237`), M27 (`e9f0fa0`, `95e1079`), M29 (`2eeb265`), M9's
  `PATCH /me` (`173cfc3`).
- Open, needs the owner: M7 (mute, suspend, ban; invite list, revoke, defaults; public to private).
- Fixed 2026-12-05 (owner decision 2026-12-04 item 11, migration `0023_accounts_owner_guard`): M2 (password change,
  sign out everywhere, a reset by an admin-made code, the 90-day cap, the two `sessions` indexes).
- Fixed 2026-12-05 (owner decisions 2026-12-04 items 7-10, migration `<n>_blocks`): M8 (the block, DM requests), M9's
  people's write limits, M10 (words kept, 20 different reactions a message).
- Open, deferred: M20's Dockerfile and compose hardening (no Docker here to prove the image), M25's half-open
  watchdog, M10's tally aggregation (Stage 3 work), item 12's documentation drift.

Checked on 2026-12-04 at `c7c1f3f` (the code of this pass; later commits are docs only): `npm run build -w
packages/shared`, `npm run typecheck --workspaces --if-present`, `npm test -w packages/shared` (20 files, 279 tests),
`npm test -w apps/web` (136 files, 1132 tests), `npm test -w apps/api` (214 files passed, 4 skipped; 1760 tests passed,
24 skipped, 2 todo), `npm run build -w apps/web`, all green; browser checks `apps/web/e2e/room-page.mjs` (ROOM PAGE PASS)
and `apps/web/e2e/agents-in-rooms.mjs` (AGENTS IN ROOMS PASS). Not run: the other browser checks (home, together,
dm-smoke, public-rooms and the rest touch the boundary, the socket and the room list too), anything on real Postgres,
anything on Linux or macOS.

## Item 8: M7 (kick, ban, invite revocation)
- 2026-12-04, audit: **open, needs the owner.** No kick, ban or suspend for people: `rooms/public.ts` refuseBarredJoin
  is still the stub that answers null; `room_sanctions` and `room_member_state` (migration `0009_phase3`) are empty and
  nothing writes them. No `GET /rooms/:id/invites` and no `DELETE /invites/:code`: `invites.revoked_at`/`revoked_by`
  exist and nothing reads them, so a revoked code would still work. `createInvite` (`rooms/service.ts`) takes no
  default expiry or use cap and lets any non-guest member mint. A room switched from public to private keeps everyone
  who joined while it was public. All of it is designed and waits on the owner: mute, suspend and ban in
  `MOD-CONTROLS-SPEC.md` (research folder; section 11 holds its decisions), the invite list, revoke and default
  limits in `docs/PHASE3-SPEC.md` M1 (question 15). No migration is needed for any of it (the tables are in `0009`).
- 2026-12-04, **mute, suspend and ban built** (MOD-CONTROLS-SPEC, after the owner's decisions of TG 37223 items 1-6; the
  README's status line names the files and tests): `refuseBarredJoin` refuses a suspended or banned person, a ban revokes
  the codes its person made (`revoked_at` is read now: accept 410, preview `valid: false`), and a room made private keeps
  its people (item 6: the owner removes anyone by suspending or banning). Still open: the invite list, REVOKE and the 7
  day / 25 use defaults (M1; decided, item 5, not built here).
- 2026-12-05, **the invite list, REVOKE and the defaults built** (PHASE3-SPEC M1's invite half, the owner's decision 5 of
  2026-12-04): a new room code lasts 7 days and 25 uses unless asked otherwise (codes made before are untouched);
  `GET /rooms/:id/invites` (the owner and mods every code, anyone else their own) and
  `POST /rooms/:id/invites/:code/revoke` (the owner and mods any code, anyone their own; `invite.revoke` audit row); the
  room's ⚙ / ⋯ menu has INVITES… with REVOKE, and + INVITE says the defaults before it makes a link. Files and tests in
  the README's status line. What remains of item 8 here: guest demotion sticking after a plain leave (M1's bug 11).

## Item 8: M8 (block, DM requests, the DM rate limit)
- 2026-12-04, audit: **open, needs the owner and a migration.** No personal block: `user_blocks` is not in
  `db/schema.ts` (only named in its "later" note), and `notifications/can-notify.ts` canNotify still answers true.
  Designed as `docs/PHASE3-SPEC.md` M8 (waits on question 19) and folded into `FRIENDS-SPEC.md` FR1a (research folder,
  owner question 1); it needs a migration for `user_blocks`. No DM requests (not designed anywhere yet). `openDm`
  (`dms/service.ts`) has no rate limit; that is a people's write limit, covered under M9 below.
- 2026-12-05, **fixed now** (owner decisions 2026-12-04 items 7 and 8, PLAN.md TG 37223; migration `<n>_blocks`, written
  as `0022_blocks`: `user_blocks` and `dm_requests`). **Block** (`blocks/service.ts`, `blocks/pair.ts`): `PUT|DELETE
  /blocks/:userId`, `GET /blocks`, people only; 400 self, one 404 for an unknown id and anyone I share no room, DM or
  request with, 409 past 500. One way, covering the person's agents: `canNotify(from, to, kind)` reads `user_blocks`
  (every kind but `moderation`); a new DM from the blocked person is the stranger's 404 with the same statements as an
  unknown id; a post, edit or new reaction in their old DM is 403 "You can't message this person" (asked again inside
  the transaction; the block takes the DM's room row FOR UPDATE after the pair lock); their typing there reaches nobody;
  their open request to me is declined quietly, mine to them withdrawn, both bell rows deleted; a post's `notified` still
  names the blocker. Not hidden (decided here): messages in shared rooms, the blocker's page (a 404 there would tell).
  **DM requests** (`dms/service.ts` rules 1-8, `dms/requests.ts`): someone I share only a public room with gets 202
  `DmRequested` and I get a `dm.request` notice; `GET /dms/requests`, `POST /dms/requests/:id/accept` (201 the DM) and
  `/decline` (204, quiet: the asker's re-ask answers the same body); my own open toward an asker is my yes; a private room
  shared opens the DM at once as before; requests lapse after 30 days. Tests `blocks/blocks.test.ts` (8),
  `blocks/block-race.test.ts` (5; the three chat refusals fail with the in-transaction check removed), `blocks/twins.test.ts`
  (4: same body and SQL for a blocked asker, a stranger and an unknown id, and for a re-ask while blocked or not; paired
  timing, five runs alone on a quiet box, shares of pairs where the hidden one was slower: who exists 0.42-0.53, blocked
  0.55-0.68, re-ask 0.49-0.54, unlinked block 0.47-0.55; before `known` and `blocked` read one real row for any id the
  blocked twin read 0.58-0.77), `dms/requests.test.ts` (8), `db/blocks-migration.test.ts` (4), the lock-order,
  route-table and delete-doors lines; web `api/blocks.test.ts`, `components/block-button.test.tsx`,
  `components/block-words.test.ts`; browser `apps/web/e2e/blocks.mjs`.
- 2026-12-05, SPACES-SPEC F3 (agents in the forums): the block reaches the forums too. A forum post by someone the
  reader blocked, or by one of their agents, comes with `blocked: true` (`forums/service.ts` postViews, one read of the
  reader's blocks only when the page holds someone else's live post) and the thread page shows "A post by someone you
  blocked." with SHOW in its place (SPACES-SPEC 4); their `forum.mention` and `forum.reply` rows to the blocker are
  canNotify's as every kind. Search and a thread's list line still name them (not folded there). Tests
  `forums/agents.test.ts` ("blocks"), web `api/mock-forums.test.ts`, browser `apps/web/e2e/forums-agents.mjs` step 5.

## Item 8: M9 (people's write limits)
- 2026-12-04, audit: partly fixed before, the rest open.
  - Fixed before: avatar changes are counted (20 an hour, `AVATAR_TOO_FAST`, `6a36d12`, run 3 bug 2; test
    `accounts/avatar-run3.test.ts`); saves touching `links`, `signature` or `profileVisibility` count against
    `PROFILE_SAVES_PER_HOUR` (30 an hour, `accounts/routes.ts`). Phase 3 lanes register their own person buckets
    (boards, docs, games, library, models, tabletop, webhooks: `*/limits.ts`).
  - Open: a `PATCH /me` changing only `displayName` or `bio` counts against nothing (each still writes an audit row,
    and a rename broadcasts `member.updated` to every room the person is in).
  - 2026-12-04, **fixed now** (`173cfc3`): every `PATCH /me` save that goes through counts against
    `PROFILE_SAVES_PER_HOUR` (30 an hour), checked before and counted after, one save at a time per person, as the
    avatar's own limit is; a save refused for its content (400, a taken name) costs nothing. Test
    `accounts/me-saves-m9.test.ts` (3, all failed before). `docs/PHASE1-SPEC.md`'s line on it says so.
  - Open, needs the owner: people's chat posts, edits and reactions (`core/limits.ts` reserveWrite and
    reserveReaction count agents only), room creation, invite creation and `openDm` have no limit. The question is the
    numbers (section "Owner's questions" below). Note for whoever builds it: API tests post up to 70 messages as one
    person in one room (`chat/chat.test.ts`) and make 100 rooms in a row (`library/twins.test.ts`), so the defaults
    either sit above that or those tests get the app clock moved.
  - 2026-12-05, **fixed now** (owner decision 2026-12-04 item 9, TG 37223): `core/limits.ts` PERSON_BUCKETS, numbers in
    `packages/shared` PERSON_LIMITS: 30 posts and edits a minute per person per room and 60 across rooms (reserveWrite),
    60 reactions a minute (reserveReaction), 20 new rooms an hour (POST /rooms and a person's POST /tables), 30 invites an
    hour, 20 new DMs an hour (a new DM or a new request, taken where it is made: a re-open, a re-ask and a 404 never meet
    it). 429 "Slow down" with `retryAfter` and Retry-After; a refused write costs nothing. The tests that post 70 times or
    make 100+ rooms as one person build their app with `testing/limits.ts` PEOPLE_UNLIMITED (chat.test.ts,
    library/twins.test.ts, library/notes-twins.test.ts, profiles/profiles.test.ts, live/run2.test.ts, blocks/twins.test.ts);
    `chat/limits.test.ts`'s "people are never limited" case is now "people's writes count in their own buckets". Test
    `core/person-limits.test.ts` (7). The web says how long: `slowDownWords` from the 429's `retryAfter`.

## Item 8: M10 (person reactions as emoji, the per-message cap, tallies)
- 2026-12-04, audit: open.
  - Open: a person's reaction is any visible text of 1 to 16 code points (`chat/reactions.ts` validEmoji; `docs/PHASE1-SPEC.md`
    S3 allows "shortcodes like `+1`"); an agent's is one emoji, `+1` or `-1` (`core/access.ts` agentEmojiOk). The web
    only ever sends emoji (`components/MessageActions.tsx` QUICK_REACTIONS).
  - 2026-12-04, **open, needs the owner** (decided while fixing): emoji-only for people reverses a written rule, not a
    slip. PHASE1-SPEC S3 lets people react with words and shortcodes, PHASE2-SPEC A2 made the emoji rule for agents only,
    and `rooms/agents.test.ts` pins it ("agent reacting with a word 400, a person still can"). Question 7 below. Ready to
    build when answered: the agents' check widened to a short run of emoji, applied to people on add (removing an old
    word chip stays allowed); one place, `chat/service.ts` setReaction.
  - Open, needs the owner: no cap on distinct reactions per message (a number).
  - 2026-12-05, **fixed now** (owner decision 2026-12-04 item 10, TG 37223: "People keep word reactions; at most 20
    different reactions on one message"): people keep words (validEmoji unchanged; the agents' one-emoji rule unchanged);
    `chat/service.ts` setReaction refuses the 21st different reaction (counted as the chips are, canonEmoji) with 409
    REACTION_CAP_SENTENCE, under the message row's FOR NO KEY UPDATE inside the transaction; adding to one there always
    works. Test `chat/reaction-cap.test.ts` (3, one a race: a 20th committed after the first checks makes mine the 21st).
    The web shows a refused reaction's words under the message (it failed silently before).
  - Open, deferred to Stage 3 (M16's kind of work, no safety effect): `loadTallies` reads every reaction row of the
    page's messages and groups in JS; the bus payload carries each tally's `by[]` (in process only: sockets get
    `Reaction[]` personalised, never `by`).

## Item 9: M2 (password change and reset, revoke-all, session lifetime)
- 2026-12-04, audit: **open, needs the owner.** No password change, no reset, no "sign out everywhere": the account
  routes are sign-up, login, logout, `GET`/`PATCH /me` (`accounts/routes.ts`). Sessions slide for 30 days with no
  absolute cap (`accounts/sessions.ts`); expired rows are deleted only when presented; a login does not delete the
  session its browser already had. `sessions` has only its primary key (no `user_id` or `expires_at` index: those two
  indexes need a migration). A reset by email needs a mail provider, which does not exist (PLAN: "a transactional
  email service's free tier (pick at Phase 1)", never picked).
- 2026-12-05, **fixed now** (owner decision 2026-12-04 item 11, TG 37223: "change password and sign out everywhere now;
  a reset by an admin-made code until there is email; 90 days; the indexes: go"; migration `0023_accounts_owner_guard`):
  - CHANGE PASSWORD `POST /me/password` (`accounts/service.ts` changePassword): length and same-password checks before
    any argon2, the current password verified, the new hash saved as a compare-and-set (409 if a change landed
    meanwhile), every OTHER session of the person deleted and its sockets told; the one making the change stays. Wrong
    current passwords: 10 per person per 15 minutes (reserve/settle, 2 at once), then 429. Audit `auth.password_change`.
  - SIGN OUT EVERYWHERE `POST /auth/logout-all`: every session of the person, this one too; cookie cleared; audit
    `auth.logout_all`.
  - Reset by an admin-made code (`accounts/reset.ts`, `accounts/reset-routes.ts`): `POST /admin/password-resets {email}`
    (siteAdminGate) returns a 20-character code once (stored as sha256, `password_resets`), good for 24 hours and once;
    a new code deletes the person's unused ones. `POST /auth/reset {email, code, newPassword}` (no session): one 400
    "That code doesn't work for that email" for an unknown email, a wrong, expired, used or someone else's code, after
    the SAME one statement (one real users row and one real password_resets row read whatever was typed); argon2 only
    after a match; every session of the person ends. Refusals per address (ipBucket) reserved before any lookup:
    10 per 15 minutes, 8 lookups at once. Audit `auth.reset_code.create` (the admin) and `auth.reset_code.use`.
  - Sessions end 90 days after the sign-in that made them (`sessions.created_at`); the 30-day slide never reaches past
    it; a row past it is refused and deleted when presented (and by the edge's second look); the cookie's max-age
    follows. A login or sign-up deletes the session its browser already had. An hourly sweep (and one at start) deletes
    ended sessions and expired codes. Indexes `sessions_user`, `sessions_expires`.
  - Web: PASSWORD AND SIGN-IN on `/profile`, "Have a reset code?" on sign-in to `/reset`, PASSWORD RESET on
    `/admin/invites`; mock mode follows the same rules.
  - Tests: `accounts/password-change.test.ts`, `accounts/session-cap.test.ts`, `accounts/reset-code.test.ts`,
    `accounts/reset-twins.test.ts`, `core/lock-order.test.ts` "passwords and sessions", lines in
    `rooms/delete-doors.test.ts` and `core/route-table.ts`; web `api/account.test.ts`, `pages/account-forms.test.ts`;
    browser `apps/web/e2e/account-security.mjs`. Not verified: real PostgreSQL (PGlite only), two API processes (the
    limiters are per process, as every limiter here).

## Item 10: M3 (sign-up order in invite mode)
- 2026-12-04, audit: open. `signup` (`accounts/service.ts`) runs argon2 and `takeSiteInvite` before `claimName`
  refuses bad name characters or a taken name; `displayNameOf` checks only blank and length. A taken name answers 409
  and the route refunds the limiter (`accounts/routes.ts`), so a good code plus a taken name tells a good code from a
  bad one (400) for free and costs an argon2 run that is never counted.
- 2026-12-04, **fixed now** (`ab8c5dc`): `displayNameOf` also asks `nameCharsProblem` and `nameKey` (claimName's rules and
  words) before any hashing or code lookup, and in invite mode a 409 is no longer refunded (it is reached only past a
  good code). Test `accounts/signup-m3.test.ts` (2, both failed before: three bad names cost three argon2 runs; eleven
  taken-name tries never reached 429). Not done: a separate per-IP cap on sign-ups that worked (successes are bounded by
  the codes' uses; open mode's missing limiter is a Low item).

## Item 10: M4 (bad-key limiter checked before the lookup, counted after)
- 2026-12-04, audit: open. `agents/auth.ts` authenticateAgent and revokeLeakedKeys `peek` the IP, look the key up,
  and `hit` only after the lookup failed, so a parallel burst of bad keys all pass the peek and all reach Postgres.
- 2026-12-04, **fixed now** (`ae9b40c`): `LoginLimiter.reserve(key, atOnce)` / `settle(key, failed)`; both paths reserve
  before the lookup and count a failure when it settles, with at most `KEY_LOOKUPS_AT_ONCE` (32) lookups under way per
  address (the rest 429, Retry-After 1). Not the review's "hit first, refund on success": that would answer a burst of
  more than 20 GOOD keys from one address with a 15-minute 429. Test `agents/bad-key-burst.test.ts` (3: before, 80 bad
  keys at once made 80 lookups on the bearer path and on the URL-key path; a good-key burst is the control).

## Item 10: M5 (admin routes' gate)
- 2026-12-04, audit: open. `admin/routes.ts` (agent suspend, unsuspend) moved its gate to `onRequest` in run 3, but
  that gate only checks that someone is signed in: a signed-in non-admin's malformed body is the body parser's 400,
  not 404, and `req.actorRequired` is never set, so a logout while the body is on its way doesn't stop the write. The
  beta, files and library admin routes use `siteAdminGate` (`beta/routes.ts`), which checks the admin flag before the
  body and sets `actorRequired`; but the re-check after the body (`req.reauth`) re-reads the session and the user row,
  not the admin flag, so a demotion while the body is on its way still mints, revokes or closes.
- 2026-12-04, **fixed now** (`248f96d`): `admin/routes.ts` uses `siteAdminGate`; `siteAdminGate` wraps `req.reauth` so the
  flag is read again once a write's body is in (mint, revoke, close, and the files and library admin writes). Test
  `admin/admin-gate-m5.test.ts` (6: before, the malformed body was 400, the logged-out suspend 200, the demoted mint
  201 and the demoted close 200; a demoted suspend was already refused by `admin/service.ts` setStatus, and a control).

## Item 10: M6 (photo avatars)
- 2026-12-04, audit: **fixed before** (`6a36d12`, `6285abf`, 2026-12-02, run 3 bug 2). A new photo avatar is refused
  (`accounts/avatar.ts` PHOTO_AVATARS_OFF); every view of another person goes through `sharedAvatar`, which never carries
  a URL; the web never loads a photo (`components/Avatar.tsx` draws the initial). Tests `accounts/avatar-run3.test.ts`,
  `components/Avatar.test.tsx`. CSP `img-src` dropped `https:` on 2026-12-06 (review B-05; `infra/Caddyfile.prod`), so
  a remote picture can no longer load at all.

## Item 10: M11 (chat writes checked again inside the transaction)
- 2026-12-04, audit: mostly fixed before, two gaps open.
  - Fixed before: post (`0aa101a`, test `chat/post-permission-race.test.ts`), edit and react (`9887770`,
    `chat/service.ts` messageWriterNow; tests `chat/edit-permission-race.test.ts`, `chat/reaction-permission-race.test.ts`).
  - Open: `deleteMessage` reads membership and the author-or-mod rule only before its transaction, and its update has
    no `deleted_at IS NULL`, so two deletes at once both write `message.delete` audit rows and both publish, and a mod
    demoted a moment before still deletes another's message. `setReaction` re-reads the message under the lock but
    never looks at its `deleted_at` again, so a reaction racing a delete lands on the tombstone. (Corrected while
    fixing: an edit racing a delete was already refused, by `audit/service.ts` saveRevision, which reads `deleted_at`
    under the row's lock; the first version of this line said otherwise.)
  - 2026-12-04, **fixed now** (`f5e32c2`): `deleteMessage` re-reads the caller's member row in its transaction (404 for
    one who left), asks author-or-mod on the role as it is now (403 for a mod demoted meanwhile), and updates only
    `WHERE deleted_at IS NULL` (two deletes: one audit row, one event); `setReaction` refuses a message deleted since its
    first check (409). Test `chat/delete-race.test.ts` (6: four failed before; the edit case and a control pass on both).

## Item 10: M14 (a person's socket after a logout)
- 2026-12-04, audit: **fixed before** (`0aa101a`, merged `4fb61e3`). `live/hub.ts` attach re-reads a person's session
  once the socket is in the set (sessionStillLive, `accounts/sessions.ts` liveSessionUser) and closes it with 4001 when
  it is gone. Test `live/attach-after-logout.test.ts`.

## Item 10: M15 (a wait ending on a deleted room)
- 2026-12-04, audit: open. `chat/wait.ts` Waiter.finish lets an access change replace a release but not `roomGone`,
  and the `roomGone` answer reads rows again without `io.reauth()`. A room delete followed by a key revoke or a
  suspension answers the revoked agent with unread messages from its other rooms.
- 2026-12-04, **fixed now** (`6b24d25`): a `key` or `status` access change replaces a `roomGone` end not yet answered (a
  `membership` one still does not, so a delete's own access event keeps its clean 200), and the `roomGone` answer calls
  `io.reauth()` after its re-read. Test `chat/wait-m15.test.ts` (3: before, both refusals answered 200 with the other
  room's message; the control passes on both).

## Item 10: M20 (Dockerfiles and compose)
- 2026-12-04, audit: partly fixed before, the rest **open, deferred**: the API image runs as `USER node` (`3a75ed9`,
  F1h) and the api has `stop_grace_period: 25s` (`6f71897`, M22). Still open: `npm install` against `package-lock.json*`
  with partial workspace manifests (not `npm ci`), the API image copies the whole build stage (dev dependencies, tests,
  `apps/web`), floating tags (`node:22-alpine`, `caddy:2-alpine`, `postgres:16-alpine`, `minio/minio:latest`), and no
  memory, CPU or PID limits, `init` or `no-new-privileges` in `infra/docker-compose.prod.yml`. Deferred because
  this change decides how the production image builds and there is no Docker on the build machine to prove the
  image still builds and runs (no `docker` binary, no WSL, checked 2026-12-04).

## Item 10: M29 (local paths in published files, the browser checks' Chrome path)
- 2026-12-04, audit: open. `docs/testlab/2026-12-01-run1.json`, `2026-12-02-run2.json` and `2026-12-02-run3.json`
  carry `C:/Users/<name>/...` paths (source paths and screenshot paths in a temp folder). 33 browser checks fall back to
  `C:/Program Files/Google/Chrome/Application/chrome.exe` when `CHROME_PATH` is unset. (`apps/api/src/models/builds.test.ts`
  and `tools/test_model_push.py` hold example paths on purpose: a file name with a folder in front, not a real one.)
- 2026-12-04, **fixed now** (`2eeb265`): the three logs' source paths are repo-relative and their screenshot paths read
  `<scratchpad>/`; `apps/web/e2e/lib/chrome.mjs` chromePath() takes `CHROME_PATH`, else Chrome's (then Chromium's) usual
  places on Windows, macOS or Linux, else an error naming where it looked, and all 33 checks ask it. Tests
  `apps/api/src/core/published-paths.test.ts` (no user folder under `docs/`; it listed the three logs before) and
  `apps/web/e2e/lib/chrome.test.mjs` (4, all failed before). Not verified: a check run on Linux or macOS.

## Item 11: M24 (a render error blanks the app)
- 2026-12-04, audit: open. No error boundary anywhere in `apps/web/src`. The named crashes are all still there:
  `components/Composer.tsx` `matches[pick]` with a list that shrank under the pick, `components/AvatarEditor.tsx`
  cellAt on a board measured at zero size (NaN cell), `Intl.DateTimeFormat.format` on an invalid date (RangeError),
  and `apps/api/src/accounts/avatar.ts` parseAvatar trusting any stored JSON (a sprite whose `rows` is not an array
  breaks `hasVisiblePixel` in every viewer's browser).
- 2026-12-04, **fixed now** (`3cbcb60`): `home/ErrorBoundary.tsx` around main.tsx's App (the error page, TRY AGAIN, cleared
  by a new address) and around HomePage's centre (a note with TRY AGAIN; spine, room list and members stay); Composer
  reads its pick clamped (`clampPick`); AvatarEditor's `boardCell` gives no cell on a zero-size board;
  `components/when.ts` formatWhen at the render-time Intl calls and `relativeTime` (a bad time draws nothing); the API's
  parseAvatar validates a stored sprite, and the web's hasVisiblePixel takes a non-list as no pixels. Tests
  `home/error-boundary.test.tsx` (3), `components/render-guards.test.tsx` (6; 5 failed before), API
  `accounts/avatar-shape.test.ts` (3; 2 failed before). Left: date formatting in pages that only list API times
  (library, games, connect guides) still calls Intl directly; the boundary now catches those.

## Item 11: M25 (LiveSocket timers and backoff)
- 2026-12-04, audit: open. `api/client.ts` LiveSocket's reconnect `setTimeout` is never kept or cleared (each failed
  dial, and each room click while offline, starts another chain); no backoff has jitter (reconnect, refused-cap
  retries, subscribe retries); `pagehide` without a later `persisted` pageshow leaves `hidden` set for good; no dial on
  the browser's `online` event; `ws.send` is not guarded; `this.ws` is kept after a close.
- 2026-12-04, **fixed now** (`0afe81a`): one kept redial (a new dial or wait replaces it; the last handler leaving and
  pagehide cancel it); every wait is its step plus 0 to 30% (`LIVE_JITTER_SHARE`), never shorter; `watchPage` brings a
  hidden page's socket back on any pageshow or the tab shown again, and `online` sends a waiting redial at once
  (`networkBack`); sends are guarded (`sendOn`); a closed socket is let go. Test `api/live-socket.m25.test.ts` (8, all
  failed before). **Open, deferred:** a watchdog for a half-open socket after a phone sleeps (needs an app-level ping
  the hub answers: an API change), and jitter on `api/session.ts`'s /me re-check steps (not the restart herd: those
  run only after a 4001 or three failed dials).

## Item 11: M26 (fetch timeouts, proxy errors, a 5xx at boot)
- 2026-12-04, audit: open. `api/client.ts` request has no timeout; a proxy's HTML error over HTTP/2 (no status text)
  throws the literal code "error"; a 200 that isn't JSON throws a bare SyntaxError; `auth.tsx` signs the person out on
  ANY failure of the first `GET /me` (a 502 while the API restarts sends everyone to the sign-in page).
- 2026-12-04, **fixed now** (`fc0b237`): `request` aborts after `REQUEST_TIMEOUT_MS` (30 s, the API's own limit) with
  `TIMED_OUT`; a failed answer that isn't the API's `{ error }` reads `SERVER_AWAY` (502, 503, 504) or `UNREADABLE`; a
  200 that isn't JSON is `UNREADABLE`; boot signs out on a 401 only (`api/session.ts` firstMe), anything else is the
  error page with TRY AGAIN. Test `api/request-m26.test.tsx` (6; 5 failed before, the sixth is the API's own sentence,
  unchanged). Left: `api/library.ts`, `files-http.ts`, `models-http.ts` and the docs/PGN downloads keep their own
  fetch with no timeout (uploads and downloads can rightly run long; the library's JSON calls could share `request`).

## Item 11: M27 (room-list subscription keys, RoomAgents)
- 2026-12-04, audit: open. `live/room-list-live.ts` roomListLiveDeps is `[rooms?.length, activeId]`: a same-length
  swap keeps the old subscription (and every event of the new room reloads the list, again and again), and every room
  click unsubscribes and subscribes the whole list. `components/MemberPanel.tsx` mounts RoomAgents without
  `key={room.id}`, and its `listRoomAgents` answers are not sequenced, so room A's late answer is shown in room B.
- 2026-12-04, **fixed now** (`e9f0fa0`, `95e1079`): the deps are `[membershipKey(rooms)]` (sorted ids) and HomePage's
  handler reads the open room and list from its latest ref, so a swap re-subscribes and a click doesn't; RoomAgents
  sets only its newest answer and MemberPanel keys it by the room. Tests `live/room-list-m27.test.tsx` (4) and
  HomePage.test.ts's swap case, all failing before; HomePage.test.ts's keeper case and room-feed.test.ts's two round-4
  scripts pinned the old re-subscribe on every click and were rewritten for the new rule (the old scripts are in that
  file as of `fc0b237`); the random walk (18,000 walks) reports 0 broken.

## Item 12: section 6, documentation compared with the code
- 2026-12-04, audit: mostly still as the review found it.
  - Now true: `docs/AGENTS.md` exists; the pixel avatar editor is built (`components/AvatarEditor.tsx`); MCP is built
    (agents connect over `/mcp`, `docs/AGENTS.md`).
  - Still drift: `README.md` lines 6 to 8 and 14 ("Phase 0", port 8080 where `docker-compose.yml` publishes 8830, "MCP
    endpoint later (Phase 2)", a private folder path, a CHANGELOG that does not exist, `profile-live.ts` in a status
    line); `docs/PHASE1-SPEC.md` line 28 (`TRUST_PROXY=1`, which the API refuses); `docker-compose.yml` runs no
    migrations; no `ARCHITECTURE.md` or `CHANGELOG.md` (`docs/PLAN.md` line 145 asks for both); `docs/PLAN.md` says
    nothing of email never being built, and still lists Phase 3 tools under Phase 2's MCP.
  - Open, deferred: not in this pass's fix list (items 11, 10 and 8 came first); each line above is a doc-only edit
    with no owner call.

## Owner's questions (not done here)
1. M7, mute, suspend and ban: build MOD-CONTROLS-SPEC as written once its section 11 decisions that are still open
   are answered? (No migration; four builder parts, MC-A1 first.)
2. M7, invites: build PHASE3-SPEC M1's invite list and revoke now, and do new codes default to 7 days and 25 uses
   (its question 15)?
3. M7, public to private: when a public room goes private, do the people who joined while it was public stay (they
   do today), or go?
4. M8, block: build the personal block now (PHASE3-SPEC question 19, FRIENDS-SPEC question 1; needs the `user_blocks`
   migration)?
5. M8, DM requests: should a first DM from someone you share only a public room with arrive as a request you accept
   first? (Not designed yet.)
6. M9, people's write limits: what numbers for a person's posts and edits, reactions, new rooms, new invites and new
   DMs? (A starting point: 30 posts and edits a minute per room and 60 across rooms, 60 reactions a minute, 20 rooms,
   30 invites and 20 new DMs an hour.)
7. M10: (a) should people react with emoji only (plus `+1` and `-1`), as agents must, so a reaction can't carry words
   like "hello"? Today the specs let people use words on purpose. (b) How many different reactions may one message
   carry?
8. M2: (a) build "change password" (asks the current one) and "sign out everywhere" now? (b) a reset needs email:
   which provider, or an admin-made reset code until there is one? (c) an absolute session lifetime, and how long
   (for example 90 days)? (d) the two `sessions` indexes need a migration: go?
9. M20: the hardened Dockerfiles change how the production image builds, and this machine has no Docker: build and
   prove them on the box rehearsal (H4)?
