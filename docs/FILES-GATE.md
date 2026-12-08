# The files gate: before pictures are on for people

**What:** the checklist UPLOADS-SPEC F1h defines before `FILES_ENABLED=1` stays on and people see pictures, written to
walk on the box, step by step, with how to tell each step passed and a line to write the result. Eight steps: the
headers from outside (1), one filesystem (2), three restores (3, 4, 5), two phones (6), the races on real Postgres (7),
the off-box repository and its password (8).
**Why:** nothing in `infra/` had run before F1h, and a picture that can be fetched after it was removed, or a backup
that can't bring a picture back, is worse than no pictures. The spec says files stay off until this passes.
**How to tell it works:** every step below has its PASS line filled in, with the date and who ran it.
**What makes it stale:** a change to `infra/backup.sh`, `infra/restore-files.sh`, `infra/restore.sh`,
`infra/Caddyfile.prod`, the file header set (`apps/api/src/files/serve.ts`) or the Postgres version: walk steps 1 and
3 to 5 again.

Who: **Ren** runs every command on the box. **Owner's hands** marks what only Jason can do: his phones, his browser
session, his passwords and his DigitalOcean account. Nothing here needs money.

---

## Before the gate

1. `docs/DEPLOY.md` step 18, part A, is done: the box runs F1h's code with files **off**, `infra/files-setup.sh --check`
   says "files folder ok" and the nightly backup line has a `files:` part.
2. Files on for the gate's box steps (1 to 5, 7). (Historical, as walked on 2026-12-06: the web did not offer
   pictures then, `HTTP_FILES_READY` being false in `apps/web/src/api/client.ts`, so nobody saw a + button and only
   these commands added pictures. Since 2026-12-07, 346aac27, it is true and the + button shows for everyone.)

   ```sh
   cd ~/commons/infra && alias dc='docker compose -f docker-compose.prod.yml'
   sed -i 's/^FILES_ENABLED=.*/FILES_ENABLED=1/' .env && dc up -d api
   dc exec api printenv FILES_ENABLED                 # 1
   sudo test -f /srv/commons/files/.commons-files && echo "sentinel made"
   dc logs --tail 50 api | grep -i files || true      # no "files folder belongs to another database"
   ```

3. **Steps 4 and 5 put the live database back by a few minutes** (what anyone wrote between that step's backup and its
   restore is lost; the database as it was is kept by `restore.sh` as `commons_before_restore_<time>`). Do them when
   nobody is on, or tell the friends first.
4. A session to act with (**owner's hands** if it is Jason's account): in a desktop browser signed in to the site,
   DevTools, Application, Cookies, the site, `commons_session`: copy the value. On the box, type it hidden (it never
   goes in a command line, a file or a chat):

   ```sh
   read -r -s COMMONS_SESSION && export COMMONS_SESSION
   ```

   Make a private room called `files gate` with that account in the browser; its id is in the address (`/r/<id>`).

   ```sh
   ROOM=<the id>
   SITE=https://koinon.place
   up() { dc run --rm -e COMMONS_SESSION api node tools/files-upload.mjs --base "$SITE" --room "$ROOM" \
     --file apps/api/src/files/fixtures/chrome-canvas.png --thumb apps/api/src/files/fixtures/chrome-canvas.jpg --message "$1"; }
   getf() { printf 'header = "Cookie: commons_session=%s"\n' "$COMMONS_SESSION" | curl -sS -K - -o "$2" -w '%{http_code}\n' "$SITE/api/v1/files/$1/content"; }
   rmf() { printf 'header = "Cookie: commons_session=%s"\nheader = "X-Commons: 1"\n' "$COMMONS_SESSION" | curl -sS -K - -X DELETE -H 'content-type: application/json' -d '{"now": true}' -w '%{http_code}\n' "$SITE/api/v1/files/$1"; }
   ```

   `up` prints `{"fileId": ..., "messageId": ..., "content": ..., "thumb": ...}`; `getf <id> <out file>` prints the
   status; `rmf <id>` removes it with no undo (`now`: the bytes go at the next sweep, within 5 minutes) and prints 204.

---

## 1. The headers from outside

```sh
up "gate 1"                                           # note fileId as F1
~/commons/infra/files-headers-check.sh "$SITE/api/v1/files/$F1/thumb" "$SITE/api/v1/files/$F1/content"
```

PASS when: every line says `ok` and the last line is `headers ok` (exactly one `Content-Security-Policy`, containing
`sandbox`; `nosniff`; `image/png` or `image/jpeg`; `Cross-Origin-Resource-Policy: same-origin`; exactly one
`Referrer-Policy: no-referrer`; for HEAD and GET). Also: `curl -sI "$SITE/" | grep -iE 'content-security|referrer'`
still shows the site's own policy (`default-src 'self'; ...`) and `strict-origin-when-cross-origin` on the web app.

Result: PASS 2026-12-06 20:11 ET (Ren; Jason's session). files-headers-check.sh on gate 1's thumb and content: 32 ok, `headers ok`; the site's own pages keep `default-src 'self'` and `strict-origin-when-cross-origin`. Note: the upload ran as `docker run --rm --network host -e COMMONS_SESSION commons-prod-api node tools/files-upload.mjs ...`, because from a compose container `https://koinon.place` (the box's own public IP) is refused (ECONNREFUSED :443). A pasted session can carry a trailing CR: strip it (`tr -d '\r\n '`) or curl sends a bad cookie (401).

## 2. One filesystem

```sh
~/commons/infra/files-setup.sh --check
```

PASS when: it prints `same filesystem (gate step 2): yes`, and the `df` lines above it show Docker's data root and
`/srv/commons/files` on the same device. (The API's disk levels read the files folder's filesystem; only on the same
one do they also protect Postgres.)

Result: PASS 2026-12-06 20:08 ET (Ren): `same filesystem (gate step 2): yes` (/dev/vda1 for both).

## 3. Back up, delete `f/`, restore, see the picture

Only while the gate's pictures are the only ones in the folder (files were never on for people before).

```sh
up "gate 3"                                           # fileId as F3
getf "$F3" /tmp/gate3.before                          # 200
~/commons/infra/backup.sh                             # "backup ok: ... files: snapshot <stamp> (N objects ...; off-box: snapshot <id> (dump and files))"
~/commons/infra/files-restore-check.sh --from-restic <id>       # "restore check ok: off-box snapshot <id>: N objects byte-for-byte equal, 0 different ..."
sed -i 's/^FILES_ENABLED=.*/FILES_ENABLED=0/' .env && dc up -d api
sudo rm -rf /srv/commons/files/f                      # f/ only. NEVER g/.
~/commons/infra/restore-files.sh --from-restic <id> --dry-run   # "would put back N objects (0 already there)"
~/commons/infra/restore-files.sh --from-restic <id> --yes       # "files restore ok: N objects put back ..."
dc run --rm api npm run files:check -w apps/api       # no missing bytes, no marked ready files
sed -i 's/^FILES_ENABLED=.*/FILES_ENABLED=1/' .env && dc up -d api
getf "$F3" /tmp/gate3.after && cmp /tmp/gate3.before /tmp/gate3.after && echo "same bytes"
```

PASS when: the restore check says `0 different`, the restore puts back as many objects as the check counted, the last
line prints `200` then `same bytes`. Do it once more with `--from-local latest` in place of `--from-restic <id>`
(the snapshot on the box).

Result: PASS 2026-12-06 20:12-20:13 ET (Ren): off-box snapshot 8f906622, `restore check ok: 4 objects byte-for-byte equal, 0 different`, `files restore ok: 4 objects put back`, files:check 0 missing / 0 marked, `200` then `same bytes`. Again with `--from-local latest` (20261207-011203): the same, `same bytes`.

## 4. Back up, remove, restore only the database: it stays removed

```sh
up "gate 4"                                           # F4
getf "$F4" /tmp/gate4.before                          # 200
~/commons/infra/backup.sh                             # note the dump: /var/backups/commons/commons-<stamp>.dump
rmf "$F4"                                             # 204
getf "$F4" /tmp/x                                     # 404
sed -i 's/^FILES_ENABLED=.*/FILES_ENABLED=0/' .env && dc up -d api
~/commons/infra/restore.sh /var/backups/commons/commons-<stamp>.dump --yes     # "restore ok: ..."
sed -i 's/^FILES_ENABLED=.*/FILES_ENABLED=1/' .env && dc up -d api
getf "$F4" /tmp/x                                     # still 404: the g/ marker outlived the database
dc run --rm api npm run files:check -w apps/api       # lists F4 as a ready file that carries a marker
```

PASS when: the last `getf` is `404` although the restored database says the picture is ready, and `files:check` names
F4's id among the marked ready files. (Leave it for step 5's `--fix`.)

Result: PASS 2026-12-06 20:14-20:15 ET (Ren): gate 4 = a5e08c30; after `restore.sh commons-20261207-011418.dump` the getf is `404` and files:check lists `marked a5e08c30-...`.

## 5. Back up, remove, restore both halves the same-box way: it stays removed

```sh
up "gate 5"                                           # F5
~/commons/infra/backup.sh                             # note the dump <stamp> AND the off-box snapshot <id>: the same night
rmf "$F5"                                             # 204
sleep 360                                             # the sweeper purges its bytes (removed with now: within 5 minutes)
sed -i 's/^FILES_ENABLED=.*/FILES_ENABLED=0/' .env && dc up -d api
~/commons/infra/restore.sh /var/backups/commons/commons-<stamp>.dump --yes
~/commons/infra/restore-files.sh --from-restic <id> --yes       # F5's bytes come back from the snapshot; its marker stays
dc run --rm api npm run files:check -w apps/api       # names F5 (and F4) as ready files that carry a marker
dc run --rm api npm run files:check -w apps/api -- --fix   # prints what it will do, then makes them removed
sed -i 's/^FILES_ENABLED=.*/FILES_ENABLED=1/' .env && dc up -d api
getf "$F5" /tmp/x                                     # 404
```

PASS when: `files:check` names F5 as a marked ready file before `--fix`, `--fix` reports it, and the last `getf` is
`404`. Within the next sweep (5 minutes) its bytes are deleted again.

Result: PASS 2026-12-06 20:15-20:22 ET (Ren): gate 5 = e88003f1; dump commons-20261207-011507 + off-box f45ffadb; restore-files put back 2; files:check named both a5e08c30 and e88003f1 as marked; `--fix`: `2 marked files removed`; last getf `404`; health ok.

## 6. Two phones (owner's hands)

Needs the web switch first: `HTTP_FILES_READY = true` in `apps/web/src/api/client.ts`, built and deployed (a code
change Ren makes and reviews; see docs/DEPLOY.md step 18, part C). From then on the + button shows for everyone, so
this step is where pictures go live: do it when ready to keep them on. Jason, one real iPhone and one real Android
phone, each signed in to the site, in the `files gate` room:

| Check | iPhone | Android |
|---|---|---|
| + opens a sheet with two rows, PHOTO LIBRARY and TAKE A PHOTO | | |
| PHOTO LIBRARY opens the library; a picture becomes a READY tile | | |
| TAKE A PHOTO opens the camera; the photo becomes a READY tile | | |
| A HEIC photo (the iPhone's default) arrives and shows in the room | | |
| A 48-megapixel photo arrives and the tab doesn't reload or die | | |
| Switching to another room mid-upload: it carries on (the room list says `1 picture uploading`), the picture arrives | | |
| Switching to another app mid-upload and back: it carries on, or says `Waiting for connection. Will carry on by itself.` and then finishes | | |
| Opening a picture, DOWNLOAD saves a file the phone can open | | |

PASS when: every box says yes. **If DOWNLOAD fails on a real phone** (the written fallback in the spec): answers to
`?download=1` drop `sandbox` from their policy (keeping `default-src 'none'`, `attachment`, `nosniff` and the image
type) and `files/headers.test.ts` holds that exact set. That is a code change; after it, step 1 and this row again.

Result: still owed. The web switch went on 2026-12-07 (346aac27) before this step was walked; no phone result is
recorded yet.

## 7. The races on real Postgres

The first time two real connections meet; not with friends watching. The tests make their own throwaway database
(`commons_t_<random>`) on the compose Postgres and drop it; the URL names the maintenance database, never `commons`.

```sh
PG_TEST_URL="postgres://commons:$(grep -E '^POSTGRES_PASSWORD=' .env | cut -d= -f2-)@postgres:5432/postgres"
export PG_TEST_URL
dc run --rm --user root -e PG_TEST_URL -e NODE_ENV=test api npm test -w apps/api -- files/pg-races 2>&1 | tee ~/pg-races-gate.txt
unset PG_TEST_URL
dc exec postgres psql -U commons -d postgres -Atc "select datname from pg_database where datname like 'commons_t_%'"   # nothing left
```

(`--user root`: the test runner writes its cache under `/app`, which the API's own user can't. `NODE_ENV=test`: the
image says production.)

PASS when: the output shows `src/files/pg-races.test.ts` with every test passed and **none skipped** (skipped means the
URL didn't reach the tests). Paste `~/pg-races-gate.txt` into `docs/DEPLOY.md` step 18 under "pg-races on the box".

Result: PASS 2026-12-06 20:00 ET (Ren): 6/6, none skipped, no `commons_t_` databases left. First run failed one assertion: `attachAgainst` expected `removed` where the sweeper's expiry leaves `purged` (removed and purged in one run); the race itself held. Test fixed in a0f31f58 and run on the box with the fixed file mounted.

## 8. The off-box repository, and its password somewhere that is not the box

```sh
~/commons/infra/backup.sh --offbox-check              # the snapshots, newest from today
~/commons/infra/files-restore-check.sh                          # the newest off-box snapshot, byte for byte against the live folder
```

Then, **owner's hands**: Jason takes the restic password from where he keeps it (a password manager or paper, not the
box), and types it, hidden, on the box:

```sh
read -r -s P; [ "$P" = "$(grep -E '^RESTIC_PASSWORD=' ~/commons/infra/.env | cut -d= -f2-)" ] && echo match || echo DIFFERENT; unset P
```

PASS when: the snapshots are listed, the restore check says `restore check ok`, and Jason's typed copy says `match`. He
can also see the bucket (`koinon-backup`, SFO3) in his DigitalOcean account (owner's hands).

Result: PASS 2026-12-06 (Ren + Jason): `--offbox-check` lists 32+ snapshots, newest today; the off-box restore check in step 3 says `restore check ok`; Jason's typed copy of the restic password: `match` (20:07 ET); Jason's DigitalOcean shows `koinon-backup` (SFO3, 130 items).

---

## Also, before people see pictures

- The mods' instruction is in `docs/DEPLOY.md` step 17 and on `/admin/files`. Tell the mods.
- One line for the invite note: `Pictures are checked for type and size and their hidden location data is removed.
  Nothing is scanned for viruses or for what a picture shows.`
- The gate's pictures: delete the `gate` messages in the `files gate` room (their pictures go with them), or the room.
- From here `FILES_ENABLED=1` stays in `infra/.env`. Turning pictures off again at any time: the same line set to `0`
  and `dc up -d api`; nothing is deleted, the web stops offering and showing pictures, and turning on brings them back.
