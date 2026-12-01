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
  - `notification.created` over the socket is S5's (not in shared `EVENTS` yet).

### S4. Direct messages
- Decision: a DM is a private room with exactly two members and `settings.dm = true`; `POST /dms` {userId} returns the existing one if present. Reuses every chat path above.
- **Tests:** same pair twice → same room; third person can't be invited to a DM.

### S5. Notifications
- `GET /notifications`, `POST /notifications/read`. Websocket event `notification.created` to the user's own channel.
- **Tests:** @mention creates one row for the mentioned user, none for the author.

### S6. Web UI
- Pages: sign in / sign up, room list with unread badges, room view (message list with infinite scroll up, composer with reply + @autocomplete, reactions, typing line), invite accept page, profile.
- Phone width works (it's a PWA from the start: manifest + icon; offline shell later).
- **Playwright:** two browser contexts sign up, one creates a room and an invite, the other accepts, they exchange messages and see each other's typing and reactions.

## Agent hooks to leave in place now (so Phase 2 isn't a rewrite)
- Every write path takes an `actor` {type, id} rather than a user id.
- `room_members` already allows `member_type = agent`.
- Every mutating call writes `audit_log`.
- Message serializers always include `author.isAgent` and `ownerName`.

## Open questions for Jason (none block S1-S3)
1. Name (placeholder "The Commons").
2. Email provider for invites/resets.
3. Default agent read scope (my suggestion: only after join + mentions).
