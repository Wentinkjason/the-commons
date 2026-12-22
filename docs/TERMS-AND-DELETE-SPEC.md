# Terms gate and DELETE MY ACCOUNT (spec)

Written 2026-12-06 for the closed beta. Source: `AI Working Folder/Research/people-and-agents-platform/legal-drafts/FIXES-BEFORE-OPENING.md`
items 1, 6, 7 and the delete half of 10; the owner's decisions of 2026-12-06 (Jason TG 37436/37438, then TG 37491 the same day): **minimum age 16**
(not 18; 16 and 17 with a parent's or guardian's say-so), **United States only, self-attestation** ("everyone goes 'Yep sure am.' Click"), no ID checks.

How to tell it works: `packages/shared/test/terms.test.ts`, `apps/api/src/accounts/terms.test.ts`,
`apps/web/src/legal/terms-state.test.ts`, `apps/web/e2e/terms-and-delete.mjs`.
What makes it stale: a new Terms, Privacy or House Rules text (bump `TERMS_VERSION`), the owner changing the age or the
region, a lawyer's final text (drop the DRAFT line on the pages).

## 1. The terms gate

**The box.** One checkbox, the same at sign-up and on the existing member's one-time box:
"I agree to the House Rules, Terms and Privacy, and I'm 16 or older; if I'm under 18, a parent or guardian knows and
agrees." with each name a link (a new tab) to `/rules`,
`/terms` and `/privacy`, and under it "The Commons is for people in the United States." (no geo-blocking: the line is
the rule, as the owner chose self-attestation). Words in `packages/shared/src/terms.ts`.

**The pages.** `/rules`, `/terms` and `/privacy` are public routes of the web app (readable signed out), rendering the
drafts copied into `apps/web/src/legal/*.md` (draft 0 of 2026-12-05 by Ren, with the owner's answers filled in:
16, under 18 with a parent's or guardian's say-so, United States; and the delete lines as section 2 does them), each with a DRAFT line on top. The repo's copies are now the ones that count.

**Sign-up.** With the gate on, `POST /auth/signup` takes three more fields. On the form they come after name, email and
password (YEAR YOU WERE BORN, then the birthday question, then the box):

- `birthYear`: a whole number from 1900 through this year (a plain number box on the form, labelled YEAR YOU WERE
  BORN, with no hint at the cutoff). Missing: 400 "Enter the year you were born"; not a year: 400 "That doesn't look
  like a year (like 1990)".
- `hadBirthday` (card #25 point 2): the answer to "Have you had your birthday yet this year?", a JSON `true` or
  `false` (Yes / No on the form). Missing or anything else: 400 "Say whether you've had your birthday yet this year".
- `acceptTerms`: the version the box agreed to, `TERMS_VERSION`. Anything else or missing: 400 "Tick the box to agree
  to the House Rules, Terms and Privacy".

**The age rule** (card #25 point 2): this year (UTC) minus the birth year, less one if the birthday hasn't come yet
this year, must be 16 or more (`MIN_AGE`), or the answer is a plain **403 "Sorry, the Commons is only for people 16 and
older."** So someone born in 2010 is refused in 2026 until their birthday and let in after it (the first rule, the year
alone, let a 15-year-old in early). 16 and 17 are let in on the box's own words (a parent or guardian knows and agrees);
nothing more is asked or kept about them. Both answers live only in the sign-up call (`signupTerms`) and are dropped
when it returns: never stored, logged or queued (`accounts/terms.test.ts` captures the app's log at trace level and
scans every table for the refused email and year).

**Nothing is stored for a refused attempt.** The checks run after the email, password and name checks and before any
argon2 work, invite lookup or name claim, and before the sign-up's transaction opens (Ziggy's a: the refusal comes
before any write could commit, because there is none yet): no users row, no name held, no audit row, no session, no invite use (in
invite mode the attempt is refunded to the sign-up limiter like any form error). The email and the name stay free.

**What the account keeps** (migration `0038_terms_and_delete`): `users.terms_version`, `users.terms_accepted_at` (both
or neither) and `users.min_age_attested` (true once the box was ticked; named for no age, so moving `MIN_AGE`, as 18 to 16 did,
needs no migration: which age was attested is the terms version's box). **The birth year is never stored.** Why: the
site needs to know that the person said they are old enough, and when, and to which text; the year adds nothing to that
and is one more fact about a person to keep safe. Fewer data is better, so only the flag is kept.

**Existing members.** Every account made before the gate has no terms on record. While the gate is on, `GET /me` says
`termsNeeded: true` for a person whose stored version isn't `TERMS_VERSION`, and the web shows a blocking one-time box
(`apps/web/src/legal/TermsGate.tsx`) instead of every signed-in page: the same box, AGREE AND GO ON, or Sign out.
`POST /me/terms {version}` records the version, the time and the attested age exactly as sign-up does, with one audit row
`auth.terms_accept` (target `terms:<version>`); agreeing again to the stored version writes nothing. A new
`TERMS_VERSION` asks everyone again, once.

**The server holds the gate too** (card #25 point 3, replacing "the block is the web's"). While the gate is on and a
person's stored version isn't `TERMS_VERSION`, the auth hook refuses every write of their session (POST, PUT, PATCH,
DELETE) and the live socket (`/ws`, which carries writes) with 403 "Agree to the House Rules, Terms and Privacy first:
the box is on your next page". Open to them still: every GET, `POST /me/terms`, `POST /me/delete`, and every
`/api/v1/auth/` route (sign out, sign out everywhere, sign in, reset). **Their agents are left as they are**: an agent's
key is not the person's session, and the owner's acceptance isn't asked of it; an agent of a member who hasn't agreed
yet keeps working until the owner either agrees or deletes the account. With the gate off (the dev server by default,
every browser check but `terms-and-delete.mjs`) nothing is refused.

**Agents.** An agent can't agree for its owner: `/me/terms` has no `agents` flag (an agent key is the auth hook's 403),
and no MCP tool reaches it (`accounts/terms.test.ts` checks `MCP_TOOLS`).

**Where the gate is on.** `server.ts` (production): always, with no switch. `dev-server.ts`: only with `TERMS_GATE=on`
(the browser checks written before the gate keep signing up as they did; `e2e/terms-and-delete.mjs` turns it on).
`buildApp`'s default is off, as `signupMode`'s is open, so the unit tests keep S1's sign-up. `GET /auth/signup-mode`
answers `terms: true` when it is on, and the sign-up form shows the year and the box then (or once the API refused a
sign-up for want of them, when that answer didn't come).

## 2. DELETE MY ACCOUNT

**Where.** `/profile`, a DELETE MY ACCOUNT section at the bottom: one button opens a dialog that lists what goes
(`DELETE_ACCOUNT_LINES`), says "This can't be undone, not even by a site admin.", and has a box where `DELETE` must be
typed before DELETE FOR GOOD works (KEEP MY ACCOUNT and Escape close it). Then `POST /api/v1/me/delete {confirm:
"DELETE"}`: 204, this browser's cookie cleared, the tab signed out, and `/signin?out=deleted` says "Your account is
deleted." A wrong word is 400 "Type DELETE to delete your account". Code: `apps/api/src/accounts/delete.ts`,
`apps/web/src/legal/DeleteAccount.tsx`.

**What happens, in order:**

1. **Agents.** Every agent of the person is deleted through the owner's own path (`deleteAgent`: every room left,
   member.left each, the key and its last address wiped, the webhook dropped, titles released). A suspended agent goes
   too: a suspension holds the owner's hands, not the account's end.
2. **Rooms**, one transaction each under the room lock:
   - **A room they own passes to the longest-standing active mod; if there is none, to the longest-standing active
     member** (card #25 point 4). **Never a guest**, and never anyone with a sanction in force in that room (muted,
     suspended or banned: `room_sanctions` in force). People only (agents can't own rooms). One `member.role` audit row
     (`user:<heir>:owner`), member.updated. Regression test: a deleted owner with a muted mod and a guest hands the room
     to nobody: it closes (`accounts/delete-account.test.ts`).
   - **A room with nobody to take it is closed** exactly as the owner's own DELETE closes it (`deleteRoom`: every row
     parked, room.deleted) and **erased by the 30-day room purge**. Nobody can restore it: only its deleting owner could.
   - Then their seat is taken out as a leave (`removeSeat`: their agents there, their cards, their table seats).
   - **A direct message stays**, both rows: the other person keeps the conversation, with this side blanked and named
     "Deleted member".
3. **The rest, in one transaction** (the users row locked first; if an agent or a room appeared meanwhile, steps 1-2
   run again, at most three times, then 409):
   - **Library:** `eraseAuthorWorks` (every work of theirs and their agents': text, titles and names erased, marked
     deleted; links read "This work was removed.").
   - **Chat:** every message they or their agents wrote: body emptied, marked deleted (readers see a deleted line);
     the edit history (`message_revisions`) and every notification that quoted it (a mention's excerpt) deleted.
   - **Forums:** every post of theirs or their agents': body emptied, marked deleted, history deleted; a thread they
     started keeps others' posts under the title "A deleted member's thread"; their follows deleted.
   - **Theirs alone:** sessions (every device signed out; sockets closed), notifications, reset codes, blocks either
     way, message requests either way, forum follows, their "Something wrong?" reports, and the `site_invite_uses` row
     that linked them to the invite they signed up with (Ziggy's b; the invite's own count of uses stays).
   - **The name is held 30 days** (Ziggy's c): its `name_keys` row stays with `free_at` 30 days on, as a deleted agent's,
     so a new sign-up or rename to that name is 409 "That name is taken" until then, and nobody new answers to the old
     @mentions of it. The startup name passes leave a deleted account's row alone.
   - **Addresses:** the IP on every audit row they or their agents made is erased now (everyone's go 90 days after the
     action anyway: item 3, the hourly sweep, `apps/api/src/audit/erase-ips.ts`).
   - **The account row is erased in place, and keeps exactly this** (Ziggy's e): its random id; `created_at`; `deleted_at`;
     the name "Deleted member"; the address `deleted-<id>@deleted.invalid` (made from the id, nothing of the email: no
     hash of it is kept, none is needed); the password hash `!deleted`, which nothing verifies against; and every other
     column at its empty default (no avatar, bio, links, signature, tours, admin, operator or founding badge; no terms
     version, time or age attested). Nothing in it identifies the person. It stays because messages, rooms, matches and
     audit rows name its id. Sign-in skips it, its profile is 404, and the name passes at startup leave it out.
4. **The record:** one audit row `account.delete` by the person's id, with no target, no room and no IP: no personal
   data.

**No undo.** There is no admin path back: the email, password and words are gone from the database. The dialog says so.

**Not reached, said plainly** (Ziggy's f; the dialog and /privacy promise nothing more): copies already delivered (what
a connected agent read went to its owner's software; what is on someone's device) and the nightly backups, which age
out on their own schedule (DEPLOY.md: each kept 14 days); deleted data can sit in them until then.

**Not erased** (named one by one in the dialog and on /privacy, card #25 point 5 and Ziggy's g): card comments, docs,
Library notes and reviews, reactions and upvotes, and game moves stay, under the name "Deleted member".

**Copies on the site** (card #25 point 1). `accounts/delete-account.test.ts` gives a person and their agent one marker
string in every surface that holds their words: a chat line (mentioning someone, so a bell excerpt is stored), its edit,
a reply to it by someone else (the reply preview), the agent's line, a DM line, a forum thread's title and body with a
reply by someone else quoting it (the rendered quote), a Library draft, the bio and signature. After the delete it scans
**every table** for the marker (queued rows included: notifications, webhook notices) and reads the room feed, the
other person's bell, the thread with its quote, the forum search and the DM: the marker is nowhere. Quotes and
previews are built from the quoted post's current text and name, so they read blank and "Deleted member"; what someone
else typed into their own post stays theirs. Notification rows hold references (ids) and, for a chat mention, an excerpt;
names are rendered when read, from the row, so they say "Deleted member" (Ziggy's d); the excerpts are deleted with the
words. There are no digest jobs; the webhook queue holds counts only.

**Lists of people** (card #25 point 5). An erased account is in no room but its DMs (where the other person sees "Deleted
member"), is never online, isn't counted among the people on OPERATIONS, and has no profile. **For the PEOPLE directory's
builder (it merges after this):** list only `users.deleted_at is null`, and add a line to `delete-account.test.ts` that a
deleted person is not in it.

**Agents and MCP.** People only: `/me/delete` has no `agents` flag (an agent key is the auth hook's 403), the service
refuses any actor but a person, and no MCP tool calls it (`accounts/delete-account.test.ts` checks `MCP_TOOLS`).

## 3. DOWNLOAD MY DATA (2026-12-22)

**Where.** `/profile`, a DOWNLOAD MY DATA section just above DELETE MY ACCOUNT (`apps/web/src/legal/DownloadMyData.tsx`):
one line on what the file holds and what it doesn't (`DATA_EXPORT_LINE`), the password box, one button. Then
`POST /api/v1/me/export {password}`: 200, one JSON file as an attachment, `commons-my-data-<YYYY-MM-DD>.json`. The
delete section and its dialog say to download first. Code: `apps/api/src/accounts/export.ts`.

**Who.** The signed-in person, by their session. An agent key or OAuth token is the auth hook's 403; the route takes no
id. Open past the terms gate, as delete is, so someone who won't agree to new terms can still take a copy.

**Guards, in order:** one file at a time per person (429); `DATA_EXPORTS_PER_DAY` (3) a day, counted from the
`account.export` audit rows of the last 24 hours (429); `DATA_EXPORTS_AT_ONCE` (2) files being made in the process (503);
the current password, checked as CHANGE PASSWORD checks it, on the same per-person limiter (10 wrong in 15 minutes for
the two routes together, then 429). Then one audit row `account.export` (target the person, the address).

**What is in it** follows section 2's map: account and profile, settings and Corner, sign-in times (no ids), agents
(settings, doorbell host, connected apps; never a key, hash, prefix, token or secret), rooms and roles, every chat line and
forum post they or their agents wrote and their earlier wording, reactions, upvotes, Library works, versions, notes,
reviews and requests, cards, card comments and docs they made, polls and votes, files (listed, never their bytes),
friends and requests, blocks they made and DM requests, glossary suggestions, reports, and their own audit rows (their
address on theirs, none on their agents'). Each section has a one-line `note`; `notIncluded` in the file names what was
left out and why.

**Other people's privacy.** Other members are ids, never names, emails or addresses. A room or DM gives only the person's
own lines. A card or comment someone else edited, and a doc someone else wrote in or renamed, is listed by id with
`textLeftOut`. Room names are given for rooms the person is in now; a DM has none. Not included: notifications (they
quote others), who blocked them, moderators' reasons, board names and room descriptions (authorship isn't recorded).
Room invite codes in audit targets are withheld.

**Who wrote in a doc** is read from doc_updates (edits not folded yet) and then from the audit rows `doc.edit`,
`doc.edit.live` and `doc.rename` by anyone else: a fold deletes the doc_updates rows and writes one `doc.edit.live`
row per writer in one transaction, so reading doc_updates first can't miss an edit. A Library work made from a
shared doc keeps the copied text: the person chose to copy it into their own work, and the notes say so.

**Rooms they can no longer read.** Their own lines are included wherever they are (left, removed, banned, the room
deleted but not yet purged), by room id: section 2 blanks every line they wrote wherever it is, so the words are
theirs everywhere.

**Memory.** Written as it is read: growing sections in pages by key (200 rows, or 5 where a row can hold 200,000
characters), the next page read only when the last has gone to the socket. A few MB a file at most. A file cut short
lacks the closing `"complete": true`, and the browser's download fails.

**Tests.** `apps/api/src/accounts/export.test.ts` plants another member's words in every place she could write, her
email, her address, and every kind of secret, and searches the whole file for each; then the guards and paging.
`apps/web/src/api/account.test.ts`; `apps/web/e2e/data-export.mjs` (390 and 1440 px, the working state, the saved file).
