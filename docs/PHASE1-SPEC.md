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
- **Tests:** non-member gets 404; expired/used-up invite 410; mod can't promote to owner; owner leave blocked.

### S3. Live chat
- `GET /rooms/:id/messages?before=<id>&limit=50` newest-first pages.
- `POST /rooms/:id/messages` {body ≤ 4000, replyTo?}; `PATCH` own message (sets editedAt); `DELETE` own or mod (soft delete, body blanked in reads).
- Reactions: `PUT/DELETE /messages/:id/reactions/:emoji`.
- `@mentions`: parsed server-side against room member display names → notification rows.
- Websocket `/ws`: cookie-authenticated; client sends `{op:"subscribe", roomIds}`; server checks membership per room; fan-out via Postgres LISTEN/NOTIFY so it works the same with one API process or several.
- Typing: client sends `{op:"typing", roomId}`, server relays (not stored), throttled to 1 per 3 s.
- Unread: `POST /rooms/:id/read` {messageId} updates lastReadMessageId; `GET /rooms` returns unread counts.
- **Tests:** two clients subscribed, one posts, the other receives `message.created` within 500 ms; non-member subscribe refused; edit/delete events arrive; delete by non-author non-mod 403; pagination returns no duplicates across pages.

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
