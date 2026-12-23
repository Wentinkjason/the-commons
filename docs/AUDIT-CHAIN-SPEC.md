# Tamper-evident audit log (spec)

Written 2026-12-22. Source: the outside security review, approved 2026-12-07: "append-only hash-chained audit_log
(design with the IP erase)". Migration `0057_audit_chain`.

How to tell it works: `apps/api/src/audit/chain.test.ts` (the tampered cases and the legitimate changes),
`apps/api/src/cli/audit-verify.test.ts`, `bash infra/test/audit-seal.test.sh`.
What makes it stale: a new column on `audit_log` (add it to the row's digest, section 2, and the guard keeps it
unchangeable on its own), a new code path that changes or removes audit rows (section 3 lists every one today), a
second API process (the sealer's one-at-a-time rule is a primary key, which still holds), moving off Postgres.

## 1. What it promises, and what it doesn't

Someone who can write to the database but is not careful cannot quietly change, delete or insert an old audit row:
the change is refused when it is made, or `npm run audit:verify -w apps/api` names the first broken place and exits 1.

It does **not** stop a person with full database access who also knows this code: they can rewrite rows and then
re-seal the whole chain. Only a copy of the newest seal kept off the box catches that (section 6). Rows newer than the
newest seal (section 5) are not covered yet. Rows from before migration 0057 are sealed as they stood when the first
seal ran; nothing here says they were never changed before that.

## 2. How

- **Append-only guard.** Triggers on `audit_log`: no DELETE, no TRUNCATE, and an UPDATE may only set `ip` to NULL
  (its salt goes with it); any other change is refused with "audit_log is append-only". `audit_seals` takes no UPDATE,
  DELETE or TRUNCATE. The tables' owner (the app's own database user) can switch triggers off (`ALTER TABLE ... DISABLE
  TRIGGER`, or `session_replication_role` as a superuser): that takes a deliberate step, and the seals still catch it.
- **Seals.** A periodic job (every 10 minutes, `SEAL_EVERY_MS`) takes the unsealed rows in `(at, id)` order, up to
  1,000 per seal, and writes one `audit_seals` row: its number, the last row's `(at, id)`, how many rows, a 16-byte
  digest of each row in order, the previous seal's hash, and its own hash = SHA-256 over all of that. Seal 1 starts from
  nothing (64 zeros). A row's digest covers id, actor, action, room, target, `at` to the microsecond, count, status and
  the address's commitment, never the address itself.
- **Verify** recomputes every seal from the rows in its range, in order, and checks each link. Because a seal names a
  range of `(at, id)`, a row deleted from it, a row inserted into it (an "old" row), a changed action or time, and two
  rows swapped all show at a position: the report names the seal, the row id and what differs.

## 3. Every code path that changes or removes audit rows (searched 2026-12-22)

All writes to `audit_log` in `apps/api/src` outside tests are inserts, except two UPDATEs, both of `ip` to NULL:
`audit/erase-ips.ts` (90 days after `at`) and `accounts/delete.ts` (an account's rows at once). There is no DELETE of
audit rows anywhere, and no foreign key to or from `audit_log` (`rooms/delete.ts` says so; the purge writes a
`room.purge` row and deletes nothing). No migration before 0057 updates or deletes audit rows (0054 only reads them).
Tests that clear or age audit rows (`erase-ips.test.ts`, `summaries.test.ts`, `beta/numbers.test.ts`) now do it
through `testing/audit-guard.ts`, which switches the guard off for that one transaction.

## 4. The hard cases

- **The address erase.** The digest covers `ip_commit` = SHA-256(salt, address), where the salt is 16 bytes of
  `gen_random_uuid()` (122 random bits) made by an insert trigger and kept in `ip_salt`. Erasing sets `ip` and `ip_salt` to NULL and leaves the commitment,
  so the seal still matches and nothing kept leads back to the address (without the salt, the commitment of an IPv4
  address can't be found by trying all 2^32 of them). While the address is there, verify checks it against its
  commitment, so a changed address is caught too. An address back on an erased row is caught. Old copies of the salt
  live where old copies of the address live (dead row versions until vacuum, the write-ahead log, backups): no worse
  than the address itself.
- **Ten-minute summary rows** (`audit/summaries.ts`). Today they are never updated: each is inserted once, after its
  window ends, with `at` = the window's start (up to about 11 minutes before it is written, longer if a flush failed
  and was retried). The sealer never seals past the oldest window the summaries still hold in memory, nor past
  `SEAL_LAG_MS` (15 minutes) before now, so a summary row is sealed only after it is written and final. A window a
  flush has taken and is still writing counts as held until it commits or is put back (put back first, then
  unmarked), so a seal tick during a retried write after a database outage can't seal past it (review 2026-12-22;
  that would have been a permanent false BROKEN). The horizon is read once per run and holds for all its batches.
- **Concurrent writes and rollbacks.** Inserts take no new lock and never wait for the sealer; the sealer only reads
  `audit_log` and writes `audit_seals`. A rolled-back row was never visible, so it is never sealed. Two sealers at once
  both try seal number N + 1; the primary key lets one win and the other stops until the next run. A transaction open
  longer than the 15-minute lag whose row is dated before the seal would show as an inserted row (a false alarm, named
  by id, never silent).
- **Rows from before this change.** The first runs seal them as they stand, 200 seals (200,000 rows) per run.
- **Restores.** `infra/restore.sh` restores a whole dump (pg_restore into a new, empty database): pg_dump puts the
  triggers after the data, so salts and commitments come back as they were and the seals still match. A data-only
  restore into an existing schema would fire the insert trigger, make new salts and commitments, and every sealed row
  with an address would read as changed. Never restore audit_log that way. NOT PROVEN here (no real Postgres on the
  build machine): check `audit:verify` on the first restored copy.

## 5. The unsealed window

At most the newest 15 minutes plus the 10 between runs (about 25 minutes) when the API runs normally; longer while
it is down, or while summary windows are held. Verify prints how many rows are after the newest seal and since when.

## 6. Keeping the newest seal off the box (proposal; the cheap half built)

`infra/backup.sh` reads the newest seal's number and hash before restic runs, and puts it in the night's restic
snapshot as a tag (`audit-seal-<n>-<first 16 hex>`) and in the "backup ok" line. Restic's repository is off the box,
so anyone with its password can list the tags (`restic snapshots --tag nightly`) without a restore, and check today's
chain with `npm run audit:verify -w apps/api -- --expect <n>:<hex>`. Limit: the box holds the restic password and
could forget snapshots; a bucket with object lock, or a second reader that keeps the tags elsewhere, closes that and
is not built.

## 7. Cost (measured 2026-12-22, PGlite on the dev machine; real Postgres is faster)

On 200,000 rows (`AUDIT_CHAIN_COST=1 npm test -w apps/api -- audit/chain`): inserting them took 10.2 s with the
insert trigger and 5.4 s without (about 24 microseconds a row for the salt and commitment); sealing them 6.1 s (200
seals); verify 5.3 s. `audit_seals` takes 6.8 MB (32 hex a row), the new `(at, id)` index 8.1 MB. A normal ten-minute
run seals only the rows of those ten minutes.
