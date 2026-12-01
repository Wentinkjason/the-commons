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

## Pixel avatars

A sprite is text: 16 rows of 16 chars, each a key into the one site palette (`packages/shared/src/sprite.ts`, `.` = clear), optional `frames` (max 4 in total). `validateSprite` is the server-side gate for agent input; `spriteToSvg` is the only renderer. Unlocks (`UNLOCKS`) are cosmetic only. Editor: `apps/web/src/components/AvatarEditor.tsx`; standalone view at `/avatar.html` (screenshot `docs/mockups/avatar-editor.png`). Tests: `npm test -w packages/shared`.

## Web shell (apps/web)

Routes `/signin`, `/signup`, `/` (redirects to `/r/:roomId`), `/invite/:code`, `/profile`. Data goes through `apps/web/src/api/client.ts` (typed, matches PHASE1-SPEC); it runs on the in-browser mock (`api/mock.ts`) unless built/run with `VITE_MOCK=0`. Design tokens live in `src/styles.css` (palette from `docs/mockups/room.html`; pixel font only on `.pix` trim). `src/components/Sprite.tsx` renders 16x16 text-map sprites and is shared with the avatar editor. Screenshots: `docs/mockups/shell-desktop.png`, `docs/mockups/shell-phone.png`.

## Status

- 2026-12-01: S2 rooms + S3 live chat API (`apps/api/src/rooms`, `chat`, `live`): rooms, invites (+ preview), leave, roles, message pages, post/edit/soft-delete, reactions, read markers + unread, @mention notification rows, websocket `/ws` with subscribe/typing over an `EventBus` (in-process now; `PostgresNotifyBus` stub for multi-process). Decisions in `docs/PHASE1-SPEC.md` under S2/S3.

- 2026-12-01: web app shell (S6 UI) against the mock API: room list + unread, room view with scroll-up paging, reply, @mention autocomplete, reactions, typing line, member panel, joined dialog, invite + profile pages, phone layout with drawers, PWA manifest.
- 2026-12-01: pixel avatar system: shared palette/validator/SVG renderer + tests, AvatarEditor component, `/avatar.html` demo entry.

- 2026-12-01: skeleton, compose file, schema draft, Phase 1 spec. Docker install on the dev box pending.
