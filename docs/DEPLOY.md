# Deploying The Commons on one rented Linux box

**What:** a runbook for putting The Commons on the internet for the closed beta: one Linux server, Docker Compose,
Postgres 16, the API, and Caddy with automatic HTTPS. Files: `infra/docker-compose.prod.yml`, `infra/Caddyfile.prod`,
`infra/.env.example`, `infra/backup.sh`, `infra/restore.sh`, `infra/dump-crypt.sh` (the dumps' encryption, step 12); for pictures (step 18, UPLOADS-SPEC F1h)
`infra/files-setup.sh`, `infra/restore-files.sh`, `infra/files-restore-check.sh`, `infra/files-headers-check.sh`
(all sharing `infra/files-lib.sh`) and the gate, `docs/FILES-GATE.md`; for agent webhooks (step 19, WEBHOOK-SPEC W1)
`infra/egress-guard.sh` (the firewall rule that keeps containers off the metadata address and the host).
**Why:** Jason wants a closed beta with five to ten invited friends (2026-12-02); sign-up is invite-only
(`docs/PHASE1-SPEC.md` "Closed beta gate").
**How to tell it works:** step 9 below: `https://<your domain>/api/v1/health` answers `{"ok":true,...}`, plain http
redirects to https, and `/api/v1/auth/signup-mode` says `{"mode":"invite"}`.
**What makes it stale:** a second API process, files moving off the box's disk (UPLOADS-SPEC F5's S3 store), voice
(LiveKit), or the API reading a new environment variable (`infra/.env.example` lists them all).

> **UNVERIFIED.** These files were written on a Windows machine with no Docker and no Postgres. Nothing in `infra/` has
> been run. Read "Before real people use it" at the end and do it on the box before sending the first invite.
>
> **2026-12-05 (closed-beta checklist item 4): partly proven since.** The site runs on a DigitalOcean
> droplet as koinon.place. What this repository itself records as having run there: the production compose stack's
> Postgres and `infra/backup.sh`'s dump and its encrypted restic copy off the box (commit `ebf1465`, 2026-12-03: "Tested
> on the box: snapshot in 14 s, a practice restore byte-identical with 37 tables"), and the API on postgres-js answering
> real requests (`apps/api/src/testing/driver-guard.ts`: GET /matches and the MCP `list_matches` answered 500 on the
> box on 2026-12-04, fixed the same day). Everything else the notes in this file and in `infra/` call unverified stays
> so until a dated line says otherwise: `restore.sh`'s database swap and the rollback across a migration (steps 14,
> 15), the files steps (18), the egress rule (19), the PostgreSQL test run ("Before real people use it" item 2).

Every command below runs on the box, in a terminal over SSH, unless it says "on your own computer". Lines starting with
`#` are notes, not commands.

---

## 1. Rent the box

- **Size:** 2 vCPUs, 4 GB RAM, 40 GB disk is plenty for a beta (Postgres, the API and Caddy together use well under
  1 GB; password hashing is the only CPU spike).
- **System:** Ubuntu Server 24.04 LTS (the commands below assume it).
- **Access:** add your SSH public key when you create it (no root password).
- **On AWS (EC2):** a default VPC is `172.31.0.0/16`, and the compose file's own network is `172.31.89.0/24`, inside
  the default subnet `172.31.80.0/20`. Before step 7, run `ip -4 route` on the box: if any line shows `172.31.`, change
  the network in `infra/docker-compose.prod.yml` to a free range (its comment says how: the subnet, Caddy's
  `ipv4_address` and the api's `TRUST_PROXY` together) before the first start. Other providers rarely use `172.31.`, but
  the same check costs nothing.
- **Name:** in your domain's DNS, add an `A` record (and `AAAA` if the box has an IPv6 address) pointing the name
  people will type (for example `commons.example.org`) at the box's address. Do this first: the certificate in step 8
  can't be issued until the name points at the box, and DNS can take a while.
- **Memory and timeouts (2026-12-23, beta checklist item 9):** `infra/docker-compose.prod.yml` gives each container a
  ceiling for this size of box: postgres 1.5 GB (shared_buffers 512 MB, max_connections 50, /dev/shm 256 MB), api
  1.5 GB (Node's heap 1 GB), caddy 256 MB; about 750 MB is left for the system. Building the images on the box (step 8,
  step 13) runs outside those ceilings and can want 1-2 GB more, so add a 2 GB swap file once:
  `sudo fallocate -l 2G /swapfile && sudo chmod 600 /swapfile && sudo mkswap /swapfile && sudo swapon /swapfile && echo
  '/swapfile none swap sw 0 0' | sudo tee -a /etc/fstab`. The API sets a 30 s statement timeout and a 60 s
  idle-in-transaction timeout on its own connections (`DB_STATEMENT_TIMEOUT_MS`, `DB_IDLE_TX_TIMEOUT_MS` in
  `infra/.env`); Postgres itself has none, so `db:migrate`, the nightly `pg_dump` and a restore are never cut off.
  `docker stats --no-stream` shows the ceilings; `docker inspect -f '{{.State.OOMKilled}}' commons-prod-api-1` says
  whether the api ever hit its own. A bigger box: raise the three ceilings and shared_buffers in proportion.

## 2. First login: a user for the app, updates, SSH keys only

```sh
# from your own computer
ssh root@<box address>

# on the box, as root
adduser commons                     # pick a password; it is only for sudo
usermod -aG sudo commons
rsync --archive --chown=commons:commons ~/.ssh /home/commons
apt-get update && apt-get -y upgrade
apt-get install -y unattended-upgrades git
```

**Keep this root session open** until the end of this step. Now, in a **second terminal** on your own computer, check
that your key works for the new user: `ssh commons@<box address>`, then `sudo -v` (asks the password you just picked).
If that fails, fix it from the root session (usually the `rsync` line) before going on.

Then, back in the root session, SSH keys only and no root login. The settings go in their own file under
`/etc/ssh/sshd_config.d/`, not in `sshd_config`: Ubuntu 24.04's `sshd_config` starts by including that folder, sshd
keeps the **first** value it reads, and some providers' images put a file there that says `PasswordAuthentication yes`
(an edit further down `sshd_config` would then change nothing). `00-` sorts first, so this file wins.

```sh
# on the box, as root, in the first terminal
ls /etc/ssh/sshd_config.d/                        # read what is there (often 50-cloud-init.conf)
grep -riE 'passwordauthentication|permitrootlogin' /etc/ssh/sshd_config.d/ || true
printf 'PasswordAuthentication no\nKbdInteractiveAuthentication no\nPermitRootLogin no\n' > /etc/ssh/sshd_config.d/00-commons.conf
sshd -t && systemctl restart ssh
sshd -T | grep -Ei '^(passwordauthentication|kbdinteractiveauthentication|permitrootlogin) '
```

Check: the last command prints exactly `passwordauthentication no`, `kbdinteractiveauthentication no` and
`permitrootlogin no`. If any says `yes`, a file in `sshd_config.d` sorting before `00-commons.conf` sets it: read it
and fix it there. Then, from the second terminal on your own computer:

- `ssh commons@<box address>` still logs in (with the key);
- `ssh -o PubkeyAuthentication=no commons@<box address>` is refused with `Permission denied (publickey)`;
- `ssh root@<box address>` is refused.

Only when all three hold, close the root session (`exit`). From now on log in as `commons`: `ssh commons@<box address>`.

## 3. Firewall

```sh
sudo ufw allow OpenSSH
sudo ufw allow 80/tcp
sudo ufw allow 443/tcp
sudo ufw allow 443/udp     # HTTP/3
sudo ufw enable
sudo ufw status
```

Note: Docker writes its own firewall rules for ports it publishes, past ufw. The compose file publishes only 80 and 443
(Postgres and the API have no published ports), so nothing else is reachable either way. Never add `ports:` to the
`postgres` or `api` services.

## 4. Install Docker (Docker's own apt repository)

```sh
sudo apt-get install -y ca-certificates curl
sudo install -m 0755 -d /etc/apt/keyrings
sudo curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc
sudo chmod a+r /etc/apt/keyrings/docker.asc
echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/ubuntu $(. /etc/os-release && echo "$VERSION_CODENAME") stable" \
  | sudo tee /etc/apt/sources.list.d/docker.list > /dev/null
sudo apt-get update
sudo apt-get install -y docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
sudo usermod -aG docker commons
exit    # log out and back in so the docker group applies
```

Check: `docker run --rm hello-world` prints "Hello from Docker!", and `docker compose version` prints a version.

## 5. Get the code

The repository is private: give the box a **read-only deploy key** on the Git host (generate one with
`ssh-keygen -t ed25519 -f ~/.ssh/commons_deploy -N ""`, add `~/.ssh/commons_deploy.pub` to the repository as a
read-only deploy key, and point SSH at it for that host in `~/.ssh/config`). Then:

```sh
cd ~
git clone <the repository's SSH URL> commons
cd commons
git log -1 --oneline        # the version you are about to run
```

**On the box, never run the `docker-compose.yml` at the repository root** (`docker compose up` or `down` in
`~/commons`): that is the development stack (a known database password, no HTTPS). Every command here uses
`infra/docker-compose.prod.yml`, whose project is named `commons-prod` so the two can't share containers or the
database volume (`commons-prod_pgdata`); still, the dev stack has no business on the box.

## 6. Settings: `infra/.env`

```sh
cd ~/commons/infra
cp .env.example .env
chmod 600 .env
openssl rand -hex 32        # copy this: it is the database password
nano .env
```

Fill in:

| Variable | What to put |
|---|---|
| `COMMONS_DOMAIN` | the name from step 1, e.g. `commons.example.org` (no `https://`, no slash) |
| `ACME_EMAIL` | an address that reads mail: certificate warnings go there |
| `POSTGRES_PASSWORD` | the `openssl rand -hex 32` output. **Generated, never typed by hand.** Changing it later means changing it inside Postgres too, so set it once. |
| `SIGNUP_MODE` | leave `invite` |
| `COMMONS_VERSION` | leave empty; step 7 sets it on the command line |
| `WEBHOOK_SEAL_KEY` | leave **empty**: webhooks stay off until step 19 puts the egress rule in place and then sets it (`openssl rand -hex 32`) |

(Since W1, 2026-12-04, one setting is generated later: `WEBHOOK_SEAL_KEY`, at step 19, after its firewall rule.)
There are no session secrets to generate: the session cookie is a random id looked up in the database, and the one
server secret (the agents' wait cursor key) is made by the API itself and kept in the database (`.env.example` says
more).

Check: `docker compose -f docker-compose.prod.yml config > /dev/null && echo ok` prints `ok` (it names any variable
still missing).

## 7. Build and start the database

All commands from here run in `~/commons/infra`. To save typing, make a shortcut for this shell session (put the
`alias` line in `~/.bashrc` to keep it):

```sh
cd ~/commons/infra
alias dc='docker compose -f docker-compose.prod.yml'
export COMMONS_VERSION=$(git rev-parse --short HEAD)
dc build                     # a few minutes the first time
dc up -d postgres
dc ps                        # postgres: "healthy" after a few seconds
```

> **Never run `dc down -v`** (or `docker compose down -v`, or `docker volume rm`/`prune` on this box). `-v` deletes the
> volumes: `commons-prod_pgdata` is the whole database and `caddy_data` the certificates. There is no undo; only last
> night's backup is left. To stop everything, `dc down` (no `-v`) keeps both.

## 8. Run the migrations, then start everything

The API does not change the database schema by itself; this step does, and every update repeats it.

```sh
dc run --rm api npm run db:migrate -w apps/api
dc run --rm api npm run db:migrate -w apps/api     # a second run must change nothing
dc up -d
dc ps                        # postgres and api "healthy", caddy "running"
dc logs -f caddy             # watch for "certificate obtained successfully", then Ctrl+C
```

If Caddy says it can't get a certificate: the DNS record from step 1 doesn't point at this box yet, or ports 80/443
are blocked (step 3, or the provider's own firewall panel). It keeps retrying; fix the cause and wait.

## 9. Check it from the outside

On your own computer (replace the name):

```sh
curl -fsS https://commons.example.org/api/v1/health          # {"ok":true,"version":"v1"}
curl -fsS https://commons.example.org/api/v1/ready           # {"ok":true,...}: database, migrations, name gate (M18)
curl -fsS https://commons.example.org/api/v1/auth/signup-mode # {"mode":"invite"}
curl -sI  http://commons.example.org/ | head -3               # 308 Permanent Redirect to https
curl -sI  https://commons.example.org/ | grep -iE 'strict-transport|content-security|x-frame'
# The documents for crawlers and agents (2026-12-05): the API's, never the web app's page
curl -sI  https://commons.example.org/robots.txt | grep -i '^content-type'   # text/plain; charset=utf-8 (not text/html)
curl -fsS https://commons.example.org/llms.txt | head -1                     # # The Commons
curl -sI  https://commons.example.org/.well-known/api-catalog | grep -iE '^(content-type|link)'  # application/linkset+json; ... and rel="api-catalog"
curl -s -o /dev/null -w '%{http_code}\n' https://commons.example.org/.well-known/x   # 404
curl -sI  https://commons.example.org/ | grep -i '^link'                     # the catalogs and llms.txt
# TLS 1.3 only (2026-12-22): 1.2 refused, 1.3 answered
openssl s_client -connect commons.example.org:443 -servername commons.example.org -tls1_2 < /dev/null 2>&1 | grep -E 'alert protocol version|^New,'   # "alert protocol version" (and "New, (NONE), Cipher is (NONE)")
openssl s_client -connect commons.example.org:443 -servername commons.example.org -tls1_3 < /dev/null 2>&1 | grep '^New,'                            # New, TLSv1.3, Cipher is TLS_...
```

**TLS 1.3 only (2026-12-22, the owner's call of 2026-12-07).** `infra/Caddyfile.prod` sets `tls { protocols tls1.3 }`
on the site and nothing else in that block, so the certificate is still Caddy's automatic one and renews as before;
port 80 still answers Let's Encrypt's HTTP challenge and redirects to https (`infra/test/caddy-tls.test.sh` runs the
file in a real Caddy: 1.2 refused, 1.3 answered, the 308 still there). What it costs: **any client without TLS 1.3 can't
connect at all**. Every current browser has it. Those left out, as commonly documented (not tested here): Windows 10's
built-in `curl.exe` and Windows PowerShell 5.1's `Invoke-WebRequest`, and other programs on Windows 10's own TLS stack
(Windows 11 and Server 2022 have 1.3); apps on Android 9 and older that use the system's TLS (Chrome there brings its
own); Safari and system apps on iOS/macOS from before 2019-2020; Java 8 before 8u261; anything built on OpenSSL older
than 1.1.1 (Ubuntu 16.04, CentOS 7). An agent or script that suddenly can't reach the site from an old machine is the
first place to look. To undo it: delete the `tls { ... }` block (or say `protocols tls1.2`), then
`docker compose -f docker-compose.prod.yml restart caddy`.

Open `https://commons.example.org/signup` in a browser: it says "The Commons is invite-only right now." and has an
INVITE CODE field.

## 10. The first account, made a site admin

Nobody can sign up without a code yet, and nobody is an admin to make one, so the first code comes from the box's
shell:

```sh
dc run --rm api npm run invite -w apps/api -- --uses 1 --note "first admin"
```

It prints the store it opened, then the code, then a ready link (`https://<domain>/signup?code=...`). The code is shown
this once; only its hash is stored. Open the link, sign up. Then make that account a site admin:

```sh
dc run --rm api npm run make-admin -w apps/api -- you@example.org
```

It prints the store, then `<name> (<id>) is now a site admin.`, and writes one audit row (`site_admin.grant.shell`,
target `user:<id>`; docs/ADMIN.md "Who is a site admin").

(On Postgres both CLIs work while the API runs: Postgres takes writers side by side, and the API reads invites and
the admin flag from the database on every request. `make-admin`'s "an API is answering" check looks at port 3000
inside its own one-off container, where nothing listens.)

Sign out and in again (or reload): PROFILE now has **SITE ADMIN: INVITES / REPORTS**.

To take the flag away later, the same way:

```sh
dc run --rm api npm run revoke-admin -w apps/api -- them@example.org
```

Their next admin request is refused; they stay signed in as a member. It refuses the last site admin unless you add
`--last` (then nobody can open the admin pages until make-admin runs again).

## 11. Invite the friends

On `/admin/invites`: USES 1, EXPIRES 7 days, NOTE who it is for, **MAKE INVITE**. The code shows once with COPY CODE
and COPY LINK; send the link. The list shows each invite's state, uses left, expiry and who used it, never the code.
REVOKE stops a code (accounts already made stay). A friend who already got a room invite link still needs a site code
to make an account (paste it into the INVITE CODE field); the sign-up page keeps the room link and returns them to it
after, where JOIN ROOM lets them in.

"Something wrong?" at the foot of the room list sends a report (what happened, the page's path and the app version,
nothing else); read and close them on `/admin/reports`.

## 12. Nightly backup

```sh
sudo mkdir -p /var/backups/commons && sudo chown commons /var/backups/commons
chmod +x ~/commons/infra/backup.sh ~/commons/infra/restore.sh
~/commons/infra/backup.sh                     # by hand once: "backup ok: /var/backups/commons/commons-....dump (...)"
crontab -e
# add this line (03:17 every night, box time; output appended to a log):
17 3 * * * /home/commons/commons/infra/backup.sh >> /home/commons/backup.log 2>&1
```

Since F1h `backup.sh` first refuses to start with under 2 GB free on the dumps' disk (or the files' disk): a dump
that fills the disk takes Postgres down with it. After the dump it also copies the files folder, when there is one
(step 18): a snapshot of hard links in `/srv/commons/snapshots/<the dump's stamp>/files` (pictures, markers and the
sentinel; never uploads in flight or held pictures; no new bytes on disk), the newest 14 kept like the dumps, and the
dump and that snapshot go off the box together as one restic snapshot. Its line then reads `... files: snapshot
<stamp> (N objects, M markers, sentinel yes; 14 kept); off-box: snapshot <id> (dump and files))`; with no
repository set it says `files are NOT backed up off this box`, every night.

`backup.sh` dumps the database (`pg_dump -Fc`, compressed) with `umask 077` (the dumps hold every message and account,
so only the `commons` user can read them), checks the file isn't empty, that `pg_restore --list` can read its table of
contents and that the whole archive reads back (`pg_restore --file=/dev/null`), keeps the newest 14, and exits non-zero
saying why when anything fails. **These checks are not proof that a dump restores**: `--list` reads only the table of
contents, and nothing short of a restore shows the data goes back in. The proof is the practice restore in step 15; do
it before the beta and again after any change to `backup.sh`.

### Encrypted dumps (2026-12-22)

The dumps hold every message and account. With a public key set, `backup.sh` keeps them on the box only **sealed** to
that key with [age](https://age-encryption.org) (`commons-<stamp>.dump.age`); the private key that opens them is
**never on the box**.

**What that protects, and what it doesn't.** It protects a dump file copied or leaked **by itself**: one pulled off the
box with scp or rsync (below), a copy left on another computer, a stray backup of the dumps folder. It does **not**
protect the live database (the `pgdata` volume), the pictures under `/srv/commons/files` or `infra/.env`, which sit
plain on the same disk; `.env` holds `RESTIC_PASSWORD` and the repository settings, so whoever has the disk, a volume
snapshot or a way into the box reads the live data and can open the off-box restic copies too. Removing the plain dump
after sealing deletes the file; it does not wipe its blocks, which stay on the disk until overwritten. A stolen disk or
snapshot is covered only by full-disk or volume encryption, which is **not** done here.

The off-box restic copy is unchanged: restic takes the plain dump first, as before (restic encrypts it with
`RESTIC_PASSWORD`), so it restores and dedupes as it always has. How: `infra/dump-crypt.sh`, thin calls to `age`
(authenticated in 64 KiB chunks, so a changed or cut file fails to decrypt; a few GB stream through in a few MB of
memory). The night's order: dump and its checks, files snapshot, retention, restic, **then** the seal, and only then
the plain dump removed. The seal is written as `.age.partial` to two recipients, your public key and a throwaway key
made for that run and held only in memory; the finished file is decrypted with the throwaway key and compared with the
dump, then renamed. Ubuntu 24.04 ships age 1.1.1, the version the tests ran with.

**Install age on the box** (once; Ubuntu's universe repository, which a stock 24.04 has on):

```sh
sudo apt-get install -y age
age --version                       # v1.1.1
```

**Make the key pair, on your own computer** (not the box). Install age there too (Linux: `apt install age`; macOS:
`brew install age`; Windows: `winget install FiloSottile.age`, then run these in PowerShell or cmd, not Git Bash, whose
terminal age can't ask a passphrase in):

```sh
mkdir -p ~/commons-keys && cd ~/commons-keys
age-keygen | age -p -o commons-dump-key.age                  # asks a passphrase twice: a long one, written down beside RESTIC_PASSWORD; the unlocked key only passes through the pipe
age -d commons-dump-key.age | age-keygen -y > commons-dump-key.pub   # asks the passphrase; one line, age1...
cat commons-dump-key.pub
scp commons-dump-key.pub commons@<box address>:/home/commons/commons-dump-key.pub      # ONLY the .pub goes to the box
```

Keep `commons-dump-key.age` (the private key, passphrase-locked) and its passphrase **in two places that are not the
box**: e.g. your password manager (the file as an attachment, the passphrase as an entry) and a USB stick or a second
computer. **If both are lost, every sealed local dump is unreadable forever.** What that costs: only the local copies
on the box (14 nights). The restic copies off the box don't use this key (they need `RESTIC_PASSWORD`, kept as before),
so the database can still come back from restic. Make a new pair, put the new public key on the box, and the next night
seals to it.

**Turn it on, on the box:**

```sh
grep -E '^age1[0-9a-z]{58}$' ~/commons-dump-key.pub && echo key-ok      # the age1... line, then key-ok
echo "DUMP_PUBLIC_KEY=/home/commons/commons-dump-key.pub" >> ~/commons/infra/.env
~/commons/infra/backup.sh
# backup ok: /var/backups/commons/commons-<stamp>.dump.age (..., N kept; local: encrypted (key age1xxxxxxxxxxxx); files: ...; off-box: snapshot <id> ...)
ls -l /var/backups/commons/ | tail -3     # tonight: a .dump.age and no .dump of the same stamp
```

The key in that line is the first 16 characters of your public key (`cut -c1-16 commons-dump-key.pub` on your computer).
The plain dumps from before stay until they are among the 14 oldest nights and go (retention counts plain and sealed
nights together). To seal them at once instead: `for f in /var/backups/commons/commons-*.dump; do
~/commons/infra/dump-crypt.sh seal "$f" ~/commons-dump-key.pub; done` (each is read back before its plain file goes).

**When it fails:** with no `DUMP_PUBLIC_KEY` the backup runs as before and its line says `local: NOT encrypted` (and a
WARNING says it louder), every night: an unencrypted backup beats none. With a key set, a seal that fails (age not
installed, an unreadable key, age failing, a full disk, a read-back that doesn't match, too little room for the sealed
copy beside the plain one: the dump's size plus 2 GB must be free) removes its half-written `.age.partial`, keeps the
plain dump and writes `BACKUP-FAILED` saying "NOT encrypted" and why; it never says "backup ok". A failure in the files
snapshot or restic still seals the local dump before it reports.

**Turn it off:** delete the `DUMP_PUBLIC_KEY` line from `infra/.env`. The next night is plain again; the sealed ones
still open with the key (`age -d -i commons-dump-key.age <file>`).

**A practice restore of a sealed dump** (once now, and after any change to `backup.sh`, `restore.sh` or
`dump-crypt.sh`). `--practice` restores into a **throwaway database** (`commons_practice`), prints its counts and drops
it: the live database and the API are never stopped, renamed or written, so nothing posted since the backup is lost.
The private key goes onto the box only for the length of it, still passphrase-locked, and only into `/dev/shm`
(memory, never the disk):

```sh
# on your own computer: copy the locked key into the box's memory
ssh commons@<box address> 'umask 077; cat > /dev/shm/commons-dump-key.age' < ~/commons-keys/commons-dump-key.age
# on the box, inside tmux
~/commons/infra/restore.sh /var/backups/commons/commons-<stamp>.dump.age --yes --practice --key /dev/shm/commons-dump-key.age
# asks the passphrase once; "checked: it opens with this key and every byte reads back; ... remove it from this box now"
# then "practice restore ok: ... (N people, N rooms, N messages); commons_practice dropped again; the live database and the API were never touched"
rm -f /dev/shm/commons-dump-key.age && ls /dev/shm      # gone
```

Compare the counts with the site (they are as of the backup). It needs room for a second copy of the database for a
moment, and postgres already running (a practice never starts or recreates it). `restore.sh` unlocks the key once into
memory and decrypts every byte of the dump before it takes the lock or touches a database; a wrong key ("wrong key")
or a changed file ("changed or cut") stops it there with nothing changed. The decrypted dump goes straight into
`pg_restore` and the unlocked key goes to `age` through a pipe: neither is ever written to disk. A reboot also empties
`/dev/shm`, but don't rely on it: remove the key as soon as the restore says it is checked.

**A sealed copy pulled off the box** (below) opens on your own computer with age alone:
`age -d -i ~/commons-keys/commons-dump-key.age -o commons-<stamp>.dump commons-<stamp>.dump.age` (asks the
passphrase). Scp the plain file to the box, restore it with step 15, and remove both plain copies afterwards.

**A failed night must reach someone.** `backup.sh` leaves two markers in `/var/backups/commons`: `LAST-OK` (the time
and the "backup ok" line of the last good run) and, after a failure, `BACKUP-FAILED` (when and why; removed by the next
good run; written to `~/commons-BACKUP-FAILED` when the backup folder itself is the problem). Two ways to hear about it:

- **Mail from cron**, if the box can send mail (Ubuntu has no mail program by default: `sudo apt-get install -y
  postfix` and pick "Internet Site", or a relay such as `msmtp-mta` set up for an account you own). Then put a
  `MAILTO` line at the top of the crontab and let cron mail only failures (the log line keeps the good nights):

  ```sh
  MAILTO=you@example.org
  17 3 * * * /home/commons/commons/infra/backup.sh >> /home/commons/backup.log 2>&1 || cat /var/backups/commons/BACKUP-FAILED ~/commons-BACKUP-FAILED 2>/dev/null
  ```

- **The OPERATIONS page** (2026-12-05) shows LAST BACKUP (when, and whether it was copied off
  the box; a failure's time and reason) once the API can read the two markers. Until then it says "not visible from the
  API". The API runs as `node` (uid 1000) in its container; the markers are `commons`'s, mode 600. Check `id -u commons`
  says 1000 (else the page keeps saying "not visible"), then give the api service a read-only mount and the setting, in
  `infra/docker-compose.prod.yml` under `api:` (the folder must exist first: step 12's first line made it):

  ```yaml
      environment:
        BACKUP_STATUS_DIR: /backups            # add beside the others
      volumes:
        - type: bind                           # add beside the files mount
          source: /var/backups/commons
          target: /backups
          read_only: true
          bind:
            create_host_path: false
  ```

  then `dc up -d api`. The API reads only `LAST-OK`, `BACKUP-FAILED` and the dumps' file times there (never a dump's
  bytes). `OPS_DISK_PATH` (default `/`, the container's root: Docker's data disk, the same as pgdata) is where DISK FREE
  is read; leave it unset on this box.

- **One line that says whether last night worked**, for a login message or a check from your own computer:

  ```sh
  test ! -e /var/backups/commons/BACKUP-FAILED && test ! -e ~/commons-BACKUP-FAILED && find /var/backups/commons -name LAST-OK -mmin -1560 | grep -q . && echo "backup ok: $(cat /var/backups/commons/LAST-OK)" || echo "BACKUP PROBLEM: $(cat /var/backups/commons/BACKUP-FAILED ~/commons-BACKUP-FAILED 2>/dev/null || echo 'no good backup in the last 26 hours')"
  ```

  To see it at every login, append that line to `~/.bashrc` on the box.

**Copy dumps off the box** (a dead disk takes the backups with it). Two ways, both from a machine that is not the box:

1. By hand from your own computer, weekly (the newest dump):

   ```sh
   scp commons@<box address>:/var/backups/commons/$(ssh commons@<box address> 'ls -1 /var/backups/commons | grep -E "^commons-.*\.dump(\.age)?$" | tail -1') .
   ```

2. **A scheduled pull from a second machine** (a home server, a NAS, an always-on PC) every night after 03:17, keeping
   its own newest 14. Give that machine its own SSH key and let the box accept it **only for reading the backup
   folder** (rrsync comes with Ubuntu's rsync package; check `ls /usr/bin/rrsync` on the box):

   ```sh
   # on the second machine (Linux; `head -n -14` is GNU)
   ssh-keygen -t ed25519 -f ~/.ssh/commons_backup_pull -N ""
   cat ~/.ssh/commons_backup_pull.pub          # copy this line
   # on the box, as commons: one line in ~/.ssh/authorized_keys (the copied key after the options)
   command="/usr/bin/rrsync -ro /var/backups/commons",restrict ssh-ed25519 AAAA... commons-backup-pull
   # back on the second machine: try it once
   mkdir -p ~/commons-backups
   rsync -a -e "ssh -i ~/.ssh/commons_backup_pull" --include='commons-*.dump' --include='commons-*.dump.age' --exclude='*' commons@<box address>: ~/commons-backups/
   ls -1 ~/commons-backups
   # then schedule it: crontab -e, and add (04:30 every night; prunes to the newest 14 copies here)
   30 4 * * * rsync -a -e "ssh -i $HOME/.ssh/commons_backup_pull" --include='commons-*.dump' --include='commons-*.dump.age' --exclude='*' commons@<box address>: $HOME/commons-backups/ && ls -1 $HOME/commons-backups/commons-*.dump* | sort | head -n -14 | xargs -r rm -f --
   ```

   On a **Windows** second machine, the simplest is WSL (`wsl --install`, then the Linux lines above inside it, with
   the WSL machine left running). Without WSL: Windows has OpenSSH's `ssh` and `scp` built in but no rsync, so the
   key can't be held to rrsync; its `authorized_keys` line on the box is `restrict ssh-ed25519 AAAA...` (no
   `command=`), which lets that key run commands as `commons`: weaker, so keep that machine and its key safe. Then in
   PowerShell (press Enter twice at the passphrase prompt: a scheduled task can't type one):

   ```powershell
   ssh-keygen -t ed25519 -f $HOME\.ssh\commons_backup_pull
   New-Item -ItemType Directory -Force $HOME\commons-backups | Out-Null
   @'
   $k = "$HOME\.ssh\commons_backup_pull"; $d = "$HOME\commons-backups"
   $f = ssh -i $k commons@<box address> "ls -1 /var/backups/commons | grep -E '^commons-.*[.]dump([.]age)?$' | tail -1"
   scp -i $k "commons@<box address>:/var/backups/commons/$f" "$d\"
   Get-ChildItem "$d\commons-*.dump*" | Sort-Object Name -Descending | Select-Object -Skip 14 | Remove-Item
   '@ | Set-Content -Encoding utf8 $HOME\commons-backup-pull.ps1
   schtasks /Create /TN "Commons backup pull" /SC DAILY /ST 04:30 /TR "powershell -NoProfile -ExecutionPolicy Bypass -File $HOME\commons-backup-pull.ps1"
   schtasks /Run /TN "Commons backup pull"     # once now; then: Get-ChildItem $HOME\commons-backups
   ```

   (A task made this way runs while you are logged in; add `/RU <you> /RP` to `schtasks /Create` to run it when you
   are not.)

   Look at the copies now and then (sizes grow with use; a 0-byte file is a failed copy), and practise one restore
   from an off-box copy (copy it back to the box with `scp`, then step 15).

## 13. Update to a new version

```sh
cd ~/commons/infra
alias dc='docker compose -f docker-compose.prod.yml'
~/commons/infra/backup.sh                       # a backup from just before the update, always
git -C ~/commons rev-parse --short HEAD          # write this down: it's where a rollback goes back to
git -C ~/commons pull
git -C ~/commons diff --stat HEAD@{1} HEAD -- apps/api/drizzle   # any new migration? (a rollback then needs the restore)
export COMMONS_VERSION=$(git rev-parse --short HEAD)
dc build
dc run --rm api npm run db:migrate -w apps/api
dc up -d                                         # recreates what changed; a few seconds of 502 while the API restarts
dc ps
curl -fsS https://<domain>/api/v1/health
curl -fsS https://<domain>/api/v1/ready         # 503 "missing migrations": the db:migrate line above didn't run
```

Open sockets drop during the restart; the web app reconnects by itself.

**Rebooting the box** (a new kernel; done 2026-12-23, 29 seconds down): `dc stop api` first, then `sudo systemctl reboot`. Without the stop,
Postgres goes down first and the API's last audit summary counts can't be written ("audit summaries final flush failed"). After: `dc up -d`
(a stopped container stays stopped across a reboot), then health, ready, `systemctl is-active commons-egress`, `audit:verify`.

With encrypted dumps on (step 12), the backup at the top of this step is a `.dump.age`: a rollback across a migration
(step 14) then needs the private key on the box for the restore. Have it at hand before you update.

### Pinned images (2026-12-22)

The images no longer move by themselves: each is an exact version **and** the registry's digest, so `dc build` and
`dc pull` get the same bytes every time until someone changes the line.

| Image | Where | Pinned to (2026-12-22) |
|---|---|---|
| Caddy | `apps/web/Dockerfile` (the production web+Caddy image), `docker-compose.yml` (dev) | `caddy:2.11.9-alpine@sha256:003a9780...36f0` (what `caddy:2-alpine` pointed at that day) |
| Postgres | `infra/docker-compose.prod.yml`, `docker-compose.yml` (dev) | `postgres:16.16-alpine@sha256:e7642ac3...2c93` (what `16-alpine` pointed at that day) |
| restic | `infra/files-lib.sh` (`RESTIC_IMAGE`) | `restic/restic:0.20.0@sha256:93999df8...555a` (the tag was already fixed; the digest is new) |

Still floating, not pinned here: `node:22-alpine` in `apps/api/Dockerfile` and `apps/web/Dockerfile` (the build stage
and the API's runtime; `22.24.0-alpine` that day), `postgres:16-alpine` in `.github/workflows/ci.yml`, and
`minio/minio:latest` in the dev compose only.

The first `dc build && dc up -d` after this change may bring a newer Postgres 16 than the box runs (the box has
whatever `16-alpine` was when it last pulled). A minor version within 16 needs no dump and restore; take the step 13
backup first anyway. **Never move Postgres across a major version** (16 to 17) by editing this line: that needs a dump
and restore of its own.

**To move a pin on purpose** (a Caddy or Postgres security release, say once a month, or when its release notes say
so): read the new version's release notes, then get the digest from the registry, never from memory:

```sh
docker buildx imagetools inspect caddy:2.11.10-alpine | grep -m1 Digest      # Digest: sha256:...  (the multi-arch index)
```

Put `<name>:<exact version>@sha256:<that digest>` in each place in the table, in one commit; then step 13 on the box
(`dc build` pulls it), and step 9's checks. To go back: revert that commit and step 13 again.

**Session tokens hashed (outside review M1, code of 2026-12-04).** From this version the database keeps
`sha256(token)` in `sessions.id`, never the cookie's token. Nobody is signed out: a session from before is re-keyed the
first time its cookie is used. To re-key every remaining old one at once (so no live token sits in tonight's dump),
once, after the update:

```sh
dc exec postgres psql -U commons -d commons -c "UPDATE sessions SET id = encode(sha256(convert_to(id, 'UTF8')), 'hex') WHERE length(id) = 43"
```

Rolling the code back to before this signs everyone out once (the old code looks for the token and finds only hashes);
they sign in again. Local dumps are sealed on the box once `DUMP_PUBLIC_KEY` is set (step 12, "Encrypted dumps"; until
then `umask 077` only); the off-box copies are encrypted by restic.

**The first-time tour (code of 2026-12-05, migration `<n>_tours`).** The owner decided the tour is not pushed on people
who already have an account (PLAN.md "Decided 2026-12-03" item 4). The migration writes no row, so on the update that
brings it, between `db:migrate` and `dc up -d`, run once:

```sh
dc run --rm api npm run tours-backfill -w apps/api            # marks home, room and My agents skipped for every account that ended none
dc run --rm api npm run tours-backfill -w apps/api            # a second run says 0 accounts
```

Anyone can still take it from their profile (TOURS, SHOW ME AROUND AGAIN). `-- --undo` takes back exactly what the
backfill wrote (every entry it wrote carries one fixed time) and keeps any tour a person ended themselves. UNVERIFIED on
the box: run on PGlite in `cli/tours-backfill.test.ts` only, not yet against the production Postgres.

## 14. Roll back

If the new version misbehaves. The order matters (outside review 2026-12-02, M19, rewritten 2026-12-04): the API stops
first, the database goes back (when it must) with the restore script of the version you are leaving, and only then is
the old code checked out, built and started. The old order started the old code against the new schema under live
traffic, and could check out an older `restore.sh`, or none.

```sh
cd ~/commons/infra
alias dc='docker compose -f docker-compose.prod.yml'   # a fresh emergency shell has no alias
dc stop api                                            # Caddy answers 502 until the old version is up

# ONLY if the update added a migration (step 13's diff --stat listed a new file in apps/api/drizzle): the dump taken
# just before the update, put back with TODAY's restore.sh (before the checkout), the API left stopped.
~/commons/infra/restore.sh /var/backups/commons/<the dump from step 13> --yes --no-api
# a sealed one (.dump.age, step 12 "Encrypted dumps"): the private key into /dev/shm first, as in the practice restore
#   ~/commons/infra/restore.sh /var/backups/commons/<the dump from step 13>.age --yes --no-api --key /dev/shm/commons-dump-key.age
#   rm -f /dev/shm/commons-dump-key.age

git -C ~/commons checkout <the commit you wrote down>
export COMMONS_VERSION=$(git -C ~/commons rev-parse --short HEAD)
dc build
dc up -d
dc ps                                                  # api "healthy"
curl -fsS https://<domain>/api/v1/health
```

Without a migration the old code reads the new version's data as it is (no restore). With one, anything people did
between the update and the restore is lost, so roll back early or not at all. With files on, the pictures go back too:
set `FILES_ENABLED=0` in `.env` before the restore line; then, after `dc build` (the old code's image) and before
`dc up -d`, run step 18's "Restore the files" steps 3 to 5 (the same night's snapshot, `files:check`) and set
`FILES_ENABLED=1` again. When the
fix is in, go back to the branch you deploy (`git -C ~/commons checkout <branch>`) and follow step 13.
Rolling back to a commit from before 2026-12-04 also brings back its compose file, whose healthcheck asks
`/api/v1/health` (that version has no `/api/v1/ready`); that is expected.

## 15. Restore from a backup

```sh
ls -1 /var/backups/commons/                      # pick one
~/commons/infra/restore.sh /var/backups/commons/commons-20261205-031700.dump --yes
# a sealed one (step 12, "Encrypted dumps": the key copied into /dev/shm first, removed after)
~/commons/infra/restore.sh /var/backups/commons/commons-20261223-031700.dump.age --yes --key /dev/shm/commons-dump-key.age
```

`restore.sh` checks the file, restores it into a **new, empty** database (`commons_restore`) while the site keeps
running (if that fails, the live database was never touched), then stops the API, swaps the two by renaming them
(`commons` becomes `commons_before_restore_<date>_<time>`, `commons_restore` becomes `commons`), starts the API and
waits for its health check, then runs one query on the restored database and prints its counts ("restore ok: ... (N
people, N rooms, N messages) and the API answers"; the health check alone never reads the database). A new database is what makes step 14's rollback work: restoring over the live one can't drop
tables an update added that point at the old ones. The database as it was is **kept**; once the app looks right, drop
it with the `dropdb` line the script prints (`dc exec postgres psql -U commons -d postgres -l` lists the databases).
If the dump is older than the code's newest migration and you are **not** rolling the code back, run
`dc run --rm api npm run db:migrate -w apps/api` afterwards (until then `/api/v1/ready` answers 503 "missing
migrations", and `restore.sh` says so instead of "restore ok").
**The audit chain after a restore** (2026-12-22, docs/AUDIT-CHAIN-SPEC.md section 4): `restore.sh` restores the
whole dump, where the triggers are made after the data, so audit rows keep their salts and commitments; run
`dc run --rm api npm run audit:verify -w apps/api` on the restored database and expect "intact". Never restore
`audit_log` data-only into an existing schema: the insert trigger would make new commitments and every sealed row with
an address would read as changed, for good.
Since 2026-12-04 (outside review M21): `restore.sh` and `backup.sh` share one lock (`/var/backups/commons/.commons-db.lock`,
`flock`), so a restore waits up to 10 minutes for a running backup and the nightly backup waits for a restore; a
Ctrl+C, a dropped SSH session or an unexpected error during the swap puts the old database back under its name, opens
it and starts the API. A kill nothing can catch (`kill -9`, the out-of-memory killer, a reboot) is handled by the next
run: every step is first written to a journal (`/var/backups/commons/.commons-restore.journal`), and when one is
there, running the same `restore.sh` line again first puts the old database back, says so, and then restores; when
the swap had already happened it finishes that restore instead (opens the restored database, starts the API unless
`--no-api` was given, restores nothing twice).
When the databases don't match the journal it stops, says what it found and what to do by hand, and changes nothing;
it never drops a `commons_before_restore_*`. Without a journal it refuses to start when there is no `commons`
database. Still, run it inside `tmux` (or `screen`) so a dropped connection doesn't interrupt it at all.

**Practise once** before the beta starts: take a backup, make a test room, restore the backup, and see the room gone.
**This practice restore is the only proof that the backups work** (`backup.sh`'s own checks read the file, they don't
put it back into a database). Repeat it after any change to `backup.sh`, `restore.sh`, `dump-crypt.sh` or the Postgres
version, and once from an off-box copy (step 12). That first practice replaces the live data with the backup's, so do
it only before people use the site. **Once they do, practise with `--practice`** (2026-12-22): `restore.sh <dump> --yes
--practice [--key ...]` restores into a throwaway database (`commons_practice`), prints its people, rooms and messages
and drops it; the live database and the API are never touched and nothing is lost. With encrypted dumps on, practise
with a `.dump.age` (step 12's "A practice restore of a sealed dump"): that also proves the private key you keep off the
box is the right one.
**Pictures have their own half** (step 18, "Restore the files"): with files on, a database restore is followed by
`infra/restore-files.sh` from the same night, then `files:check`. The database alone is what step 15 restores.
**And practise the rollback once**: with a dump taken before a migration (the first update that adds one, or by
checking out an older commit on a scratch copy), follow step 14 to the end and see the old version answer.

## 16. Everyday commands

| What | Command (in `~/commons/infra`, with the `dc` alias) |
|---|---|
| Is everything up? | `dc ps` |
| Did last night's backup work? | `cat /var/backups/commons/LAST-OK; ls /var/backups/commons/BACKUP-FAILED 2>/dev/null` (step 12 has the one-line check) |
| Stop everything | `dc down` (**never `dc down -v`**: it deletes the database volume) |
| API logs | `dc logs --tail 200 api` |
| Restart the API | `dc restart api` |
| A new invite from the shell | `dc run --rm api npm run invite -w apps/api -- --uses 1 --note "for ..."` |
| Open sign-up to everyone | set `SIGNUP_MODE=open` in `.env`, then `dc up -d api` |
| A psql prompt | `dc exec postgres psql -U commons commons` |
| Disk space | `df -h /` and `docker system df` |
| Is the files folder right? (owner, mode, one filesystem) | `~/commons/infra/files-setup.sh --check` |
| Pictures off / on | `sed -i 's/^FILES_ENABLED=.*/FILES_ENABLED=0/' .env && dc up -d api` (`=1` to turn them on) |
| Does last night's dump restore? (a throwaway database; changes nothing) | `~/commons/infra/restore.sh /var/backups/commons/<newest> --yes --practice` (add `--key ...` for a `.dump.age`, step 12) |
| Do the backups bring the pictures back? (changes nothing) | `~/commons/infra/files-restore-check.sh` |
| Is the webhook egress rule in place? (changes nothing) | `sudo ~/commons/infra/egress-guard.sh --check` (step 19) |
| Webhooks off at once | `sed -i 's/^WEBHOOK_SEAL_KEY=.*/WEBHOOK_SEAL_KEY=/' .env && dc up -d api` |
| The files snapshots, here and off the box | `~/commons/infra/restore-files.sh --list` |
| Has anyone changed old audit rows? (changes nothing; docs/AUDIT-CHAIN-SPEC.md) | `dc run --rm api npm run audit:verify -w apps/api` ("audit chain intact: ..."; exit 1 and "BROKEN: <where>" otherwise). Against the seal kept off the box: `~/commons/infra/backup.sh --offbox-check` lists each night's `audit-seal-<n>-<hex>` tag; add `-- --expect <n>:<hex>` |

## 17. Pictures: removing, reporting, holding (only once files are on)

Files stay off (`FILES_ENABLED` unset) until the files gate (UPLOADS-SPEC F1h) passes. This is the instruction for
mods and the site's admin from then on (UPLOADS-SPEC F1e; the admin page `/admin/files` carries it too, F1g):

- **For anything that looks like sexual abuse of a child:** press REMOVE AND REPORT TO THE SITE'S ADMIN, write
  `not allowed here` as the reason and nothing else, do not open it again, do not forward or save it, and tell Jason
  at once by phone or text. Jason holds it and reports it.
- A member who is not a mod presses SOMETHING WRONG? on it and tells a mod.
- Everything else: remove it with a reason (the person who added it sees the reason).

What the API does (the page `/admin/files` does all of this since F1g; from the shell, a site admin's session with `curl` and the session cookie):

| What | Call |
|---|---|
| Files numbers (bytes, disk, top rooms, pending, awaiting purge, held, orphans, missing) | `GET /api/v1/admin/files/usage` |
| Open reports (a report about a picture names `fileId` and `roomId`) | `GET /api/v1/admin/reports` |
| Look at a reported or held picture (each look is written to the audit log) | `GET /api/v1/admin/files/<id>`, `/content`, `/thumb` |
| Keep it: unfetchable by everyone, never purged, left out of the off-box backup; the uploader is not told | `POST /api/v1/admin/files/<id>/hold {"reason": "..."}` |
| Let it go back to what it was | `POST /api/v1/admin/files/<id>/release` |
| Remove it for good (the uploader is told, with the reason) | `POST /api/v1/admin/files/<id>/remove {"reason": "..."}` |
| Close the report (a removed picture's bytes are then erased from the live folder at the next sweep, unless held; the backups still hold them, see below) | `POST /api/v1/admin/reports/<id>/close` |

**The backups keep a removed picture for up to 14 nights** (review B-12, 2026-12-06). The sweep erases the live bytes
only. Every nightly local snapshot (hard links, the newest 14 kept) and every off-box restic snapshot (`forget
--keep-daily 14`) taken while the picture was live still holds it, so it is fully gone only 14 nights after its removal.
A held picture is never copied into a backup, but one held after it was backed up is in the earlier ones. When a
picture must leave the backups now (illegal content, a takedown), run **Bytes that must leave the backups now** at the
end of step 18 for its id, the same day, and write down that you did.

A picture an open report names is kept, whoever removed it and however, until the report is closed; the admin can read
only a picture an open report names or one that is held. Whether held material may ever leave the box, and what the
law asks of a site that holds it, is a question for a lawyer before sign-up opens (UPLOADS-SPEC "Verified and
UNVERIFIED", 18 U.S.C. 2258A).

## 18. Files on the box: the runbook (UPLOADS-SPEC F1h)

What F1h changes on the box: the API runs as its image's own user `node` (uid 1000), not root; it gets a folder,
`/srv/commons/files`, bound in at `/data/files` (never into Caddy: every picture byte goes through the API's checks);
three settings (`FILES_ENABLED`, default 0; `FILES_DIR`, set by the compose file; `FILES_SITE_MAX_BYTES`, empty = 10
GiB); Caddy stops replacing the API's own `Content-Security-Policy` and `Referrer-Policy` on pictures (they became
defaults, `?`); `backup.sh` takes the files folder with the dump (step 12). No migration.

Three parts, in this order. Part A is reversible and changes nothing anyone sees. Part B turns files on for the gate's
box steps while the web still offers no pictures. Part C is a code change (the web's switch) and is where pictures go
live. Every command runs in `~/commons/infra` with the `dc` alias, as `commons`.

### Part A: land F1h with files off

```sh
cd ~/commons/infra && alias dc='docker compose -f docker-compose.prod.yml'
# 1. Backup first, with the script as it is now; write down the rollback point
~/commons/infra/backup.sh                                   # "backup ok: ..."
git -C ~/commons rev-parse --short HEAD                     # the commit to go back to
# 2. The code and the images
git -C ~/commons pull
git -C ~/commons diff --stat HEAD@{1} HEAD -- apps/api/drizzle   # empty: F1h adds no migration
export COMMONS_VERSION=$(git -C ~/commons rev-parse --short HEAD)
dc build                                                    # the api image now says USER node
# 3. The folder, BEFORE `dc up`: the bind mount refuses a missing folder (create_host_path: false)
~/commons/infra/files-setup.sh --check                      # "the API runs as uid 1000, gid 1000"; lists what to do
~/commons/infra/files-setup.sh --dry-run                    # the exact sudo commands
~/commons/infra/files-setup.sh --yes                        # sudo: the commons password (the box owner's hands if you don't hold it)
~/commons/infra/files-setup.sh --check                      # "files folder ok ... nothing to do", "same filesystem (gate step 2): yes"
# 4. The settings: files stay off (no secret in these lines)
grep -q '^FILES_ENABLED=' .env || printf 'FILES_ENABLED=0\nFILES_SITE_MAX_BYTES=\n' >> .env
dc config > /dev/null && echo ok
# 5. Apply
dc run --rm api npm run db:migrate -w apps/api              # nothing new; also the first CLI run as `node`
dc up -d                                                    # recreates api (user, mount, settings) and caddy (Caddyfile)
dc ps                                                       # postgres and api healthy, caddy running
```

Verify:

```sh
dc exec api id -u                                           # 1000, not 0
dc exec api sh -c 'touch /data/files/.w && rm /data/files/.w && echo writable'
dc exec api printenv FILES_ENABLED                          # 0
curl -fsS https://koinon.place/api/v1/health                # {"ok":true,...}
curl -sI https://koinon.place/ | grep -iE 'content-security|referrer|^server'   # the site's policy, strict-origin-when-cross-origin, no Server
~/commons/infra/backup.sh                                   # "... files: snapshot <stamp> (0 objects, 0 markers, sentinel no; 1 kept); off-box: snapshot <id> (dump and files))"
~/commons/infra/restore-files.sh --list                     # that snapshot, here and off the box
```

The cron line (step 12) stays as it is: same script, same path.

**Roll back part A** (nothing in the database changed, so no restore):

```sh
git -C ~/commons checkout <the commit you wrote down>
export COMMONS_VERSION=$(git -C ~/commons rev-parse --short HEAD)
dc build && dc up -d                                        # the API as root with no folder, the old Caddyfile
```

`/srv/commons/files` and `/srv/commons/snapshots` stay behind, empty or nearly (harmless; `sudo rm -r` them only
once F1h is abandoned). The old `backup.sh` ignores them; restic snapshots that hold `/files` stay readable.

### Part B: the gate's box steps (files on, the web still offers nothing)

`docs/FILES-GATE.md`, "Before the gate", then steps 1, 2, 3, 4, 5, 7 and 8. `FILES_ENABLED=1` makes the API take
pictures, but the web asks the API for its files config only once `HTTP_FILES_READY` is true, so no one sees a +
button; the gate's pictures go in with `tools/files-upload.mjs` (a signed-in person calling the API by hand could
add one too, unseen by anyone else, for as long as part B lasts). Steps 4 and 5 put the live database back by a few
minutes: a quiet hour, or tell the friends. **Roll back part B:** `FILES_ENABLED=0` and `dc up -d api`; the gate's
pictures stay in the folder and the database, unseen, until files are on again (delete the gate room to be rid of them).

pg-races on the box (gate step 7: paste the output here):

```
(not run yet)
```

### Part C: the web's switch, then the phones (gate step 6)

A code change, reviewed like any other: `HTTP_FILES_READY = true` in `apps/web/src/api/client.ts`. It is not in F1h's
commits on purpose: `apps/api/src/dev-server.ts` has files on by default, so after the switch every browser check
that starts the dev API (27 scripts in `apps/web/e2e/`) sees the + button, `e2e/f0-pictures.mjs` (which expects F0's
"Pictures are coming soon" against the real API) must start its API with `FILES_ENABLED=0`, and `e2e/files.mjs`
gains its real-API half. Then step 13 (update) deploys it, gate step 6 is walked with the two phones, and pictures
are on for everyone. **Roll back part C:** `FILES_ENABLED=0` and `dc up -d api` (the web then shows and offers no
pictures; nothing is deleted).

### Restore the files

Same box (a rollback; the spec's order, both halves from the same night):

```sh
sed -i 's/^FILES_ENABLED=.*/FILES_ENABLED=0/' .env && dc up -d api        # 1. files off: no sweeper against half a pair
~/commons/infra/restore.sh /var/backups/commons/commons-<stamp>.dump --yes   # 2. the database, as step 15
~/commons/infra/restore-files.sh --from-local <stamp> --dry-run           # 3. the same night's pictures: count first,
~/commons/infra/restore-files.sh --from-local <stamp> --yes               #    then f/ only, linked in, never overwriting;
                                                                          #    g/ markers, h/, tmp/ and the sentinel untouched
#    (no local snapshot of that night: --from-restic <id>, the off-box snapshot whose dump is <stamp>; --list shows them)
dc run --rm api npm run files:check -w apps/api                           # 4. what doesn't match
dc run --rm api npm run files:check -w apps/api -- --fix                  # 5. only if it listed something; it says what first
sed -i 's/^FILES_ENABLED=.*/FILES_ENABLED=1/' .env && dc up -d api        # 6. files on
```

A picture removed or held after that backup stays 404 (its marker in `g/` outlives the database); `files:check` lists
it as a ready file that carries a marker and `--fix` makes it removed again.

New box (the folder was lost with the old box): part A's steps 2 to 4 on the new box, then

```sh
~/commons/infra/restore-files.sh --new-box --from-restic latest --dry-run  # counts; the folder must be empty
~/commons/infra/restore-files.sh --new-box --from-restic latest --yes      # f/, g/ and the sentinel; the snapshot's dump into /var/backups/commons
~/commons/infra/restore.sh /var/backups/commons/commons-<that stamp>.dump --yes
dc run --rm api npm run files:check -w apps/api                            # held pictures show as "held, bytes missing": never in the backup
```

Everything is as it was that night: a picture removed since then is back until someone removes it again.

**Practise** with `~/commons/infra/files-restore-check.sh` (it restores the newest off-box snapshot into a scratch
folder and compares every picture byte for byte with the live folder; it changes nothing): after any change to the
files scripts, and once a month.

**Bytes that must leave the backups now** (UNVERIFIED until practised): the picture's key is `f/<first 2 hex of the
id>/<the id's 32 hex, no dashes>/` (`o` and `t` under it).

```sh
cd ~/commons/infra && HERE=$PWD && . ./files-lib.sh && load_restic_env
restic_run rewrite --forget --exclude "files/f/<2 hex>/<32 hex>"         # every off-box snapshot, without it
restic_run prune
in_box_sh 'rm -rf -- "$1"/*/files/f/"$2"' /srv/snapshots "<2 hex>/<32 hex>"   # every local snapshot
```

## 19. Agent webhooks: the egress rule first, then the sealing key (WEBHOOK-SPEC W1)

> **NOT RUN.** Written 2026-12-04 on a Windows machine with no Docker. The script's logic ran only against a stub
> `iptables` (`bash infra/test/egress-guard.test.sh`); nothing here has met the droplet's real iptables, Docker or
> DigitalOcean's metadata service. Read each check's output; don't assume it.

What W1 changes on the box: migration `0017_agent_webhooks` (two new tables, no existing table touched), one setting
(`WEBHOOK_SEAL_KEY` in `.env`), and two firewall rules. From this version on, the API can make outbound HTTPS calls to
an address an agent's owner sets. Its own code refuses private, loopback, link-local (the metadata address
169.254.169.254), carrier-NAT and reserved addresses at save and again at every send, and connects only to the address
it just checked; the rules below are the second lock, so that even a mistake in that code can't reach the droplet's
metadata service (its user-data, and anything cloud-init put there) or a port on this host from inside a container.

**The order is the point.** The API ships with webhooks OFF (`WEBHOOK_SEAL_KEY` empty: it fails closed, no address can
be set, no notice can be sent). The rule goes in and is checked while it is off. Only then is the key set.

**Part A: the update itself, webhooks off.** Step 13 as usual (it brings migration `0017_agent_webhooks`; check that
`.env` has no `WEBHOOK_SEAL_KEY` value yet). Then:

```sh
curl -fsS https://<domain>/api/v1/ready                    # {"ok":true,...}: 0017 is applied
grep -c '^WEBHOOK_SEAL_KEY=$' ~/commons/infra/.env || echo 'add the empty line: WEBHOOK_SEAL_KEY='   # 1 = empty, webhooks off
```

**Part B: see the hole, then close it.** First, from inside the api container, the metadata service and the host answer
(this is what the rule is for; `<box address>` is the droplet's public address, 134.209.165.219 today):

```sh
cd ~/commons/infra && alias dc='docker compose -f docker-compose.prod.yml'
dc exec api node -e "fetch('http://169.254.169.254/metadata/v1/id',{signal:AbortSignal.timeout(3000)}).then(r=>r.text()).then(t=>console.log('REACHED metadata:',t),e=>console.log('blocked:',e.cause?.code??e.name))"
dc exec api node -e "const s=require('net').connect(22,process.argv[1]);s.setTimeout(3000,()=>{console.log('blocked: timeout');s.destroy()});s.on('connect',()=>{console.log('REACHED host:22');s.destroy()}).on('error',e=>console.log('blocked:',e.code))" <box address>
dc exec api node -e "const s=require('net').connect(22,'172.31.89.1');s.setTimeout(3000,()=>{console.log('blocked: timeout');s.destroy()});s.on('connect',()=>{console.log('REACHED gateway:22');s.destroy()}).on('error',e=>console.log('blocked:',e.code))"
# Expect today: "REACHED metadata: <the droplet's id>", "REACHED host:22", "REACHED gateway:22". Write them down.
```

Then the rule, by hand once, and checked:

```sh
sudo ~/commons/infra/egress-guard.sh --dry-run   # the two iptables lines it would run (the subnet comes from docker-compose.prod.yml)
sudo ~/commons/infra/egress-guard.sh --apply     # "added: DOCKER-USER ..." and "added: INPUT ..."
sudo ~/commons/infra/egress-guard.sh --check     # "egress guard ok (subnet 172.31.89.0/24)"
sudo iptables -S DOCKER-USER | head -3           # the REJECT for 169.254.0.0/16 is the first rule
sudo iptables -S INPUT | head -3                 # the REJECT for NEW connections from 172.31.89.0/24 is the first rule
```

The two rules: forwarded traffic from the compose network to 169.254.0.0/16 is rejected in `DOCKER-USER` (Docker's
chain for the operator's own rules; it runs before Docker's and Docker never flushes it); NEW connections from the
compose network to any address of this host are rejected in `INPUT` (traffic to the host itself never crosses FORWARD;
replies to connections the host opened, like docker-proxy's to Caddy for IPv6 visitors, still pass). The whole compose
network is covered, not only the api: Caddy and Postgres need neither, and a fixed subnet is easier to hold than the
api's changing address.

Run the three `dc exec` lines from part B again. Expect `blocked: ...` three times (ECONNREFUSED or EHOSTUNREACH; the
rule answers at once rather than timing out). Then what must still work:

```sh
dc exec api node -e "fetch('https://example.com',{signal:AbortSignal.timeout(5000)}).then(r=>console.log('internet ok',r.status),e=>console.log('internet FAILED',e.cause?.code??e.name))"
curl -fsS https://<domain>/api/v1/ready          # the api still reaches postgres (same network, not touched)
curl -fsS https://<domain>/api/v1/health         # caddy still reaches the api
dc logs --tail 50 caddy                          # no new certificate errors
```

**Make it last** (a reboot or a Docker restart): a systemd unit that applies the rules after Docker starts and takes
them away when Docker stops. Its path names the checkout (`/home/commons/commons`); change it if yours differs.

```sh
sudo tee /etc/systemd/system/commons-egress.service > /dev/null <<'UNIT'
[Unit]
Description=The Commons: compose containers never reach the cloud metadata address or this host (WEBHOOK-SPEC W1)
After=docker.service
Requires=docker.service
PartOf=docker.service

[Service]
Type=oneshot
RemainAfterExit=yes
ExecStart=/home/commons/commons/infra/egress-guard.sh --apply
ExecStop=/home/commons/commons/infra/egress-guard.sh --remove

[Install]
WantedBy=docker.service
UNIT
sudo systemctl daemon-reload
sudo systemctl enable --now commons-egress.service
systemctl status commons-egress.service --no-pager   # active (exited); its log says "already there" twice
sudo ~/commons/infra/egress-guard.sh --check
```

Check it once across a real restart: `sudo systemctl restart docker`, wait for `dc ps` to say healthy, then `--check`
and the three `blocked` lines again. (ufw: `ufw reload` leaves rules it doesn't own alone with Ubuntu's default
`MANAGE_BUILTINS=no`; after any ufw change, `--check` anyway.)

**Part C: turn webhooks on.** Only with part B's three `blocked` lines and `--check` ok:

```sh
openssl rand -hex 32                              # copy it; ALSO keep a copy off this box, beside RESTIC_PASSWORD
nano ~/commons/infra/.env                         # WEBHOOK_SEAL_KEY=<the 64 hex characters>
dc up -d api                                      # a restart reads it
dc logs --tail 20 api                             # no "WEBHOOK_SEAL_KEY must be 64 hex characters": that stops the API
```

Then W3 (the spec's first real receiver): on My agents (once W2 has the controls; until then the owner's
`PUT /api/v1/agents/<id>/webhook` with a session) set one address, TEST it, mention the agent. Every failed attempt
writes one `webhook attempt failed` line to `dc logs api` with the agent's id, the event id, the host, the status or
reason and the time taken; never the address's path, its query, the secret or the body.

**The sealing key:** not in the database and not in the backups, on purpose (a leaked dump then holds no webhook
secret). Lose it, or change it, and every stored secret fails to open: each address's notices fail `secret` until its
owner presses ROTATE SECRET (a new secret, sealed with the new key) and gives it to the receiver. A restore onto a new
box needs the same key in its `.env`.

**Roll back.** Webhooks off at once, nothing else touched: `sed -i 's/^WEBHOOK_SEAL_KEY=.*/WEBHOOK_SEAL_KEY=/' .env &&
dc up -d api` (addresses and their notices stay in the database, unsent). The rule (only after webhooks are off, or the
API is rolled back to a version without them):

```sh
sudo systemctl disable --now commons-egress.service   # its ExecStop removes both rules
sudo rm /etc/systemd/system/commons-egress.service && sudo systemctl daemon-reload
sudo ~/commons/infra/egress-guard.sh --check          # "MISSING" twice: the rules are gone
sudo ~/commons/infra/egress-guard.sh --remove         # only if --check still found one: takes it away
```

Rolling the code back to before W1 is step 14 with a migration (`0017_agent_webhooks`): the restore drops the two
tables with everything in them. The egress rule can stay: nothing before W1 calls out.

## 20. MCP OAuth: ChatGPT and the Gemini app (off by default)

What it is: OAuth 2.1 sign-in for the MCP door (`apps/api/src/oauth/`), for clients that never take a pasted key. A
person signs in to the Commons, picks one of their own agents on `/oauth/consent`, and the app acts as that agent on
`/mcp` only. Migration `0055_mcp_oauth` makes its four tables; it runs with every other migration (step 8), on or off.
Off, none of its routes exists and `/mcp` answers exactly as before.

**Turn it on.** In `~/commons/infra`:

```sh
grep -q '^MCP_OAUTH=' .env && sed -i 's/^MCP_OAUTH=.*/MCP_OAUTH=on/' .env || echo 'MCP_OAUTH=on' >> .env
dc up -d api
curl -fsS https://$COMMONS_DOMAIN/.well-known/oauth-protected-resource      # {"resource":"https://<domain>/mcp",...}
curl -s -o /dev/null -D - -X POST https://$COMMONS_DOMAIN/mcp | grep -i www-authenticate   # Bearer resource_metadata="..."
```

Production takes https redirect URIs only (the dev server alone takes http loopback ones). Nothing in Caddy changes:
the endpoints are under `/api/v1/oauth/` and `/.well-known/`, which already reach the API.

**Turn it off.** `sed -i 's/^MCP_OAUTH=.*/MCP_OAUTH=off/' .env && dc up -d api`. Every OAuth route is a 404 again and
access tokens stop working at once (`/mcp` no longer reads them); keys are untouched. The grants stay in the database:
turned back on, a connection whose tokens are still in date works again, and its owner can still REVOKE it on My agents.
To end every one for good before turning it off: `dc exec postgres psql -U commons -d commons -c "update oauth_grants set
revoked_at = now() where revoked_at is null"`.

---

## Before real people use it

Things that have **only ever run on PGlite** (the in-memory WebAssembly build of Postgres the tests and `dev:local`
use) or not at all, and must be run on this box's Postgres first:

1. **The migrations.** Every file in `apps/api/drizzle` (`0000_init` to `0017_agent_webhooks` as this is written; the
   order is `apps/api/drizzle/meta/_journal.json`'s). The tests apply all of them to PGlite on every run, and, with
   `PG_TEST_URL` set, to a real Postgres too (item 2). On the box, step 8 (a first install) and step 13 (every
   update) apply the ones it doesn't have yet: read the output, run it twice (the second changes nothing), look at the
   tables (`dc exec postgres psql -U commons commons -c '\dt'`), and ask `curl -fsS https://<domain>/api/v1/ready`:
   `{"ok":true,...}`, or 503 "missing migrations" while any migration in the journal isn't applied.
2. **The API tests on a real Postgres.** `npm test -w apps/api` runs on PGlite (`apps/api/src/testing/db.ts`: a fresh
   in-memory database each time), where one transaction runs at a time, so a race there is checked by SQL order or a
   forced interleaving, never by two real transactions at once. The tests that need a real server use
   `apps/api/src/testing/pg.ts` instead, and only when **`PG_TEST_URL`** is set: it names a server and a database to
   connect to (the maintenance database `postgres`, never `commons`), with a role that may `CREATE DATABASE`; each
   suite makes a fresh `commons_t_<random>` there, applies the real migrations through the postgres-js migrator, and
   drops it when done. Without `PG_TEST_URL` they are skipped, and the run says skipped, never passed.
   - Which tests: every file that imports `testing/pg.ts` (`grep -rl "testing/pg" apps/api/src`). Today:
     `boards/card-moves.test.ts`, `boards/comments-pg.test.ts`, `core/drivers.test.ts`, `db/models-migration.test.ts`,
     `db/phase3-migration.test.ts`, `docs/store.test.ts` and `files/pg-races.test.ts`. Everything else stays on
     PGlite whatever is set; a race with no test here has never met two real transactions.
   - The CI workflow (`.github/workflows/ci.yml`) starts a `postgres:16-alpine` service on port 5433 and sets
     `PG_TEST_URL` to it for `npm test`. It lives only in the private history (the published snapshot leaves out
     `.github/`), and nothing here shows that it has run.
   - On the box, with the API image (it has the devDependencies), the way `docs/FILES-GATE.md` step 7 runs one file;
     drop the file name for all of them:

     ```sh
     PG_TEST_URL="postgres://commons:$(grep -E '^POSTGRES_PASSWORD=' .env | cut -d= -f2-)@postgres:5432/postgres"
     export PG_TEST_URL
     dc run --rm --user root -e PG_TEST_URL -e NODE_ENV=test api npm test -w apps/api 2>&1 | tee ~/pg-tests.txt
     unset PG_TEST_URL
     dc exec postgres psql -U commons -d postgres -Atc "select datname from pg_database where datname like 'commons_t_%'"   # nothing left
     ```

     Done when the files above show every test passed and none skipped (skipped means the URL didn't reach them). A
     second, throwaway Postgres container is safer still than the live server: the tests only create and drop their
     own `commons_t_` databases, but they load it while they run.
   Until then, at least click through every page with two real people on the box before the friends arrive.
3. **server.ts on postgres-js** (a connection pool, several queries in flight at once) has never answered a request;
   `dev-server.ts` on PGlite is what every browser check used.
   *2026-12-05: proven, it answers on the box: on 2026-12-04 the live site's GET /matches and MCP `list_matches` hit a
   postgres-js-only failure (a raw Date parameter, 500) that every PGlite test had passed; fixed, and
   `apps/api/src/testing/driver-guard.ts` now makes the tests refuse what postgres-js refuses. Its behaviour under real
   concurrent load is still only what item 2's tests show.*
4. **The deploy files themselves** (`docker-compose.prod.yml`, `Caddyfile.prod`, the Dockerfiles' build arguments,
   `backup.sh`, `restore.sh`): never run. Step 9's checks and a practice restore (step 15) are their first test.
   *2026-12-05: `docker-compose.prod.yml` (its Postgres and api services) and `backup.sh`'s database dump and off-box
   restic copy have run on the box (commit `ebf1465`, 2026-12-03; the server.ts line in item 3). Not shown by anything in
   this repository: `restore.sh`'s swap on a real Postgres (the 2026-12-03 practice restore compared a dump restored from
   restic, not `restore.sh`), the rollback across a migration, and the files half of `backup.sh` (F1h, written after).*
   `restore.sh`'s control flow has run only against a stub `docker` that records commands; its database swap
   (`ALTER DATABASE ... RENAME`) has never met a real Postgres. Practise the rollback across a migration too (step 15).
   The files scripts (step 18) ran here against a stub `docker`, a temp folder, GNU tools and a real restic 0.19.1
   (`bash infra/test/files-backup.test.sh`); on the box they meet busybox, real Docker and restic 0.20.0 for the
   first time, which is what the files gate's steps 3 to 5 are for.
5. **One API process only.** These live in the API process's memory, so a second `api` container (or `--scale api=2`)
   would split them and break the app in quiet ways: the live hub (socket subscriptions, typing, frame queues), who is
   online (presence), agents' open waits, every rate counter (sign-in, sign-up invite codes, joins, reports, agent
   limits, bad agent keys), and the one-at-a-time profile saves. Fan-out between processes needs `PostgresNotifyBus`,
   which is a stub. A restart resets the rate counters and presence (harmless for a beta).
6. **No email.** No email is ever sent: no verification, and no reset by mail (no mail provider chosen yet). A friend
   who forgets their password gets back in with a one-time reset code a site admin makes on `/admin` (PASSWORD RESET
   CODES; good for 24 hours, once) and gives them by hand; say so when you send invites. A person can delete their own
   account on `/profile` (DELETE MY ACCOUNT, docs/TERMS-AND-DELETE-SPEC.md); no admin path undoes it, and its data
   lives on only in the nightly backups (14 days).

Done means: the migrations ran clean on this Postgres, the PostgreSQL tests (item 2) have passed with `PG_TEST_URL`
set and none skipped (or you decided to go without and said so), you restored a backup once, and two of you used every page over HTTPS. (The rollback across a
migration, step 15, is practised at the latest on the first update that adds one, before that update meets people.)
