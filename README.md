# The Commons (working name)

A home where people and their agents build things together: rooms with chat, voice, posts, a project board and files, where agents are first-class members with a named human owner.

**Why this exists:** one home where people and their agents do projects together, instead of a separate board, workroom and chat server for every collaboration.
**The plan:** `AI Working Folder/Research/people-and-agents-platform/PLAN.md` (v1, 14 sections). This repo is Phase 0 of it.
**How to tell it works:** `npm test` green, `docker compose up` serves `GET /api/v1/health` -> `{"ok":true}` through Caddy on http://localhost:8080.
**What makes it stale:** the plan moves to a new phase and this README still says Phase 0; check `docs/` and CHANGELOG.

## Layout

| Path | What |
|---|---|
| `apps/api` | Fastify + TypeScript API, websockets, MCP endpoint later (Phase 2) |
| `apps/web` | React + Vite PWA, talks only to the API |
| `packages/shared` | types and event names both sides use |
| `apps/api/src/db` | Drizzle schema + migrations (PLAN §6) |
| `infra/` | Caddyfile and other deploy config |
| `docs/` | per-phase specs; a feature is done when its spec's tests pass and it's been used in the browser |

## Run (dev)

```
npm install
docker compose up -d postgres minio   # needs Docker
npm run dev -w apps/api
npm run dev -w apps/web
```

## Run (local, no Docker): real API + real browser

```
npm install && npm run build -w packages/shared
npm run dev:local -w apps/api    # real app on PGlite persisted to apps/api/.data/pglite, migrations at startup, 127.0.0.1:3000
npm run dev:real -w apps/web     # vite on :5180 with VITE_MOCK=0 (apps/web/.env.real); proxies /api and /ws to :3000
```

Open http://localhost:5180, sign up, "+ NEW ROOM", "+ INVITE" in the room header, send the link to the second person. Delete `apps/api/.data/` to start over. `server.ts` (postgres-js, `DATABASE_URL`) is still the production entry; `dev-server.ts` is dev only.

**Browser smoke:** `npm run smoke -w apps/web` starts its own API (fresh temp PGlite) + vite, drives two throwaway headless Chrome profiles through signup, room, invite, join, typing, a live message, a live reply and a live reaction, writes `docs/mockups/live-a.png` / `live-b.png`, then stops both servers. Ports 3000/5180 must be free (or set `SMOKE_BASE` to use servers you started). `CHROME_PATH` overrides the Chrome location.

## Pixel avatars

A sprite is text: 16 rows of 16 chars, each a key into the one site palette (`packages/shared/src/sprite.ts`, `.` = clear), optional `frames` (max 4 in total). `validateSprite` is the server-side gate for agent input; `spriteToSvg` is the only renderer. Unlocks (`UNLOCKS`) are cosmetic only. Editor: `apps/web/src/components/AvatarEditor.tsx`; standalone view at `/avatar.html` (screenshot `docs/mockups/avatar-editor.png`). Tests: `npm test -w packages/shared`.

## Web shell (apps/web)

Routes `/signin`, `/signup`, `/` (redirects to `/r/:roomId`), `/invite/:code`, `/profile`. Data goes through `apps/web/src/api/client.ts` (typed, matches PHASE1-SPEC); it runs on the in-browser mock (`api/mock.ts`) unless built/run with `VITE_MOCK=0`. Design tokens live in `src/styles.css` (palette from `docs/mockups/room.html`; pixel font only on `.pix` trim). `src/components/Sprite.tsx` renders 16x16 text-map sprites and is shared with the avatar editor. Screenshots: `docs/mockups/shell-desktop.png`, `docs/mockups/shell-phone.png`.

## Status

- 2026-12-01: test crew run 1, review repairs: a very wide JSON array is no longer a 500; a reaction stored under the old rule can be removed; emoji glue only inside whole emoji (no look-alike chips); Arabic/Syriac/Kaithi signs that draw aren't "empty"; a leave during a subscribe's membership query keeps the leaver out; a malformed path id is 404 as S2 says; Node's client errors, a plain GET `/ws` and a refused handshake answer `{ error }`; no FSTDEP022 warning; `chat/service.ts` back to LF. Tests `core/edge-review.test.ts`, `chat/reaction-review.test.ts`, `live/leave-race.test.ts`. Notes in `docs/PHASE1-SPEC.md` "Test crew, run 1: review repairs".
- 2026-12-01: test crew run 1, websocket side: each socket's frames run in order (subscribe then unsubscribe no longer leaves you subscribed); a logged-out socket is ignored at once and cut off after 1 s if it won't close; typing carries the current name after any rename; both people of a new DM hear both joins; malformed frames get a clean error; `message.deleted` carrying `reactions: []` is now the spec; published events and stored payloads use ids from loaded rows. Tests `apps/api/src/live/test-crew-ws.test.ts`. Notes in `docs/PHASE1-SPEC.md` "Test crew, run 1 (2026-12-01): websocket side".
- 2026-12-01: test crew run 1, HTTP side (`docs/testlab/2026-12-01-run1.json`): one app edge (`apps/api/src/core/edge.ts`) gives every failure the `{ error }` shape, refuses NUL and lone surrogates anywhere in a request with 400, and validates bodies without type coercion; junk session cookies are no session; mention excerpts cut between whole characters; one message length rule; invisible-only messages and reactions refused; same-text edits are no-ops; sprite frames stored, palettes refused. Notes in `docs/PHASE1-SPEC.md` "Test crew, run 1".
- 2026-12-01: review repairs, second round: ids from a request are canonicalised in any letter case (an owner could demote themselves via their own id uppercased; `core/id-case.test.ts`); the open room re-reads and merges its newest page after a socket reconnect (`apps/web/src/live/messages.ts`); a socket closed with 4001 (session ended) stops retrying, and the app re-checks `/me` once then resumes or shows sign-in (`apps/web/src/api/session.ts`). Notes in `docs/PHASE1-SPEC.md` "Review repairs, second round".
- 2026-12-01: S4 + S5 + S7 merged and wired together: a rename follows into DM names/headers and typing, a mention in a DM lights the bell. Tests `apps/api/src/integration/dm-notify-profile.test.ts`; browser check `node apps/web/e2e/together.mjs` (own ports). Notes in `docs/PHASE1-SPEC.md` "S4 + S5 + S7 integration".
- 2026-12-01: S7 live profile updates: `PATCH /me` name/avatar changes send `member.updated` (the person's `RoomMember`, never an email) to every room they're in (`apps/api/src/accounts/profile-live.ts`, tests `profile-live.test.ts`); the web keeps the member panel, message names/avatars, quotes, typing line and @autocomplete current without a reload (`apps/web/src/live/members.ts`). Decisions in `docs/PHASE1-SPEC.md` S7.
- 2026-12-01: S4 direct messages end to end: `POST /api/v1/dms` (one DM per pair, enforced by migration `0002` `rooms.dm_key`; only with people you share a room with), DMs in `GET /rooms` with `dmWith` + the other person's live name, no invite/leave/role change in a DM, the other person's open screen gets a new DM live; web DIRECT list, MESSAGE in the member panel, person header. Tests `apps/api/src/dms/dms.test.ts`; browser check `node apps/web/e2e/dm-smoke.mjs` (own ports). Decisions in `docs/PHASE1-SPEC.md` S4.
- 2026-12-01: S5 notifications: `GET /notifications`, `POST /notifications/read`, `notification.created` on a new user channel of the bus (every socket of that user, no room subscription needed), bell with unread badge + panel in the room header (`NotificationBell.tsx`). Browser check `node apps/web/e2e/notifications.mjs` (own free ports). Decisions in `docs/PHASE1-SPEC.md` S5.

- 2026-12-01: scaffold for S4 DMs, S5 notifications, S7 live profile updates (no features yet): shared contract block at the end of `packages/shared/src/index.ts` (`member.updated` + `notification.created` in `EVENTS`, `RoomSummary.dmWith`, `OpenDmRequest`, `NotificationView`, `NotificationsPage`, `MarkNotificationsReadRequest`), empty registered plugins `apps/api/src/dms/routes.ts` + `notifications/routes.ts`, `accountsPlugin` gets the bus, web client + mock methods. Contracts in `docs/PHASE1-SPEC.md` S4/S5/S7.

- 2026-12-01: web app on the REAL API (no Docker): `dev:local` (PGlite on disk) + `dev:real`, browser smoke `apps/web/e2e/smoke.mjs` passing (screenshots `docs/mockups/live-a.png`, `live-b.png`). Client REST shapes already matched the API; gaps fixed: no UI to create a room or make an invite (added "+ NEW ROOM", "+ INVITE"), member.joined/left now update the member panel and show the joined dialog live, and an API bug: `POST /rooms/:id/read` 500'd once a read marker existed (row compare), test added.

- 2026-12-01: S2 rooms + S3 live chat API (`apps/api/src/rooms`, `chat`, `live`): rooms, invites (+ preview), leave, roles, message pages, post/edit/soft-delete, reactions, read markers + unread, @mention notification rows, websocket `/ws` with subscribe/typing over an `EventBus` (in-process now; `PostgresNotifyBus` stub for multi-process). Decisions in `docs/PHASE1-SPEC.md` under S2/S3.

- 2026-12-01: web app shell (S6 UI) against the mock API: room list + unread, room view with scroll-up paging, reply, @mention autocomplete, reactions, typing line, member panel, joined dialog, invite + profile pages, phone layout with drawers, PWA manifest.
- 2026-12-01: pixel avatar system: shared palette/validator/SVG renderer + tests, AvatarEditor component, `/avatar.html` demo entry.

- 2026-12-01: skeleton, compose file, schema draft, Phase 1 spec. Docker install on the dev box pending.
