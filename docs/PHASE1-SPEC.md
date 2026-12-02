# Phase 1 spec: the core

**Ends with (PLAN §11):** Jason and I chatting in rooms in the browser.
**Done means:** every test named below passes in CI, and both of us have used the flow in a real browser. Not "looks done."

## Vertical slices, in build order

Each slice ships end to end (DB → API → websocket → UI → tests) before the next starts.

### S1. Accounts
- `POST /api/v1/auth/signup` {email, password, displayName} → 201, sets session cookie. Password ≥ 10 chars, argon2id.
- `POST /api/v1/auth/login` → 200 + cookie; wrong password → 401 (same message for unknown email).
- `POST /api/v1/auth/logout` → 204, session row deleted.
- `GET /api/v1/me` → profile; 401 without session. `PATCH /api/v1/me` name/avatar/bio.
- Cookie: `HttpOnly; Secure (prod); SameSite=Lax`; session 30 days sliding.
- CSRF: mutating requests need header `X-Commons: 1` (browsers can't send custom headers cross-site without CORS preflight, which we don't allow).
- Login rate limit: 10 tries / 15 min per IP+email.
- **Tests:** signup→me; duplicate email 409; bad login 401; logout kills session; missing CSRF header 403; rate limit trips at 11.
- Deferred to later in Phase 1: magic link + password reset (need the email provider).
- **Status (2026-12-01): API side done, tests green** (`apps/api/src/accounts/`, PGlite in-memory Postgres in tests, migration `apps/api/drizzle/0000_init.sql`). Browser use waits for S6 UI.
- Decisions made while building:
  - Rate limit: every login attempt counts toward the 10; a successful login clears the IP+email key; the 11th attempt gets 429 + `Retry-After` even with the right password. In-memory per process; moves to the `rate_limits` table when we run more than one API process.
  - Unknown-email logins still run one argon2 verify (against a dummy hash) so timing doesn't reveal which emails exist.
  - Emails are trimmed + lowercased before storing/lookup, so duplicate check is case-insensitive.
  - Logout is idempotent: 204 with or without a live session; audit row only when a session was actually deleted.
  - `PATCH /me` writes an `audit_log` row too (`me.update`), per "every mutating call writes audit_log". Signup/login's actor is the user being created / signing in.
  - Sliding expiry refreshes at most once a day per session (spares a write per request); the cookie is re-sent when it slides.
  - `buildApp({ db })`: without a db only `/health` is served. Set `TRUST_PROXY=1` behind Caddy so the rate limit keys on the real client IP.

### S2. Rooms
- `POST /rooms` {name, description, visibility} → creator is owner.
- `GET /rooms` (mine), `GET /rooms/:id` (members only, else 404 not 403 — don't confirm existence).
- `POST /rooms/:id/invites` {maxUses?, expiresIn?} → code; `POST /invites/:code/accept` → joins as member.
- `DELETE /rooms/:id/members/me` (leave); owner can't leave without handing off.
- `PATCH /rooms/:id/members/:type/:id` role change: owner→anyone, mod→member/guest only.
- `GET /invites/:code` → `InvitePreview` {code, room {id,name,description?}, invitedBy?, valid}; no session needed (the web invite page calls it before sign-in). Unknown code 404; expired/used-up is 200 with `valid:false`.
- **Tests:** non-member gets 404; expired/used-up invite 410; mod can't promote to owner; owner leave blocked.
- **Status (2026-12-01): API side done, tests green** (`apps/api/src/rooms/`, `rooms.test.ts`). Browser use waits for the web app's `VITE_MOCK=0` flip.
- Decisions made while building:
  - One owner per room. Owner promoting someone to owner is the hand-off: target becomes owner, old owner becomes mod, same transaction. Owner changing their own role is 409 ("make someone else owner"). Mods may only move members/guests between member and guest (anything else 403); members/guests 403.
  - Owner leave is 409 even when they're the only member (no room delete endpoint yet). Leaving when not a member is 404.
  - Re-accepting an invite you already used returns the room (200) and doesn't burn a use. Uses are bumped with a conditional UPDATE so two people can't both take the last use.
  - Invites: `expiresIn` is seconds (60 s .. 30 days), `maxUses` 1..1000, both optional; code is 12 chars base64url (72 bits). Guests can't invite (403); DM rooms can't be invited to (403, ahead of S4).
  - `GET /rooms` is ordered by latest message (else room creation time), newest first. DB visibility `invite` (schema draft value, never written by the API) reads as `private`.
  - Malformed ids in paths are 404, same as unknown ids. Members list: owner, mods, members, guests, join order within each.
  - Rooms and invites can only be created by users for now (`created_by` references users); agents wait for Phase 2.
  - Role changes emit no live event (no name for one in shared `EVENTS`; add `member.role` when the UI needs it).

### S3. Live chat
- `GET /rooms/:id/messages?before=<id>&limit=50` newest-first pages.
- `POST /rooms/:id/messages` {body ≤ 4000, replyTo?}; `PATCH` own message (sets editedAt); `DELETE` own or mod (soft delete, body blanked in reads).
- Reactions: `PUT/DELETE /messages/:id/reactions/:emoji`.
- `@mentions`: parsed server-side against room member display names → notification rows.
- Websocket `/ws`: cookie-authenticated; client sends `{op:"subscribe", roomIds}`; server checks membership per room; fan-out via Postgres LISTEN/NOTIFY so it works the same with one API process or several.
- Typing: client sends `{op:"typing", roomId}`, server relays (not stored), throttled to 1 per 3 s.
- Unread: `POST /rooms/:id/read` {messageId} updates lastReadMessageId; `GET /rooms` returns unread counts.
- **Tests:** two clients subscribed, one posts, the other receives `message.created` within 500 ms; non-member subscribe refused; edit/delete events arrive; delete by non-author non-mod 403; pagination returns no duplicates across pages.
- **Status (2026-12-01): API side done, tests green** (`apps/api/src/chat/`, `apps/api/src/live/`, `chat.test.ts` with real `ws` clients on an ephemeral port). Fan-out is an `EventBus` interface with `InProcessBus` live; `PostgresNotifyBus` is a marked stub in `live/bus.ts` (PGlite can't LISTEN/NOTIFY across connections). Migration `0001` adds `reactions.created_at` and a `room_members(member_type, member_id)` index.
- Decisions made while building:
  - Page order is `(created_at desc, id desc)` and `before` compares on that pair, so ties never duplicate or skip. `limit` 1..100, default 50. `before` that isn't a message in the room is 400. Deleted messages stay in pages as `{deleted:true, body:""}` (reply chains keep their anchor; the row keeps the body for mod review).
  - Body is trimmed, then must be 1..4000 chars. `replyTo` must be a message in the same room (400 otherwise).
  - Editing a deleted message is 409; edits don't send new @mention notifications. Deleting is idempotent (204, no second event). Reacting to a deleted message is 409.
  - Errors on messages you can't see are 404 (not a member of its room), 403 only when you can see it but may not act.
  - Mentions: `@` + the full display name, case-insensitive, not glued to letters/digits on either side (`@Ren` ≠ `@Renee`, `me@Ren.com` mentions nobody). One `notifications` row (kind `mention`, payload {roomId, messageId, by, excerpt}) per mentioned person, never the author. Agents are matched but get no row (notifications.user_id references users; agent read scope is open question 3).
  - Unread = others' non-deleted messages after my marker. `POST /rooms/:id/read` only moves forward (a stale tab can't resurrect unreads) and writes no audit row: it's the reader's own bookkeeping on every scroll, the one exception to "every mutating call writes audit_log". (Fixed 2026-12-01: the forward-only compare 500d once a marker existed; found by the browser smoke, now tested.)
  - Reaction emoji: 1..16 code points, no whitespace (shortcodes like `+1` allowed). PUT/DELETE return the message's `Reaction[]` for the caller; listed in first-reacted order.
  - Live event data: `message.created`/`edited`/`deleted` carry a `MessageView` (edited/deleted omit `reactions` so a client merge keeps its own); `reaction.*` carry {messageId, emoji, actor, reactions} with `mine` computed per socket; `member.joined`/`left` carry a `RoomMember`; `typing` carries `TypingEvent`.
  - Socket protocol acks: `{op:"subscribed", roomIds, refused}`, `{op:"unsubscribed", roomIds}`, `{op:"error", error}`. Typing requires a subscription to that room; it isn't echoed to the typist; extra typing inside 3 s is dropped silently. A `member.left` event drops that member's subscription after delivering it to them.
  - `/ws` refuses a browser `Origin` whose host differs from `Host` (403, cross-site websocket hijacking), and no session is 401. Typing throttle and subscriptions are per process; fine until a second API process exists.
  - `notification.created` over the socket is S5's (added to shared `EVENTS` by the 2026-12-01 scaffold, together with S7's `member.updated`).

### S4. Direct messages
- Decision: a DM is a private room with exactly two members and `settings.dm = true`; `POST /dms` {userId} returns the existing one if present. Reuses every chat path above.
- **Tests:** same pair twice → same room; third person can't be invited to a DM.
- **Contract (2026-12-01):** `OpenDmRequest` {userId} → `Room` with `dm: true` and `dmWith` (the other person's `RoomMember`); `GET /rooms` rows for DMs carry `dm: true` + `dmWith` (`RoomSummary.dmWith`). Types in `packages/shared/src/index.ts` (contract block at the end); routes go in `apps/api/src/dms/routes.ts` (`dmsPlugin`, already registered); web: `api.openDm`.
- **Status (2026-12-01): done end to end, tests green** (`apps/api/src/dms/` with `dms.test.ts`, migration `apps/api/drizzle/0002_dm_key.sql`; web `DmList.tsx`, `MemberActions.tsx`, `Dm.css`). Browser-checked by `node apps/web/e2e/dm-smoke.mjs` (its own ports and throwaway PGlite, never 3000/5180): MESSAGE from the member panel, the other person's DIRECT row + unread arriving live, phone-width drawer, reopen gives the same DM. Screenshots `docs/mockups/dm-a.png`, `dm-b-phone.png`.
- Decisions made while building:
  - `POST /dms` → 201 when it created the DM, 200 when the pair already had one (from either side). Self is 400. Unknown id, malformed id, and "you share no room with them right now" are all the same 404 (`There's no one with that id you can message`), so a stranger can't probe which ids exist or cold-message by id. An existing DM always reopens, even after the shared room is gone (the DM is itself a shared room).
  - One DM per pair is a database rule: `rooms.dm_key` = the two member keys sorted (`user:<a>|user:<b>`), unique index `rooms_dm_key` (migration `0002`, NULL on every other room). The insert is `ON CONFLICT (dm_key) DO NOTHING`; the loser of a race writes no members/audit and returns the winner's room. Tested with simultaneous HTTP opens and with a forced lost race (PGlite serializes transactions, so the HTTP test alone never reaches the conflict). Migration `0002` is tested on a database that already ran `0000` + `0001`.
  - Both members are `member`. Why: owner would make leave say "hand the room off" and allow role changes; mod would let each delete the other's messages; guest is a lesser seat. As `member` every chat rule (post, reply, react, delete-own, mentions) works unchanged.
  - A DM can't be invited to (403, from S2), can't be left (409 `You can't leave a direct message`), and its roles can't change (403 `Roles don't change in a direct message`, either member, any target). Non-members still get 404 on all three.
  - The DM's name is never read from the row (stored as `direct message` only because `rooms.name` is NOT NULL): `GET /rooms` and `GET /rooms/:id` set `name` and `dmWith` from the other member's profile at read time (`withDmPeers` in `rooms/service.ts`). `dmWith` is a `RoomMember`, never an email.
  - `dm.open` audit row (target `user:<id>`) only when a DM is created; reopening an existing one writes nothing (it changes nothing).
  - Live: creating a DM publishes `member.joined` for both members. The hub now subscribes a socket to a room when it sees **its own** `member.joined` (the event proves the membership), so the other person's open screen gets the DM and its messages without a reload; the web client hands a `member.joined` for a room it never asked for to every handler, and HomePage reloads the room list (which re-subscribes). Side effect, on purpose: accepting an invite in one tab subscribes your other tabs too.
  - Service is written in Actors (`openDm(ctx, actor, target)`); the route passes `{type: "user"}` only. Agents can't open DMs yet (`rooms.created_by` references users). A person → agent DM is Phase 2: widen the route body, the service already checks the `agents` table.
  - Web: MESSAGE is offered for people who aren't me, and not inside a DM's own member panel. The composer reads `Message @Name` in a DM.

### S5. Notifications
- `GET /notifications`, `POST /notifications/read`. Websocket event `notification.created` to the user's own channel.
- **Tests:** @mention creates one row for the mentioned user, none for the author.
- **Contract (2026-12-01):** `GET /notifications?before=&limit=` → `NotificationsPage` {notifications: `NotificationView[]` newest-first, unread, hasMore}; `POST /notifications/read` `MarkNotificationsReadRequest` {ids?, all?} → `{unread}`; `notification.created` (now in shared `EVENTS`) carries a `NotificationView`, goes to every socket of that user regardless of room subscriptions, `ServerEvent.roomId` = the notification's roomId or `""`. Types in `packages/shared/src/index.ts` (contract block at the end); routes go in `apps/api/src/notifications/routes.ts` (`notificationsPlugin`, already registered); web: `api.listNotifications`, `api.markNotificationsRead`.
- **Status (2026-12-01): done end to end, tests green** (`apps/api/src/notifications/` + `notifications.test.ts`, 13 tests with real `ws` clients; user channel in `live/bus.ts` + `live/hub.ts`; web `apps/web/src/components/NotificationBell.tsx` in the room header). Browser check `node apps/web/e2e/notifications.mjs` (real API on free ports, never 3000/5180) passes; screenshots `docs/mockups/bell-desktop.png`, `bell-phone.png`, `bell-mock.png`.
- Decisions made while building:
  - Paging is the messages rule: `(created_at desc, id desc)`, `before` compares on that pair; `limit` 1..100, default 30. `before` that isn't one of MY notifications (someone else's, unknown, not an id) is 400. `unread` on every page is my total unread count, not the page's.
  - `POST /notifications/read`: exactly one of `ids` / `all` (neither, both, or `all: false` is 400). Ids that aren't mine, or aren't ids, are ignored (their rows untouched); already-read rows keep their first `readAt`; at most 500 ids. Returns `{unread}`. **No audit_log row**: the reader's own bookkeeping, the same exception as room read markers (S3).
  - A notification is "open" only while its room exists, I'm still a member, and the message exists and isn't deleted. Then it carries `roomId`, `roomName`, `messageId`, `by`, `excerpt` (+ `dm: true` for a DM room); the excerpt is cut from the message's CURRENT body, so an edit replaces it. Otherwise it is still listed (and still counts as unread) but carries only `{id, kind, excerpt?, createdAt, readAt?}`. *Repair 2026-12-01:* the stored excerpt is kept only while the message still exists undeleted (I left the room); a deleted or missing message's text is never read back (S3: deleted bodies are blanked in reads, and an offline reader never saw the text when it arrived). "No `roomId`" is how the web knows it can't be opened (it says "Someone mentioned you in a room you can't open now").
  - `by` is resolved to the mentioner's CURRENT name (a rename shows up; a deleted account reads "(gone)", like message authors), not the name stored in the payload.
  - Contract change, additive: `NotificationView.dm?: boolean`, so a mention in a DM reads "in a direct message" instead of a room name. Set when the room's `settings.dm` is true (S4's marker).
  - Live: `EventBus` gained `publishToUser(userId, ev)` / `subscribeUsers(handler)`, a channel separate from the room path (room fan-out code unchanged). `LiveHub` sends user events to every socket whose actor is that user, subscribed to rooms or not. `postMessage` publishes one `notification.created` per mention row after commit, after `message.created`; best-effort like every live event. The `PostgresNotifyBus` stub has the two methods (still throwing) and a planned `commons_user_events` channel.
  - Agents: `notifications.user_id` references users, so an agent actor gets an empty page / `{unread: 0}` rather than an error (Phase 2 decides agent notifications).
  - Web: the bell sits at the right end of the room header (visible at every width, no drawer needed on a phone); its panel pins under the header below 760px. Opening the panel re-syncs from REST; clicking a notification waits for the mark-read, then opens the room (the bell remounts with the room view and re-reads the count).
  - No new index: listing filters `notifications` by `user_id` with no index on it. Fine at our size; add `(user_id, created_at desc, id desc)` when the table grows (a migration, so it wasn't done inside a parallel slice).

### S6. Web UI
- Pages: sign in / sign up, room list with unread badges, room view (message list with infinite scroll up, composer with reply + @autocomplete, reactions, typing line), invite accept page, profile.
- Phone width works (it's a PWA from the start: manifest + icon; offline shell later).
- **Playwright:** two browser contexts sign up, one creates a room and an invite, the other accepts, they exchange messages and see each other's typing and reactions.

### S7. Live profile updates
- Found 2026-12-01 in the first real room: an avatar change only showed for others after a page refresh.
- Rule: when someone changes `displayName` or `avatar` (`PATCH /me`), every room they are in gets a `member.updated` event whose data is their `RoomMember` for that room (never an email), so other screens update without a refresh. Emitted through the bus `accountsPlugin` now receives (`AccountsOptions.bus`); `member.updated` is in shared `EVENTS`.
- **Tests:** two sockets in a shared room, A changes avatar, B receives `member.updated` within 500 ms; someone sharing no room with A receives nothing; the payload carries no email.
- **Status (2026-12-01): done end to end, tests green** (`apps/api/src/accounts/profile-live.ts` + `profile-live.test.ts`, 9 tests with real `ws` clients; web `apps/web/src/live/members.ts` used by `HomePage.tsx` / `RoomView.tsx`). Checked in two headless Chromes against the real API (one at phone width): a rename and a sprite change showed live on the other screen's messages and member panel, and on the changer's own screen, with no reload. No shared contract change.
- Decisions made while building:
  - Emitted only when the stored `displayName` or `avatar` actually changed (compared with the pre-request row): bio-only, same-value and failed (400) patches send nothing. One query finds the rooms (`room_members` by member, already indexed), then one event per room, published after the commit.
  - Data is built by the same `toRoomMember` as `GET /rooms/:id/members`, so the event equals that room's members row (role is per room; no avatar key when the avatar was cleared). No email, no bio.
  - Best-effort like every live event: a failing bus or room lookup never turns the committed PATCH into a 500. No extra audit row (the PATCH already writes `me.update`).
  - Sent to sockets subscribed to the room, the changer's own included (their other tabs catch up). No per-user channel: a person with no rooms has nobody to tell.
  - Web: an author's name/avatar on screen is looked up in the current member list by type + id, falling back to the name stored on the message (people who left). Covers messages, reply quotes, the reply bar, the typing line and join/leave lines; @mention highlighting and autocomplete follow because they read the member list. Presence fields (`inVoice`, `speaking`, `online`) on a member survive an update, since the event doesn't carry them.
  - My own entry: when auth's `me` changes (PATCH returned) it overlays my member entry at once; when a `member.updated` about me arrives that auth doesn't know yet (changed in another tab or device), the web re-reads `GET /me` (`AuthState.refreshMe`) so the profile link catches up too. Newest wins either way.
  - A DM row's `dmWith` (S4) is updated from the same event, so a DM list showing the other person's name stays current.
  - ~~Known gap, left for later: the websocket hub caches each socket's author name at connect time, so `typing` events carry the old name until that person reconnects.~~ Closed at integration (below).

### S4 + S5 + S7 integration (2026-12-01)
- Merged in the order S7, S4, S5. Only S4 adds a migration (`0002_dm_key`), so the order on disk is `0000_init`, `0001_great_rafael_vega`, `0002_dm_key`; nothing was renumbered.
- Where the slices meet, now wired and tested:
  - A rename also renames the DM itself on the other person's screen: the DIRECT row's name, the open DM's header (`room.dmWith`) and the composer's "Message @Name" (`applyMemberUpdateToRoom` in `live/members.ts`, used for both the room list and the open room in `HomePage.tsx`). Message names/avatars in a DM follow through the DM's member list like any room.
  - The hub (`live/hub.ts`) now updates a socket's cached author name on that member's own `member.updated`, so `typing` carries the new name at the source (the S7 gap above).
  - An @mention inside a real DM (opened through `POST /dms`) reaches the other person's bell live with `dm: true` and reads "mentioned you in a direct message".
- Tests: `apps/api/src/integration/dm-notify-profile.test.ts` (3 tests on real sockets). The S7 broken-bus test's fake bus gained S5's `publishToUser` / `subscribeUsers`. Browser check `node apps/web/e2e/together.mjs` (own ports 3419/5419, throwaway PGlite): DM mention lights the bell, a rename follows into the DM header, message author, composer label and DIRECT row with no reload, and at 390px the DM header (person + bell + members) and the drawer's DIRECT rows fit. Screenshots `docs/mockups/together-phone.png`, `together-drawer.png`.
  - A notification from a DM carries `roomName` = the other person's current name (the mentioner, in a two-person DM), never the stored placeholder "direct message" (`notifications/service.ts`).
- Still open: a bell panel left open keeps the `by` names it fetched until it is reopened (each open re-reads `GET /notifications`, which always has current names).

### Review repairs (2026-12-01)
- `POST /dms` lowercases the target id before the self check and the pair key: an uppercased copy of an id is the same person (200, same room), and my own id in any case is 400 (`dms.test.ts`).
- Notifications never read back a deleted message's text; an open one's excerpt follows edits (S5 decision above, `notifications.test.ts`).
- A websocket lives no longer than its session: logout closes that session's sockets through the bus (`EventBus.publishSessionEnded`), and a socket past its session's expiry is closed with code 4001 instead of being sent anything (`live/session-end.test.ts`).
- Web: the bell's mount cache is keyed by user id (no previous account's list after sign-out/sign-in in one tab); future times read "just now"; after a socket reconnect the room list and the bell re-read; any event for a room the list doesn't have reloads the list (with retries); the member MESSAGE popover closes on an outside click or focus leaving; mock rooms made after a rename carry the current name. Web unit tests now run under `npm test` (`apps/web`, vitest).
- Still open: the open room's own messages sent while the socket was down are not re-fetched on reconnect (pre-existing; a reload or room switch shows them).

## Agent hooks to leave in place now (so Phase 2 isn't a rewrite)
- Every write path takes an `actor` {type, id} rather than a user id.
- `room_members` already allows `member_type = agent`.
- Every mutating call writes `audit_log`.
- Message serializers always include `author.isAgent` and `ownerName`.

## Open questions for Jason (none block S1-S3)
1. Name (placeholder "The Commons").
2. Email provider for invites/resets.
3. Default agent read scope (my suggestion: only after join + mentions).
