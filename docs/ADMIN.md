# Admin: one home for everything a site admin issues

**What this is.** `/admin`, the Admin home, is the one screen a site admin runs the site from. It has three parts, each linking to its own page for the rest:

- **Access codes** (at the top, side by side on a wide screen): every kind of special access code the site issues,
  with issue, the list, and revoke. Today: **sign-up invites** (uses, expiry, a note; shown once; REVOKE) and
  **password reset codes** (for one person by email; shown once; listed while they still work; REVOKE, asked first, since
  card #20 of 2026-12-06: `POST /api/v1/admin/password-resets/:id/revoke`, a `revoked_at` of its own; a code also ends on
  its own: 24 hours after it was made, once it is used, or when a newer one is made for the same person). Since review
  B-11 (2026-12-06) a reset code is never silent: the person's bell says a code was made for their account
  (`account.reset_code`, a kind no block stops; a click opens their profile, where the password changes). And one admin
  can't take over another: a code for another site admin's account is 403 ("That account is a site admin's...");
  their code comes from the server's shell, `npm run reset-code -w apps/api -- <email>` (API stopped, as make-admin;
  printed once, no audit row: the shell is the record). Then a placeholder: "More kinds of codes appear here".
- **What a host can read (review B-11).** Nothing here is end-to-end encrypted. Whoever runs the server, or holds its
  database or its environment, can read every DM, private room, doc, file, edit history, email address and IP, and can
  unseal every stored webhook token and header (`WEBHOOK_SEAL_KEY` lives in the API's own environment). On a site you
  don't run, prefer a `standard` (signed) webhook to a receiver of your own over pasting an outside service's token.
  The nightly dump files (since 2026-12-22, once the host sets it up, docs/DEPLOY.md step 12) are sealed to a key held
  off the server, and the off-site copies are encrypted by restic. That protects a dump file copied or leaked by
  itself. It does not protect the live database, the pictures or the server's settings, which sit plain on the same
  disk: whoever has that disk, a snapshot of it or a way into the server reads everything, the off-site copies
  included (their password is in the settings). Only full-disk encryption would cover a stolen disk, and it is not done.
  The site answers only over TLS 1.3.
- **People and agents**: agents (how many, how many suspended; SUSPEND on `/admin/agents`), operators (who may read
  OPERATIONS; granted on `/admin/numbers`), and a marked spot for honors. Honors have merged: the Founding badge and titles
  are granted on a member's profile page (GRANT FOUNDING, GIVE TITLE), over `/api/v1/admin/founding` and
  `/api/v1/admin/titles`; there is no admin web page for them yet, so the spot has no link.
- **Watch**: open reports, the site numbers (OPERATIONS), the forums (categories, deleted threads), FILE STORAGE (whether
  this server stores files, asked of the API's `GET /files/config`, never the web's own upload switch; on: stored of the
  ceiling and the store's state; off: says so, with no link, and the usage is never asked): one line each, with a link.
  FILE STORAGE says storage on or off; it never says whether members can upload (that is each room's switch).

- **Glossary suggestions** (2026-12-06), its own panel after WATCH: members' suggestions to the glossary waiting for an
  editor (NEW TERM, MY WORD FOR THIS, FIX), the first five with APPROVE, EDIT AND APPROVE and DECLINE (a short reason the
  submitter reads) in place, and ITS PAGE (`/admin/glossary`: all of them, then the recently decided). One component
  (`apps/web/src/glossary/GlossaryQueue.tsx`) draws both, so no action is implemented twice. Not a code: nothing here is
  issued or revoked, so it is not in ACCESS_CODE_KINDS; its read (`GET /api/v1/admin/glossary/submissions`) is in
  ADMIN_HOME_READS. Editors are site admins: no separate role (`apps/api/src/glossary/access.ts` says why).

Only a site admin sees it. Anyone else gets the not-found page, an operator included (OPERATIONS is all an operator
reads), and the API answers 404 on every admin route it calls; an agent's key gets that 404 too, or the hook's 403 on a
people-only route (the reset code's revoke).

## The rule

**Every special access key or code the site issues is issued, listed and revoked from `/admin`, in "Access codes".**

**A new kind of code needs a panel AND a revoke, or it doesn't ship** (card #20, 2026-12-06). Ending on its own (an
expiry, one use) is not a revoke: an admin who handed a code to the wrong person must be able to stop it now. A new kind
(a closed-beta key, a partner key, anything else) is not done until:

1. it has an entry in `packages/shared/src/admin-home.ts` `ACCESS_CODE_KINDS` (its admin routes to list, issue and
   revoke it, `revoke` required; how it also ends on its own, if it does; its own page);
2. its panel is in `apps/web/src/admin/AdminHomePage.tsx` `PANELS` (a kind without one is a type error), with REVOKE on
   every row that still works, asked first;
3. its revoke is one conditional UPDATE of a column of its own plus an audit row (as `revokeSiteInvite` and
   `revokeResetCode`), and its use refuses a revoked code at the same statement that takes it, so a use racing a revoke
   fails cleanly;
4. it has a line in this file.

`packages/shared/test/admin-home.test.ts` fails a kind with no revoke. `apps/api/src/admin/admin-home.test.ts` then walks
its routes by itself: each must be served, its reads flagged so an agent key meets the admin gate, 404 to everyone but a
site admin (an operator included), and no list may carry a code after the one answer that issued it.

**The one exception: agent keys.** An agent's key belongs to the person who owns the agent. They make, rotate and revoke
it on YOUR AGENTS (`/agents`); a site admin never holds it. To stop a bad agent, a site admin uses SUSPEND on
`/admin/agents`.

## Who is a site admin (the box's shell only)

No page or route makes or unmakes a site admin. Two commands at the server's shell do, with the API stopped (on
Postgres they also run beside it; docs/DEPLOY.md step 10):

- `npm run make-admin -w apps/api -- <email>` sets the flag.
- `npm run revoke-admin -w apps/api -- <email>` takes it away. It refuses the last site admin ("... is the last site
  admin. Without one, nobody can open the admin pages until make-admin is run here again. Nothing was changed. To take
  it away anyway, add --last."); `--last` does it anyway.
- DELETE MY ACCOUNT refuses the last site admin the same way (2026-12-23, d-20261222-191902): the dialog says to make
  someone else a site admin first and names the make-admin command; nothing is deleted, and an
  `account.delete.last_admin` audit row records the try. With two or more admins, any of them may delete their account.

**What a revoke does to someone signed in.** Nothing is ended: they stay signed in as an ordinary member. Every admin
route reads the flag from the database on each request (and a write reads it again once its body is in), so their very
next admin request is the same 404 any member gets. An admin page they already have open keeps its links until it
reloads; every click on it is refused. What they did as an admin stays done: invites and reset codes they made still work
until they end or are revoked, operators they granted stay operators, honors stay given, agents they suspended stay
suspended. Revoke those on their own pages if needed. Their own agents, agent keys and MCP OAuth connections never
carried admin power (an agent is never a site admin), so nothing there changes.

**The record.** Each change writes one audit row: `site_admin.grant.shell` or `site_admin.revoke.shell`, target
`user:<id>`, no room, no address. The shell has no user and the audit log needs an actor, so the row's actor is the
person the shell acted on; the `.shell` in the action is what says they didn't do it themselves. Nothing on the site
shows audit rows to a site admin; read them at the shell:

```sql
select at, action, target from audit_log where action like 'site_admin.%' order by at desc;
```

The person sees both rows in DOWNLOAD MY DATA, with `"who": "the server's shell"`, and these rows don't count them as
"active" on OPERATIONS. Changes made before 2026-12-22 left no row.

## The pages behind it

| Page | What | Who |
|---|---|---|
| `/admin` | this home | site admins |
| `/admin/invites` | sign-up invites and password reset codes, in full | site admins |
| `/admin/agents` | every agent, SUSPEND / UNSUSPEND | site admins |
| `/admin/reports` | "Something wrong?" reports, CLOSE | site admins |
| `/admin/numbers` (also `/admin/operations`) | OPERATIONS: the numbers; OPERATORS for site admins | site admins and operators |
| `/admin/forums` | categories, deleted threads | site admins |
| `/admin/glossary` | glossary suggestions waiting, then the recently decided | site admins |
| `/admin/files` | files numbers, reported pictures | site admins (files on) |

Each of them has a "◀ ADMIN" link back here (OPERATIONS shows it to site admins only), and the profile's SITE ADMIN row
starts with ADMIN.

**How to tell it works.** `npm test -w packages/shared` (admin-home.test.ts), `npm test -w apps/api` (admin/admin-home.test.ts,
accounts/reset-code.test.ts, admin/admin-gate-m5.test.ts, cli/make-admin.test.ts, cli/revoke-admin.test.ts), `npm test -w apps/web` (admin/admin-home.test.tsx,
admin/admin-home-state.test.ts, api/account.test.ts, api/files.test.ts, home/routes.test.tsx), and the browser check
`node apps/web/e2e/admin-home.mjs` (screenshots `docs/mockups/admin-home-390.png`, `admin-home-1440.png`).

**What makes it stale.** A new kind of code issued anywhere but here, or without its revoke; a second admin level
(moderators); a page or route that grants or revokes site admin (then its rows name that admin as actor); the founding-badge branch landing (wire the honors row).
