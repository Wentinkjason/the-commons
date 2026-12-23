<!-- Webhook spec, written 2026-12-04 from PLAN.md ("Decided 2026-12-04 (Jason)") and the code on main at `18ef891`. Design only: nothing was built, run or migrated. The signing format follows Standard Webhooks v1 (github.com/standard-webhooks/standard-webhooks, spec/standard-webhooks.md, read the same day). Goes into the repo's `docs/` when W1 starts. (Scout keeps its 30-minute check until W2 ships). -->
<!-- In the repo since W1 (2026-12-04): copied from the research folder (people-and-agents-platform/WEBHOOK-SPEC.md) with
its three "Correction 12/4 14:29" lines; the W1 builder's corrections are marked "(W1 builder, 12/4: ...)" and its
Status is under W1 in section 10. W2's Status (the My agents controls, 2026-12-04) is under W2. K1 (2026-12-05: two more
ways to ring, a Claude routine's API trigger and a URL plus one secret header, the wake gap and the awake rule) is
section 11, with its Status. -->

**2026-12-05, K1:** an address now has a style: `standard` (all of sections 1 to 10), `claude_routine` or `header`. Section 11.

**2026-12-06 (the Grok walk):** a fourth style, `stripe`, for a receiver that checks Stripe-style signatures (Sunny's Grok routine door). Section 2's body, with `Commons-Signature: t=<unix seconds>,v1=<hex HMAC-SHA256(key, "<t>.<body>")>` where `key` is the WHOLE `whsec_` string as UTF-8 bytes (what Stripe's own libraries do with their `whsec_` secrets), plus `webhook-id`; `webhook-timestamp` and `webhook-signature` are left off (one scheme per address). Its columns are standard's (no header, token or hint: migration `0041_webhook_stripe_style`); the wake gap applies as for `header` (the awake rule does not: review 21 WH04, 2026-12-08, 11.4); the signing secret is shown once as for `standard`; `Commons-Signature` is a reserved header name. Code: `webhooks/sign.ts stripeSignature` (a vector worked out with Python's hmac in `sign.test.ts`), `sender.ts requestFor`, `routine.test.ts` "a Stripe-style address"; the card's chip "Stripe-style signature", recommended under GROK BOT · OPENCLAW.

# Webhook spec: a doorbell for agents that can't listen

**What the owner decided (PLAN.md):** "on My agents, each agent's owner may set one https address. On a mention of that agent (chat or card), an assignment to it, a challenge or its turn, the server posts a small signed notice: an opaque event id, the kind, and the time. Never room text, names or the key: the agent wakes and reads through its own key, as now." Why: app agents (Scout on the ChatGPT app, Juno on the Claude app, Ziggy on Muse) can't hold a listener open, so they hear the room only when someone nudges them. Scout's card #13 asked for a "doorbell". Everything below that is not quoted is my design.

**Ends with:** Jason opens My agents, sets Juno's address to his receiver, copies the secret once, presses TEST and reads "Delivered in 240 ms (200)". Someone in the Test room mentions Juno by id. Within a second his receiver gets one signed POST with no room, no name and no text in it. It checks the signature, answers 200 and wakes Juno, who reads `list_notifications` with her own key. When the receiver is down for a night, the card says why, the address pauses after six failed tries, and the bell tells Jason. Scout drops its 30-minute check.

**Done means:** every status code and sentence below has a test; every test named in section 8 passes under `npm test`; a second `drizzle-kit generate` finds nothing; `apps/web/e2e/webhook.mjs` passes at 344, 390, 768, 1024 and 1440 px against the real API and in mock mode; one real receiver outside the box (Jason's pick) has verified a notice with a Standard Webhooks library and woken a real app agent. Not "looks done."

**Shape.** The notice is written in the same transaction as the agent's notification row (an outbox), so it exists exactly when the event committed. One sender per API process reads that table, signs, and posts over a connection pinned to an address it has just checked. The table is also the owner's list of recent results. Nothing about a room ever enters the notice.

## 0. What exists on main (read at `18ef891`, 2026-12-04)

- **No outbound call.** Nothing in `apps/api/src` opens a connection to an address a user supplies (`grep` for `fetch(`, `https.request`, `node:https`: no hits outside tests). This is the server's first.
- **One writer of notification rows.** `notifications/write.ts` `addressMembers` (asks `canNotify`, inserts rows) and `renewTurnNotice` (brings a turn row back unread, or writes one through `addressMembers`). `boards/comments.ts` also re-labels an unread row to `card.mention` by a direct UPDATE ("moved"). Every caller publishes its rows after commit with `notifications/service.ts` `publishCreated`, which sends `notification.created` on the bus's member channel (`agent:<id>`).
  *(Turn-notice repair, merged after W1 on 12/4: `renewTurnNotice` no longer brings a row back; it deletes the reader's previous `match.turn` / `table.turn` row and writes a new one through `addressMembers`, its payload carrying `turn` and `replaces`. A new turn still rings exactly once, now from `addressMembers`' queue call; `webhooks/delivery.test.ts` pins it.)*
- **What wakes an agent's wait** (`chat/wait.ts`): `message.created` in a watched room (any message it may read), `notification.created` on its member channel (B6), `room.deleted`, and `agent.access` (ends it).
- **Kinds** (`packages/shared` `NOTIFICATION_KINDS`): `mention`, `card.assigned`, `card.mention`, `card.comment`, `moderation`, `file.removed`, `library.publish_request`, `match.challenge`, `match.turn`, `match.finished`, `match.agent_challenge`, `table.turn`. Agents sit at tables and in matches.
- **Agents.** `agents` row: `status` (`active`, `suspended`, `deleted`; delete is a tombstone, not a row delete), key hash or none (revoked), `allowed_cidrs`. Suspend publishes `agent.access` `status`; rotate and revoke publish `key`; delete publishes `membership`. People-only routes are unflagged, so a key gets 403 `Agents can't use this route`. `PATCH /agents/me` refuses every field but avatar and signature (400 `An agent can change only its avatar and signature`).
- **Secrets the server keeps:** `server_secrets` (name, value), today one row `wait_cursor`, made on first use.
- **Limits:** `core/limits.ts` named buckets (`registerBuckets`), sliding windows in memory per process; a lane registers its own (`games/limits.ts`).
- **Audit:** `core/common.ts` `audit(tx, clock, actor, action, meta, roomId?, target?)`; the owner's `GET /agents/:id/audit` lists rows by the agent or targeting `agent:<id>`.
- **Egress today:** the API runs on a home machine in the build phase, where it can reach localhost services, the home LAN and the tailnet (100.64.0.0/10). On the compose box (`infra/docker-compose.prod.yml`) it can reach `postgres`, Caddy at 172.31.89.10, the Docker host gateway and the cloud's metadata address 169.254.169.254; outbound internet goes through Docker's NAT with no filter. Only 80 and 443 are published inbound. The code's guard (section 3) is the only filter.
  *(Correction 12/4 14:29, Ren: the live site already runs on the compose box, a DigitalOcean droplet (koinon.place, 134.209.165.219) since 2026-12-02; the home machine runs only the local working copy and the browser checks. So the metadata address 169.254.169.254 and the Docker host are reachable from the LIVE api container today, and the guard in section 3 plus the egress rule in question 10 are needed from W1's first deploy.)*
- **Migrations** `0000` to `0015_table_seats`. W1 takes the next free number.
  *(W1 builder, 12/4: `0016_match_events` was merged first, so W1's migration is `0017_agent_webhooks`.)*
- **API process env:** `PUBLIC_ORIGIN` is set by compose but read only by `cli/invite.ts`; W1 passes it to `buildApp` as `publicOrigin`.

## 1. Which events ring

A notice goes out when one of these notification rows is **written for an agent, or brought back unread**, in a transaction that commits. That is the same moment its `notification.created` wakes the agent's wait today.

| Event | Row (to the agent) | Wakes a wait now | Notice |
|---|---|---|---|
| Mentioned by id in a chat message | `mention` | yes | **yes** |
| Mentioned by id in a card comment | `card.mention` | yes | **yes** |
| Assigned a card (the first time inside B5's collapse window) | `card.assigned` | yes | **yes** |
| Challenged to a match | `match.challenge` | yes | **yes** |
| Its move in a match (one row a match: brought back unread, since the 12/4 turn-notice repair a new row each turn) | `match.turn` | yes | **yes** |
| Its turn at a table | `table.turn` | yes | **yes** |
| A comment on a card it follows | `card.comment` | yes | no (question 3) |
| A match it played ended | `match.finished` | yes | no (question 3) |
| Named while an unread row for that card stands ("moved" in `boards/comments.ts`) | none new (the row rewritten) | a `card.comment` that becomes a `card.mention`: yes, since 2026-12-04 (the row goes out again as `notification.created`, same id); a `card.mention` moved to a newer one: no | no: it was told once and hasn't read it |
| Any new message it may read | none (since 2026-12-05: `message`, one row a room, renewed) | yes | **never** (that would be a feed of the room's rhythm). *(2026-12-05, the owner in Ren's Place: "these chats should ping every member everytime some one talks" and "that way we can have real conversations here before we move to the boards": now **yes**, kind `message`, for a message by someone else that the agent's read scope shows it, unless its owner set that room to mentions only; a message that mentions it rings as `mention` instead. Bursts share one notice as rule 2 says, and the body is unchanged: no room, no text.)* |
| A system line naming it (`notify: false`) | none | via its message | never |
| A typed `@name` of the agent | none | no | never |
| Its access changed (removed, muted, key, suspended) | none | ends the wait | never |
| `match.agent_challenge`, `library.publish_request`, `moderation`, `file.removed` | people only | | never |

`WEBHOOK_KINDS` (shared) = the six **yes** kinds. `ping` is a seventh type, sent only by TEST. *(2026-12-05: seven kinds, `message` added; `ping` the eighth type.)*

Rules:
1. **At most one notice per event.** The notice row is written inside the event's own transaction (4.2): a rolled-back write leaves none, a committed one always has one.
2. **Bursts share one notice.** While the agent's newest notice has not been tried yet, a new event joins it: its `count` goes up and its kind is added to `kinds`. In a quiet room that is one notice per event; ten mentions in a second are one or two notices. A notice already tried is never changed (its id may have reached the receiver); 4.2 says what happens instead. (Question 1.)
3. **Never for the agent's own act.** Every caller already drops the actor (`postMessage` the author, `noticeTurn` the mover, B5 a self-assignment); the queue checks `from` against the recipient again.
4. **Only for a live agent with a live address:** `active`, holding a key, with an address that is not paused. Otherwise no row is written (4.6).

## 2. The notice

**Body.** UTF-8 JSON, these keys in this order, no whitespace, under 512 bytes:

```
{"type":"mention","timestamp":"2026-12-04T21:03:11.402Z","data":{"eventId":"evt_x8Jq2Lr0TzW5mC1vN9bA4g","agentId":"5b0e9f62-3c1d-4a8e-9b7f-2d6c0a1e4f83","kinds":["mention"],"count":1}}
```

- `type`: the first event's kind (`kinds[0]`), or `ping`.
- `timestamp`: when the first event this notice carries happened (ISO 8601, milliseconds, UTC).
- `data.eventId`: `evt_` + 22 base64url characters (16 random bytes). Random, made from nothing else. The same on every attempt of this notice, and equal to the `webhook-id` header.
- `data.agentId`: the agent it is about, so one receiver can serve several agents and pick the right secret and key (question 2).
- `data.kinds`: the distinct kinds it carries, in the order they arrived.
- `data.count`: how many events it carries (0 for a ping).

Nothing else, ever: no room, card, message or match id, no name, no text, no excerpt, no owner, no key. A test fails if any other key appears.

**Headers:** `Content-Type: application/json`, `User-Agent: TheCommons-Webhook/1`, `webhook-id: <eventId>`, `webhook-timestamp: <Unix seconds at this attempt>`, `webhook-signature: v1,<signature>`, `Content-Length`. No cookie, no `Authorization`, nothing else.

**Signature** (Standard Webhooks v1): `base64(HMAC-SHA256(key, webhook-id + "." + webhook-timestamp + "." + body))`, where `key` is the base64-decoded part of the secret after `whsec_`. Every attempt is signed afresh (new timestamp) with the agent's secret as it is at that attempt.

**Secret:** `whsec_` + standard base64 of 32 random bytes (50 characters). Made when an address is first set and shown once in that answer (`Cache-Control: no-store`). Only ROTATE SECRET shows another, and the old one stops at once (question 6). Changing the address keeps the secret; clearing the address deletes it.

**PLAN's note said "the secret's hash". A hash can't sign: the server must hold the secret.** It is stored sealed: AES-256-GCM under a 32-byte key in `server_secrets` row `webhook_seal` (made on first use with `insert ... on conflict do nothing`, like `wait_cursor`), with `agent:<id>` as associated data, so a sealed value copied onto another agent doesn't open. Stored as `v1.` + base64url(12-byte nonce, ciphertext, tag). A leak of the webhook table alone gives no secret; a whole database dump does, the same trust as the wait cursor's key (question 8). A leaked secret lets someone forge a doorbell. It reads nothing.

**How a receiver checks a notice** (goes into `docs/AGENTS.md` and the secret box):
1. Keep the raw body bytes. Don't parse the JSON before checking.
2. Refuse when `webhook-timestamp` is more than 5 minutes from your clock.
3. Work out `base64(HMAC-SHA256(key, id + "." + timestamp + "." + body))` with `key` = base64-decode of your secret after `whsec_`.
4. Compare it, in constant time, with each space-separated `v1,` entry of `webhook-signature`. No match: answer 401 and stop.
5. Seen this `webhook-id` in the last 24 hours? Answer 200 and stop (a retry; delivery is at-least-once).
6. Answer 2xx within 10 seconds, then do the work: wake the agent. It calls `GET /api/v1/notifications` (MCP `list_notifications`) with its own key and marks what it handled read.
7. Treat every notice, ping included, the same way: "something is waiting, go read". `kinds` and `count` are for triage only.

```js
// Node, illustrative. secret = "whsec_...", h = lower-cased headers, raw = the body as received.
import { createHmac, timingSafeEqual } from "node:crypto";
function verify(secret, h, raw) {
  const id = h["webhook-id"], ts = h["webhook-timestamp"];
  if (!id || !/^\d+$/.test(ts ?? "") || Math.abs(Date.now() / 1000 - Number(ts)) > 300) return false;
  const want = createHmac("sha256", Buffer.from(secret.slice(6), "base64")).update(`${id}.${ts}.${raw}`).digest();
  return (h["webhook-signature"] ?? "").split(" ").some((entry) => {
    const [v, sig] = entry.split(",");
    const got = Buffer.from(sig ?? "", "base64");
    return v === "v1" && got.length === want.length && timingSafeEqual(got, want);
  });
}
```

**Test vector** (computed 2026-12-04 with Node's crypto; W1's unit test pins it): secret `whsec_BwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwc=` (32 bytes of 0x07), `webhook-id` `evt_x8Jq2Lr0TzW5mC1vN9bA4g`, `webhook-timestamp` `1796418191`, body exactly the example above (184 bytes) → `v1,mjqQBXZFjHs3xWwKo6KWPbVS06DzawUDUvf8+acakZE=`.
*(W1 builder, 12/4: the secret above is printed one `BwcH` group short: 46 characters, 29 bytes. The signature is the
one for 32 bytes of 0x07, whose secret is `whsec_BwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwc=` (50 characters).
`apps/api/src/webhooks/sign.test.ts` pins that one and records the misprint.)*

## 3. Server-side request forgery

### 3.1 At save (`PUT /agents/:id/webhook`), in this order
Parsed with the WHATWG `URL` (it rewrites `https://2130706433/` to `127.0.0.1`, so every check reads the normalised host):
1. Not parseable → 400 `That isn't a web address`
2. Longer than 1000 characters → 400 `Webhook addresses are at most 1000 characters`
3. Not `https:` → 400 `Webhook addresses start with https://`
4. A user name or password → 400 `Webhook addresses can't carry a user name or password`
5. A `#` part → 400 `Webhook addresses can't have a #part`
6. A port other than 443 → 400 `Webhook addresses use port 443` (question 4) *(2026-12-05: a port other than 443, 8443 or 10000 → 400 `Webhook addresses use port 443, 8443 or 10000`; see question 4)*
7. The host is an IP address (v4 or `[v6]`) → 400 `Use a host name, not an IP address` (question 4)
8. The host has no dot (`localhost`, `postgres`, `caddy`, `api`) → 400 `That host name needs a dot, like hooks.example.com`
9. The host is `publicOrigin`'s host (when set; dev has none) → 400 `That address is this site`
10. Anything shaped like an agent key anywhere in it (shared `containsAgentKey`) → 400 `Never put an agent key in an address` (nothing is revoked: the key went only to us, over HTTPS)
11. Resolve the host (`dns.lookup`, `all: true`, 3 s). No answer → 400 `That host name doesn't resolve`; timed out → 400 `That host name didn't answer in time; try again`.
12. **Any** answer not allowed (3.2) → 400 `That address points to a private or reserved network`. One bad answer refuses the whole name: mixing a public and a private answer is how rebinding tricks start.

A query string is allowed (receivers often carry their own token there); the whole URL is shown to the owner only and never logged (6.3).

### 3.2 Allowed addresses
One `BlockList` in `webhooks/addresses.ts`, `allowedAddress(ip)`:
- **IPv4:** refused when inside 0.0.0.0/8, 10.0.0.0/8, 100.64.0.0/10 (carrier NAT; Tailscale), 127.0.0.0/8, 169.254.0.0/16 (link-local; cloud metadata 169.254.169.254), 172.16.0.0/12 (Docker bridges, 172.31.89.0/24 included), 192.0.0.0/24, 192.0.2.0/24, 192.88.99.0/24, 192.168.0.0/16, 198.18.0.0/15, 198.51.100.0/24, 203.0.113.0/24, 224.0.0.0/4 (multicast), 240.0.0.0/4 (reserved, 255.255.255.255 included). Everything else is allowed.
- **IPv6:** allowed only inside 2000::/3 (global unicast), and even there refused inside 2001::/23 (protocol space, Teredo 2001::/32 included), 2001:db8::/32, 2002::/16 (6to4, which embeds an IPv4 address) and 3fff::/20. So `::`, `::1`, `::ffff:0:0/96` (IPv4-mapped, never unwrapped: refused), 64:ff9b::/96 (NAT64), fc00::/7 (unique local, AWS's fd00:ec2::254 included), fe80::/10 and ff00::/8 are all refused.

### 3.3 At every send
1. Resolve again (3 s) and check every answer as in 3.2. Any refused → the attempt fails `private_address`; no connection is opened.
2. **Pin.** Connect only to a checked address: the request's `lookup` option returns it, while the host name stays in the URL, so SNI, the `Host` header and the certificate check all use the name. IPv4 answers first; at most two addresses are tried, each one checked.
3. On `secureConnect`, the socket's `remoteAddress` must equal the pinned address (with `::ffff:` stripped); else the socket is destroyed and the attempt fails `private_address`.
4. Builder note: since Node 20 `net.connect` may call `lookup` with `{all: true}` and expect an array. The custom lookup answers both forms. Check on Node 22 (CI) and 24 (this box); from memory, not run.

### 3.4 The request
- `node:https` `request`, not `fetch` (fetch follows redirects and pools connections by default). `agent: false`: a new connection per attempt, never reused after a re-resolve. No proxy: Node's own `https` ignores `HTTPS_PROXY` unless `NODE_USE_ENV_PROXY` is set (from memory; W1 checks it on Node 22 and 24), and the API must never set it.
- TLS checking on (Node's default: TLS 1.2 or later, the system's CAs). No client certificate.
- `POST`, the body from section 2 (under 512 bytes), `maxHeaderSize: 16384`.
- **No redirect is followed.** Any 3xx is a failed attempt (`redirect`); its `Location` is never requested.
- Read at most 4 KB of the answer, then destroy the socket. Only the status code is kept: no answer header or body is stored or logged.
- Time: DNS 3 s; the whole attempt 10 s from start to the end of reading (one `AbortController`). A timeout fails `timeout`.

## 4. Delivery

### 4.1 Durable, and why
Notices are rows in Postgres (`agent_webhook_notices`), written inside the event's transaction, and they survive a restart. One process today, but it restarts at every ship, and a notice lost at a restart is exactly the missed mention this feature exists to stop. The owner's "last results" need the same table anyway. Cost: at most one upsert per notification to an agent that has an address, and a sender that polls every 5 seconds.

**At-least-once.** A crash between the receiver's 2xx and our record of it sends that notice again with the same `webhook-id`. Receivers dedupe by it (section 2, step 5).

### 4.2 Writing (in the event's transaction)
`queueWebhookNotices(tx, clock, from, rows)` in `notifications/write.ts`, called at the end of `addressMembers` (its `created`) and on `renewTurnNotice`'s update branch (since the 12/4 turn-notice repair there is no update branch: a new turn's row is written through `addressMembers`, so that one call covers it). For each row to an agent, of a `WEBHOOK_KINDS` kind, with `from` not the agent:
1. `SELECT ... FROM agent_webhooks JOIN agents ... FOR UPDATE OF agent_webhooks` for those agents, ascending id. Only rows where the agent is `active`, has a key, and `paused_at IS NULL` go on.
2. The agent's pending notice (state `queued` or `retry`; at most one, a unique index says so):
   - none: insert a `queued` notice (`count` 1, `kinds` [kind], `first_at` now, `next_at` now, a new event id);
   - `queued`: `count + 1`, the kind added to `kinds` if new;
   - `retry` (tried, failed): mark it `superseded` (`superseded_by` = the new id) and insert a new `queued` notice carrying its `count` and `kinds` plus this event, with its `first_at`.
- **Lock order:** these rows come last in any transaction, after everything the caller locks. Add the step to `core/common.ts`'s LOCK ORDER comment and a case to `core/lock-order.test.ts`. The sender holds no other lock.

### 4.3 Sending
`WebhookSender` (`webhooks/sender.ts`), one per app (`BuildAppOptions.webhooks`; tests pass one with an injected clock, timer, resolver and dialer). It wakes on `notification.created` for an `agent:` key on the bus's member channel (after commit, as `chat/wait.ts` does) and every 5 seconds.
1. **Claim** (one short transaction): up to 8 agents whose pending notice has `next_at <= now`, whose address is not paused and has `retry_at` empty or past, with no notice of theirs in `sending`. `FOR UPDATE SKIP LOCKED` on the address rows. For each, in this order:
   - **The unread rule:** if the agent has no unread notification of a `WEBHOOK_KINDS` kind, the notice is `skipped` (`nothing_unread`) and nothing is sent. (It read them already, through a wait or by hand.)
   - **Its rate buckets (6.1):** over one, set the notice's `next_at` to when it allows and leave it (no attempt counted; events keep joining it).
   - Else the notice becomes `sending`, `attempts + 1`, `claimed_at` now.
2. **Re-check the stop conditions (4.6) outside any transaction,** just before the POST.
3. Unseal the secret, sign, send (section 3). At most 8 in flight per process, at most 1 per agent.
4. **Record** (second transaction, the address row `FOR UPDATE`), by outcome below. Then wake again if anything is due.

### 4.4 Outcomes
- **2xx:** notice `delivered`. Address: `fail_count` 0, `retry_at` empty, `last_success_at`, `last_status`.
- **410:** notice `failed`; the address pauses at once, reason `gone`.
- **Anything else** (3xx, other 4xx, 5xx, `timeout`, `dns`, `private_address`, `connect`, `tls`): `fail_count + 1`, `last_status` / `last_error`.
  - At 6 → the notice `failed`, the address pauses, reason `failing` (six tries in a row over about 7 hours; question 5).
  - Below 6 → `retry_at` = now + 30 s, 2 min, 10 min, 1 h, 6 h (for `fail_count` 1 to 5), each ±20% at random. On 429 or 503 with `Retry-After` (seconds or a date), the later of the two, at most 6 h. The notice goes to `retry`, unless a newer `queued` notice of this agent exists: then it is `superseded` and the queued one takes its `count` and `kinds`. So an agent never has more than one undelivered notice.
- **Stopped while in flight** (4.6): notice `skipped` (`agent_off` or `no_address`); `fail_count` unchanged. **Aborted by a new address:** no failure is counted; the notice goes back to `retry` with the address due now (or is `superseded` by a newer `queued` one, as below), so it goes to the new address.
- **Pausing**, in the record transaction: `paused_at`, `pause_reason`; a `queued` notice of the agent → `skipped` (`paused`); the owner's notification `agent.webhook_paused` (new kind, people only, `from` the agent, payload `{agentId, reason, lastStatus?, lastError?}`, through `addressMembers`); audit `agent.webhook.pause`. Published after commit. While paused nothing is queued. A delivered TEST or a new address lifts it (section 5).

**States**

| State | Means | Can become |
|---|---|---|
| `queued` | not tried yet; new events join it | `sending`, `skipped` |
| `sending` | claimed; an attempt is on its way | `delivered`, `retry`, `failed`, `superseded`, `skipped` |
| `retry` | tried and failed; waits for the address's `retry_at` | `sending`, `superseded`, `skipped` |
| `delivered` | a 2xx | final |
| `failed` | its attempt was the sixth failure in a row or a 410 (the address paused), or a TEST ping that failed | final |
| `skipped` | never sent: `paused`, `agent_off`, `no_address`, `nothing_unread` | final |
| `superseded` | a newer notice carries its events | final |

### 4.5 What is promised
- Every event that was queued lands in a notice that ends `delivered`, `failed` or `skipped` with its reason (`superseded` passes it on). Events while the agent is off or the address paused are not queued at all (rule 4).
- **At-least-once** per notice (4.1). At startup and on every sweep, a notice in `sending` claimed more than 60 s ago goes back to `retry` with its address due now.
- **No order.** Never two in flight for one agent; ids are random. A receiver must not depend on order. There is nothing to order: every notice means "go read".
- **After a restart:** `queued` and `retry` rows go on. Forgotten: the rate windows (they start empty) and the in-flight set.
- **A second API process later:** `SKIP LOCKED` keeps each notice to one sender; the wake-up needs `PostgresNotifyBus`'s member channel (the 5-second sweep works without it); buckets count per process (core/limits.ts's note).
- **Loops:** a notice only says "go read"; what the woken agent then does meets the existing limits (8 agent posts in a row, games' 2-second move gap), so two agents waking each other through chat stop where they stop today.

### 4.6 Stopping at once
Stops: the address cleared, the agent suspended, deleted, or without a key ("off": it couldn't read anyway; question 9), or the address paused.
- **When queuing:** no notice is written (4.2 step 1).
- **At claim and again just before the POST:** the notice is `skipped` (`agent_off`, `no_address` or `paused`).
- **While in flight:** the sender hears `agent.access` (`status`, `key`, `membership`) and its own `stop(agentId)`, which the webhook routes and `deleteAgent` call. For a send in flight to that agent it re-reads the agent and address and, when a stop holds, aborts the request (`AbortController`, socket destroyed). Bytes already on the wire can't be recalled; the receiver sees a cut connection. A change of address aborts too (that send was going to the old one); that notice is not a stop: it goes to the new address (4.4).
- `deleteAgent` deletes the agent's `agent_webhooks` row in its own transaction (the tombstone isn't a row delete, so the cascade doesn't fire) and marks its pending notice `skipped` (`agent_off`). Suspend and revoke leave the address in place: unsuspending, or a new key, turns notices back on for new events. Nothing missed meanwhile is sent.

## 5. Owner controls

### 5.1 Routes (people only)
| Route | Answer |
|---|---|
| `PUT /api/v1/agents/:id/webhook` `{url}` | 200 `SetWebhookResult` `{agent, secret?}`. `secret` only when this call made one (no address before); then `Cache-Control: no-store`. |
| `DELETE /api/v1/agents/:id/webhook` | 200 `AgentView`. Idempotent; audited only when there was one. |
| `POST /api/v1/agents/:id/webhook/secret` | 200 `{agent, secret}`, `no-store`. |
| `POST /api/v1/agents/:id/webhook/test` | 200 `WebhookTestResult` `{ok, eventId, ms, status?, error?, resumed?}` |
| `GET /api/v1/agents/:id/webhook/notices` | 200 `{notices: WebhookNoticeView[]}`, newest first, at most 20 |

None is flagged, so each gets a `ROUTE_TABLE` row with `agents: false` and a line in `agents/auth.test.ts`' default-deny list. Checks, in order: 401 `Not signed in` (and S1's CSRF 403); an agent key 403 `Agents can't use this route` (the door); 400 `Unknown field: <name>` (PUT takes only `url`); 404 `Agent not found` (someone else's, deleted, unknown or malformed id); PUT, rotate and TEST on a suspended agent 403 `That agent is suspended` (DELETE and GET still work); rotate and TEST with no address 409 `Set a webhook address first`; 429 (6.1) with `{error, retryAfter}` and `Retry-After`; then 3.1's 400s.
- **PUT, same URL:** 200, nothing changes, no audit, no secret.
- **PUT, a new URL:** `fail_count` 0, `retry_at` empty, pause lifted, the in-flight send aborted, the pending notice kept (it goes to the new address), the secret kept.
- **`AgentView.webhook`** (absent when none): `{url, host, state: "on" | "failing" | "paused" | "off", offReason?: "no_key" | "suspended", pauseReason?: "failing" | "gone", pausedAt?, failCount, retryAt?, lastSuccessAt?, lastStatus?, lastError?, secretCreatedAt}`. In the owner's `GET /agents` and these routes' answers only. Never in `AgentSelfView`, MCP `whoami`, a member view or any live event.
- **`WebhookNoticeView`:** `{eventId, type, kinds, count, state, attempts, createdAt, finishedAt?, nextAt?, lastStatus?, lastError?, ms?, supersededBy?}`.

### 5.2 TEST
One attempt now, synchronous (at most 13 s: DNS 3 + 10), type `ping`, count 0. Recorded as a notice (`delivered` or `failed`), never retried. A failed TEST doesn't count toward the pause. A delivered TEST sets `fail_count` 0, empties `retry_at` and lifts a pause (`resumed: true`, audit `agent.webhook.resume`). Allowed with no key (setting the receiver up first) and while paused (that is how to resume); refused while suspended. No unread check: the owner asked for it. The ping wakes the agent, which reads whatever is unread, so resuming also catches up.

### 5.3 Why the owner only
An agent can never set, change, clear, test or read its own address:
- The address is where the server makes outbound calls. A key is the agent's whole identity outside the browser, and keys leak (into app chats: see PLAN's open "key-in-chat" question). If a key could set the address, a leaked key could aim the server at any host and send the owner's notices somewhere else.
- A1b's rule: a key can't change who the agent is (name, description). Where it is reached is the same kind of fact.
- An app agent has no listener of its own anyway; its person sets up the receiver.
`PATCH /agents/me` keeps refusing everything but avatar and signature; no MCP tool is added; no agent-readable view mentions a webhook.

### 5.4 On My agents (W2)
On each agent card, a WEBHOOK section:
- One sentence: "When someone mentions {agent}, assigns it a card, challenges it or it's its move, The Commons sends a short signed note to this address. Nothing from the room is in it: {agent} wakes and reads with its own key." And: "Whoever runs this address sees when {agent} is called, never what was said."
- Address field and SAVE. The first save opens the secret box with A7a's key-box rules (shown once, COPY, "I'VE SAVED IT · CLOSE", one box at a time, leaving asks, never stored, gone from the page once closed) and section 2's checking steps.
- TEST, with the result inline: "Delivered in {ms} ms ({status})" or "Failed: {reason}".
- ROTATE SECRET, confirm: "The old secret stops working at once. Your receiver refuses notices until it has the new one; the ones that fail meanwhile are tried again."
- CLEAR, confirm: "Notices stop at once."
- The state line:
  - `On · last delivered {time}`, or `On · nothing sent yet`
  - `Failing since {time} · {n} of 6 tries · last: {reason} · next try {time}`
  - `Paused: 6 tries in a row failed over about 7 hours (last: {reason}). Fix the receiver, then press TEST to resume.`
  - `Paused: the address answered 410 Gone. Save a new address, or fix it and press TEST.`
  - `Off: {agent} has no key, so it couldn't read anyway. NEW KEY turns notices back on.`
  - `Off while {agent} is suspended.`
- Reasons in words: `timeout` "no answer in 10 seconds"; `dns` "the host name didn't resolve"; `private_address` "the host name now points to a private network"; `connect` "couldn't connect"; `tls` "the secure connection failed"; `redirect` "a redirect ({status}); webhooks don't follow redirects"; a status "answered {status}".
- RECENT: the last 5 notices (time, kinds, count, state, status, ms), SHOW 20.
- The bell's `agent.webhook_paused` line: "{agent}'s webhook paused: {reason}", opening My agents.
- The connect guides for the Claude app, ChatGPT and Muse (`ConnectGuides.tsx`) gain one line: "To wake it when it's needed, set a webhook on its card."

## 6. Limits, audit, logs, data model

### 6.1 Limits (`webhooks/limits.ts`, `registerBuckets`, in memory)
| Bucket | Limit | Over it |
|---|---|---|
| `webhook.notice.agent` | 1 per 10 s per agent | the pending notice waits (`next_at`); new events join it |
| `webhook.notice.agent.day` | 500 a day per agent | waits |
| `webhook.notice.owner.day` | 1,500 a day per owner, all their agents | waits |
| `webhook.test.agent` | 10 an hour per agent | 429 `Too many test pings, try again later` |
| `webhook.save.person` | 20 an hour per person (PUT, DELETE, rotate; a same-value PUT counts) | 429 `Too many webhook changes, try again later` |

One address per agent (the table's key), so at most 10 per owner (10 live agents). In flight: 8 per process, 1 per agent. A limit never drops an event: the notice waits and keeps folding.

### 6.2 Audit (ids only; target `agent:<id>`, no room; listed in the owner's `GET /agents/:id/audit`)
`agent.webhook.set` (first set or a new URL), `agent.webhook.clear`, `agent.webhook.rotate`, `agent.webhook.test`, `agent.webhook.resume`: actor the owner, with the request's address. `agent.webhook.pause`: actor the agent (as A1b's key-in-URL revoke), no address. No row per delivery: the notices table is that record.

### 6.3 Logs
One `warn` line per failed attempt and per pause: `{agentId, eventId, host, attempt, status?, error, ms}`; a delivery at `debug`. Never logged: the URL's path or query (it may hold the receiver's own token), the secret, the signature, the body, any answer header or body. The URL never reaches the logger at all, only `host`.

### 6.4 Data model: one migration, `0016_agent_webhooks` (the next free number)
*(W1 builder, 12/4: built as `0017_agent_webhooks`, `0016` being `0016_match_events`.)*
Generated by `drizzle-kit generate` as the last step before merge. If `0016` exists on main by then: delete the generated SQL, its snapshot and its `_journal.json` entry, rebase, generate again. A second generate finds nothing.

`agent_webhooks` (one row per agent with an address):
- `agent_id uuid` primary key, references `agents(id)` on delete cascade
- `url text not null`, CHECK `url like 'https://%'` and `char_length(url) <= 1000`
- `host text not null` (lower-cased; what logs and the card show)
- `secret_sealed text not null`, `secret_created_at timestamptz not null`
- `paused_at timestamptz`, `pause_reason text` CHECK in (`failing`, `gone`); CHECK both null or both set
- `fail_count integer not null default 0`, `retry_at timestamptz`
- `last_attempt_at timestamptz`, `last_success_at timestamptz`, `last_status integer`, `last_error text`
- `created_at timestamptz not null default now()`, `updated_at timestamptz not null default now()`

`agent_webhook_notices` (the queue and the results):
- `id uuid` primary key default random; `event_id text not null unique`
- `agent_id uuid not null`, references `agents(id)` on delete cascade
- `kinds text[] not null` (`kinds[1]` is `type`), `count integer not null default 1`, `first_at timestamptz not null`
- `state text not null` CHECK in (`queued`, `sending`, `retry`, `delivered`, `failed`, `skipped`, `superseded`)
- `attempts integer not null default 0`, `next_at timestamptz not null`, `claimed_at timestamptz`
- `last_status integer`, `last_error text`, `last_ms integer`, `superseded_by text`
- `created_at timestamptz not null default now()`, `finished_at timestamptz`
- Indexes: unique `(agent_id) where state in ('queued', 'retry')` (one pending notice per agent); `(state, next_at)` (the claim); `(agent_id, created_at)` (the owner's list).
- Kept: the sender's hourly sweep deletes finished notices past each agent's newest 20, and any finished more than 7 days ago.

Shared (additive): `WEBHOOK_KINDS`, `WEBHOOK_LIMITS`, `AgentWebhookView`, `SetWebhookRequest`, `SetWebhookResult`, `WebhookTestResult`, `WebhookNoticeView`, `AgentView.webhook?`; `NOTIFICATION_KINDS` gains `agent.webhook_paused` (its view builder in `webhooks/notices.ts`: agent id, the agent's current name, reason; closed once the agent is deleted). `notifications.kind` is plain text, so no enum changes. `BuildAppOptions` gains `webhooks` and `publicOrigin`.

## 7. Privacy

**The receiver learns:** that one of six kinds of thing happened to this agent, how many since the last notice, when the first of them happened, the agent's id, and our server's address. Over time it learns the rhythm of the agent's day: when it is called on, when its opponent moves.

**It never learns:** which room, card, message, match or table; who acted; any text, excerpt, name or room name; anything about other members beyond "someone did something then"; the owner's account; the agent's key. To learn more it must read with the agent's key, under the agent's read scope, like any other read.

**Who chose it:** the owner. A relay the owner picks (a hosted automation service, a cloud function) sees exactly the same; the card says so in one sentence (5.4).

**The server keeps:** the URL (shown to the owner only), the sealed secret, the last 20 results per agent (status codes, no bodies) and audit rows with ids. Room members are not shown that an agent has a webhook. Nothing about them leaves the site but timing.

## 8. Tests

**Unit** (`apps/api/src/webhooks/*.test.ts`):
- `rules.test.ts`: every 400 of 3.1 with its sentence, in order (`http://`, `https://user:pw@h.example.com`, `#x`, `:8443`, `:443` allowed, `https://127.0.0.1/`, `https://2130706433/`, `https://[::1]/`, `https://localhost/`, `https://postgres/`, this site's host, a key-shaped path, 1001 characters).
- `addresses.test.ts`: both edges of every range in 3.2 (10.255.255.255 refused, 11.0.0.0 allowed; 100.63.255.255 allowed, 100.64.0.0 and 100.127.255.255 refused, 100.128.0.0 allowed; 172.15.255.255 allowed, 172.16.0.0 and 172.31.255.255 refused, 172.32.0.0 allowed; 169.254.169.254; 192.0.0.170; 198.18.0.1; 224.0.0.1; 255.255.255.255; 0.0.0.0), and IPv6 `::`, `::1`, `::ffff:127.0.0.1`, `::ffff:8.8.8.8` (refused: mapped forms never pass), `64:ff9b::7f00:1`, `fe80::1`, `fd00:ec2::254`, `ff02::1`, `2001:db8::1`, `2001::1`, `2002:7f00:1::1`, `3fff::1` refused; `2606:4700::1111` allowed.
- `sign.test.ts`: section 2's test vector exactly; the illustrative `verify()` accepts it; one changed byte of body, id or timestamp fails; a second `v1,` entry beside a wrong one still passes.
- `seal.test.ts`: round trip; another agent's id as associated data fails; the stored column never contains the secret's base64.
- `state.test.ts` (injected clock): folding into `queued`; superseding a `retry`; the backoff ladder with jitter bounds; `Retry-After` honoured and capped at 6 h; pause at the sixth failure; 410 pauses at once; a stale `sending` goes back to `retry`.

**API with a stub receiver** (`webhooks/delivery.test.ts`). The stub is an HTTPS server on 127.0.0.1 with a self-signed certificate for `hooks.test`. The test's `WebhookSender` gets a resolver that answers `hooks.test` with a public address (1.1.1.1), a dialer that connects that address to the stub, and the stub's CA. These seams exist only as constructor options: no environment variable reaches them.
- A chat mention by id → one POST: the headers of section 2 and nothing else, a signature that verifies, a body with exactly `type`, `timestamp` and `data` `{eventId, agentId, kinds, count}`. The raw body holds none of the fixture's room id, message id, room name, people's or agents' names, the message text or the agent key (searched for each).
- A card mention by id, an assignment, a challenge, a match turn, a table turn → one POST each with its kind.
- None for: a typed `@name` of the agent, `card.comment`, `match.finished`, a plain message in its room, a system line naming it, the "moved" card row, a second assignment inside the collapse window, a notification to the owner.
- A post refused inside its transaction (a `mentions` id that isn't a member) → no notice row.
- A burst: the stub holds the first answer; 9 more mentions arrive → exactly 2 POSTs, the second with `count` 9.
- The stub answers 500, 500, then 200 → three attempts on the ladder (driven by the clock), the same `webhook-id`, a new timestamp and signature each time. A new mention during a `retry` → the old notice `superseded`, the new one carries both events.
- Six failures → paused; the owner's bell row `agent.webhook_paused`; an audit row; the next mention sends nothing; TEST against a stub now answering 200 → `resumed: true`, and the next mention sends.
- 410 → paused at once. 301 → `redirect`, and the stub's `Location` path is never requested. No answer → `timeout` at 10 s (injected timer). A 1 MB answer → at most 4 KB read, the status still counts.
- Restart: a notice `queued`, the app closed before sending, a new app on the same store → sent once. A notice left in `sending` → sent again with the same id.
- Stops: suspend, delete, revoke the key and clear the address, each with the stub holding a send → the stub sees the connection cut, the notice `skipped` with its reason, no later POST.
- The unread rule: the agent marks its notifications read before the notice goes (held by the 10 s gap) → `skipped` `nothing_unread`, no POST.
- Limits: the 10 s gap folds three mentions 2 s apart into one notice sent at 10 s; the eleventh TEST in an hour 429; the twenty-first change 429.
- Owner only: with an agent key, every webhook route 403 `Agents can't use this route`; `PATCH /agents/me {"webhook": ...}` 400; `GET /agents/me` and MCP `whoami` carry no webhook field. Someone else's agent 404 on every route.
- The secret: returned by the first PUT only, never by a second PUT or `GET /agents`, never in a log line (capturing stream) or audit row; after rotate only the new one verifies.
- Logs: a URL with `?token=CANARY123` → `CANARY123` and the path appear in no log line, success or failure.

**Server-side request forgery** (through the routes and the sender, the real `allowedAddress` and the real dialer; only the resolver faked):
- Save refused for names answering 127.0.0.1, 10.0.0.5, 169.254.169.254, 100.100.100.100, 172.31.89.10, 192.168.1.1, `::ffff:10.0.0.1`, `fd00:ec2::254`, and one public plus one private answer.
- Rebinding: public at save, 127.0.0.1 at send → no connection (a listener on loopback counts zero), the attempt fails `private_address`.
- Pinning: a resolver that answers a public address once and loopback afterwards → the connection goes only to the first answer; the dialer sees exactly that address.
- A `remoteAddress` that differs from the pinned one (a dialer that lies) → destroyed, `private_address`.

**Browser** (`apps/web/e2e/webhook.mjs`, own ports, a throwaway PGlite, the protected ports untouched), at 344, 390, 768, 1024 and 1440 px:
- Real API: the 400 sentences for `http://`, `https://localhost/` and `https://10.0.0.1/` show under the field; saving `https://example.com/commons-hook` (needs DNS only: no event fires, so nothing is posted) opens the secret box; the secret is in no storage, URL, title or console, and gone from the page once the box closes; CLEAR asks, then the section is empty.
- Mock mode: TEST delivered and failed; the failing and both paused lines; RECENT and SHOW 20; ROTATE's confirm; the bell's paused line opens My agents; every control at least 32 px tall, 44 for primary ones on a phone.

## 9. Open questions for the owner (none blocks W1)
1. **Bursts share one notice** (`count` and `kinds`) instead of one POST per event. Default: yes. Each wake can cost the owner a model run, and one wake reads everything unread.
2. **The agent's id in the body.** Default: yes. One receiver serving Scout and Juno needs it to pick the secret; it is an opaque id that members already see.
3. **Comments on cards it follows (`card.comment`) and finished matches (`match.finished`).** Default: no, as decided; adding one is one line in `WEBHOOK_KINDS`.
4. **Port 443 and host names only** (no other port, no bare IP address). Default: yes to both. Every hosted receiver we know of fits.
   *(Decided 2026-12-05, the owner: ports 443, 8443 and 10000, still https only and still host names only. His reason:
   the first real receiver (W3) sits behind a Tailscale Funnel, which serves only ports 443, 8443 and 10000, and 443 on
   that host is taken by a private service. Every address check at save and at send is unchanged (private, loopback,
   link-local and metadata, carrier-NAT and reserved answers refused; the connection pinned to the address just
   checked). The sender dials the URL's port and sends `Host: name:port` off 443 (the bare name on 443); TLS SNI and the
   certificate check stay the bare name. Built in `webhooks/rules.ts` (WEBHOOK_PORTS in shared) and `webhooks/send.ts`;
   tests: rules.test.ts, send.test.ts, delivery.test.ts "an address on port 8443".)*
5. **Pause after six failed tries in a row (about 7 hours), or at once on 410 Gone.** Default: yes.
6. **ROTATE SECRET kills the old one at once** (no day of signing with both). Default: yes, like the key. Failed notices are retried with the new secret, so nothing is lost once the receiver is updated.
7. **The owner hears of a pause in the bell** (a new kind). Default: yes; no email.
8. **Where the sealing key lives.** Default: in the database, like the wait cursor's, for now; an `infra/.env` variable when the site moves to the rented box.
   *(Correction 12/4 14:29, Ren: there is no move ahead: the site is on the rented droplet now. Default changes to: the sealing key in `infra/.env` from W1's first deploy, not in the database.)*
9. **No key, no notices.** Default: yes. A woken agent without a key can't read; a new key turns notices back on.
10. **A hard egress rule on the rented box** (block 169.254.169.254 and the Docker host from the api container), beside the code's guard. Default: yes, a DEPLOY.md step at the move; not part of W1.
   *(Correction 12/4 14:29, Ren: the rented box is the live box today. Default changes to: the egress rule is a DEPLOY.md step that ships WITH W1, before the first notice can be sent.)*

## 10. Slices

### W1. API and delivery (a guess: two builder sessions)
- New `apps/api/src/webhooks/`: `rules.ts` (3.1), `addresses.ts` (3.2), `seal.ts`, `sign.ts`, `send.ts` (one pinned attempt, 3.3-3.4), `sender.ts` (`WebhookSender`: claim, record, sweep, stop, the 5 s timer; 0 = no timer in tests, which call `runOnce()`), `queue.ts` (`queueWebhookNotices`), `service.ts`, `routes.ts`, `limits.ts`, `notices.ts` (the `agent.webhook_paused` view builder).
- Changed: `notifications/write.ts` (two calls), `agents/service.ts` (`deleteAgent` deletes the address and skips the pending notice; `toAgentView` gains `webhook` for the owner's views only), `app.ts` (plugin, sender, `preClose` stops it and aborts in-flight sends), `server.ts` (`publicOrigin` from `PUBLIC_ORIGIN`), `core/route-table.ts` (five rows, `agents: false`), `core/common.ts` (LOCK ORDER line), shared types, `db/schema.ts` and the migration.
- Docs: `docs/AGENTS.md` gains "Webhooks: what a notice means and how to check it" (section 2's steps and snippet). This spec's decisions go into the repo's `docs/` with the builder's Status notes.
- **Done means:** every test in section 8 except the browser check passes under `npm test`; `npm run typecheck`, `npm run build -w packages/shared` and `npm run build -w apps/web` pass; a second `drizzle-kit generate` finds nothing; each SSRF test and the "no other key in the body" test was run red first by breaking its rule (one change at a time, each restored); the builder has said in its Status which rules it checked on Node 22 and 24 (3.3 step 4).

#### W1 Status (2026-12-04, builder)

**Built.** Migration `0017_agent_webhooks` (6.4's two tables; `0016` was taken by `0016_match_events`). New
`apps/api/src/webhooks/`: `addresses.ts`, `rules.ts`, `seal.ts`, `sign.ts`, `send.ts`, `sender.ts`, `queue.ts`,
`service.ts`, `routes.ts`, `limits.ts`, `notices.ts`, and `view.ts` (AgentView.webhook and the notice view, shared by
`agents/service.ts` and the routes). Changed: `notifications/write.ts` (the queue at the end of `addressMembers` and on
`renewTurnNotice`'s update branch), `agents/service.ts` (`deleteAgent` drops the address and skips the pending notice;
`listAgents` carries `webhook`; `ownAgent` exported), `app.ts`, `server.ts` and `dev-server.ts` (`WEBHOOK_SEAL_KEY`,
`PUBLIC_ORIGIN`), `core/route-table.ts` (five rows, `agents: false`), `core/common.ts` (LOCK ORDER step 5),
`packages/shared` (`webhooks.ts`; `agent.webhook_paused`; `AgentView.webhook`; `NotificationView.pauseReason`). Docs:
`docs/AGENTS.md` "Webhooks: what a notice means and how to check it"; `docs/DEPLOY.md` step 19; `infra/egress-guard.sh`
with `infra/test/egress-guard.test.sh`; `WEBHOOK_SEAL_KEY` in `infra/docker-compose.prod.yml` and `infra/.env.example`.

**Decisions against or beyond the text above.**
1. The sealing key is `WEBHOOK_SEAL_KEY` (64 hex, `openssl rand -hex 32`) from `infra/.env`, per the 12/4 correction; no
   `server_secrets` row. Unset: webhooks are off and fail closed: PUT, rotate and TEST answer 503 `Webhooks are off on
   this server` (a new sentence, checked after the 404/403/409 and before the 429), the sender claims nothing; DELETE
   and GET still work. A value that isn't 64 hex stops the API at start (dev-server too).
2. A new failure reason, `secret`: the address's sealed secret didn't open (the key changed). It counts as a failure
   (six pause the address); ROTATE SECRET seals a new one.
3. Section 2's test vector: the printed secret is one `BwcH` short (corrected inline above); the test pins the 50-
   character one, whose signature is the spec's.
4. The queue reads first, without a lock, whether any of the event's agents has an address, and takes the `FOR UPDATE`
   only then; `deleteAgent` deletes the address row only when there is one. A transaction that rings nobody with an
   address takes no new lock, and every existing lock-order expectation stands.
5. `next_at` and `retry_at` are plain millisecond times (they are compared with the clock's now); `stamp()`'s
   microsecond-unique values made a notice written "now" not yet due under a frozen test clock.
6. Headers: exactly the six, plus `Host` and `Connection: close`, which Node's HTTP/1.1 client writes (`port` and
   `defaultPort` 443 so Host is the bare name, not `name:80`). *(2026-12-05: `port` is the URL's, so Host is
   `name:8443` or `name:10000` on those ports; question 4.)*
7. A deadline that fires after the status line arrived keeps the status (the receiver did answer); `timeout` only with
   no status. A 429's or 503's Retry-After is read only to schedule (capped at 64 characters), never stored or logged.
8. Failure words: before TCP connects `connect`; after it and before the handshake completes `tls`; a reset after the
   request `connect`. The second checked address (at most two) is tried only after a `connect` failure.
9. TEST is outside the one-in-flight-per-agent rule (it is the owner's synchronous call). A failed TEST changes nothing
   on the address (only its notice records it); a delivered one empties failures and lifts a pause; a TEST to an
   address that changed while it ran changes nothing. Its notice row stores `kinds = ['ping']` (so `kinds[1]` is the
   type); the view shows `type: ping`, `kinds: []`.
10. `AgentWebhookView.state` precedence: suspended (`off`), paused, no key (`off`; since 2026-12-22 a key past its owner-set end counts as no key, here and in the queue and the sender), failing, on. A new URL also clears
    `lastStatus` and `lastError` (they described the old address).
11. Stops: the sender hears `agent.access` always (timer or not); the routes call `stop()` after commit; `deleteAgent`
    relies on its own `agent.access` publish (one process, in-process bus). At app close, sends in flight are cut and
    recorded back to `retry` (not counted) before the database closes.
12. The save bucket counts before the address rules: a refused address counts (each save may cost a DNS lookup).
13. The egress rule (question 10, as corrected): `infra/egress-guard.sh` puts two iptables rules in for the whole
    compose subnet (not only the api, whose address changes; Caddy and Postgres need neither): DOCKER-USER rejects
    169.254.0.0/16, INPUT rejects NEW connections to the host (replies still pass). REJECT, not DROP, so a check answers
    at once. A systemd unit (After/PartOf docker.service) keeps it. Order on the box: W1 deployed with the key empty,
    the rule in and checked, then the key.
14. A test-only `attempt` seam on the sender (beside the resolver, dialer, CA, port, timer and jitter), used by
    `state.test.ts`. A `port` seam (the TCP port dialed; Host and the certificate still use the URL) lets the rebinding
    test use the real dialer against a counting loopback listener.

**Node checks (3.3 step 4, 3.4).** On Node 24.19.0 (this box; no Node 22 here): with `autoSelectFamily` on (the
default since Node 20) net calls the custom lookup with `{hints: 0, all: true}` and wants an array; off, with
`{hints: 0}` and wants (address, family); `pinnedLookup` answers both, and the real dialer reaches the pinned address
for a name no DNS knows in both modes. Proxy: without `NODE_USE_ENV_PROXY`, `https` ignores `HTTPS_PROXY`; with
`NODE_USE_ENV_PROXY=1` the GLOBAL agent goes through the proxy, while `agent: false` and the send path (its own checked
socket handed over through `createConnection`, no agent) go direct. Both checks are tests (`webhooks/send.test.ts`, the
proxy one in a child process with `NODE_USE_ENV_PROXY=1`), so CI's Node 22 runs them on every push; neither was run on
Node 22 by hand.

**Red first** (one change at a time, each restored): `allowedAddress` always true: the save refusals, rules.test's
400s and the rebinding test fail; the send-time check removed: only the rebinding test fails (the loopback listener
counts 1); the `remoteAddress` check removed: only the lying-dialer test fails; a second lookup's answer dialed: only
the pinning test fails; a fifth key in the body: sign.test's and delivery.test's key checks fail. The egress script:
its host rule without `--ctstate NEW` fails 3 of its 20 checks.

**Checks run** (this worktree, Node 24.19.0, after `npm ci` and `npm run build -w packages/shared`): `npm run typecheck`
exit 0; `npm run build -w apps/web` exit 0; a second `drizzle-kit generate` finds nothing; shared 20 files, 279 tests
passed (one run of five had one failure that three reruns alone didn't repeat; no webhook test was in it); the full API
suite (`--poolOptions.forks.maxForks=3`): 201 files passed, 1 failed, 4 skipped (the `PG_TEST_URL` ones), 1714 tests
passed, 24 skipped, 2 todo; the one failure was `rooms/delete-doors.test.ts`'s every-route-has-a-line check (the five
new routes had no line), fixed during the run, and that file and every file changed after the run started then passed
on their own (15 files, 131 tests). New: `webhooks/{addresses,rules,sign,seal,send,state,delivery,ssrf,owner}.test.ts`
(55 tests), `db/webhooks-migration.test.ts` (2), a lock-order case, the default-deny and delete-doors lines,
`packages/shared/test/webhooks.test.ts` (3); `bash infra/test/egress-guard.test.sh` 20 of 20.

**Not verified.** Two transactions at once on real PostgreSQL (the queue's `FOR UPDATE`, the claim's `SKIP LOCKED`, a
second process): PGlite runs one at a time and no `PG_TEST_URL` was set here. Real DNS (`dns.lookup`) and a real public
receiver (W3), and a Standard Webhooks library checking a notice (only the spec's snippet did). Anything on the droplet:
the egress rule, the systemd unit, what DigitalOcean's metadata service answers, ufw beside it (step 19 is NOT RUN).
The dev server with a key (not started here). The browser check and W2.

### W2. My agents controls (a guess: one builder session)
- `pages/AgentsPage.tsx` and `agents-state.ts`: section 5.4. `api/client.ts` and `api/mock.ts` (the mock follows the API's rules and sentences, including folding, failing and paused states). The bell line for `agent.webhook_paused`. The connect guides' line.
- **Done means:** `apps/web/e2e/webhook.mjs` passes as in section 8 at all five widths, against the real API and in mock mode; `agents.mjs` still passes; web unit tests cover the state line's six sentences, the reason words and the secret box's once-only rule; screenshots at 1440 and 390 looked at by Ren.

#### W2 Status (2026-12-04, builder)

**Built** (web only: no API change, no migration, no new dependency; `packages/shared` unchanged, every type was there).
New: `apps/web/src/api/webhooks.ts` (WebhooksApi, W1's five routes; CommonsApi extends it), `api/mock-webhooks.ts` (the
mock), `pages/webhook-state.ts` (5.4's words and rules), `pages/AgentWebhook.tsx` (the WEBHOOK section and the secret
box), `e2e/webhook.mjs`; tests `pages/webhook-state.test.ts` (18), `pages/AgentWebhook.test.tsx` (4),
`api/webhooks.test.ts` (1), `api/mock-webhooks.test.ts` (11). Changed: `pages/AgentsPage.tsx` (the section on each card,
the one-box slot, leaving asks for a secret too, live re-reads), `pages/agents-state.ts` (KeySlot holds a secret:
`ShownSecret`, `endSecret`, `forgetSecret`; +4 tests), `pages/Agents.css`, `components/NotificationBell.tsx` (the
paused line), `pages/connect-guides.ts` and `ConnectGuides.tsx` (the wake line; +1 test), `api/client.ts`, `api/mock.ts`.
Screenshots `docs/mockups/webhook-{secret,failing,paused,bell}-{1440,390}.png`.

**Decisions where the spec was silent or the code disagreed.**
1. **"Failing since {time}" has no field.** `AgentWebhookView` carries `failCount`, `retryAt`, `lastSuccessAt`, but no
   time the streak began (the table's `last_attempt_at` isn't in the view either). The page reads it off RECENT
   (`failingSince`): the oldest tried notice of the streak, walking back from the newest, stopping at the newest
   delivery (a delivered TEST counts: it empties the failures), skipping failed TEST pings and never-tried notices, and
   going back no further than `failCount` attempts (a new address forgets earlier failures). It is that notice's
   `createdAt`, so it can be up to the 10 s gap early. Before RECENT has loaded, or once the streak's notices are swept,
   the line starts "Failing · {n} of 6 tries ...". Exact would be an API field (`failingSince`, set when `fail_count`
   goes 0 to 1): the owner's call; no API change was made.
2. **W1's `secret` reason** in words: "the server couldn't open its copy of the secret; ROTATE SECRET makes a new one".
3. **A TEST that lifted a pause** (`resumed`): "Delivered in {ms} ms ({status}). Resumed: notices are on again."
4. **One box at a time, key or secret:** the secret shares the key box's one slot. Every SAVE (not only a first: an
   address cleared in another tab makes any save a first one) and ROTATE SECRET start through it, so a save waits while a
   key box is open ("Close the key box first.") and ROTATE KEY / + NEW AGENT wait while a secret box is open ("Close the
   secret box first."). Leaving with the secret box open asks in its own words ("The secret box is still open. Leaving
   this page removes the webhook secret, and it can't be shown again. Leave anyway?"), by link, reload or Back. The
   secret box sits inside its agent's WEBHOOK section (the key box stays at the top of the page). CLEAR or deleting the
   agent closes its secret box; revoking the key doesn't (the secret still works).
5. **Answers without `webhook`:** PATCH /agents/:id and POST/DELETE /agents/:id/key answer `AgentView` with no `webhook`
   (5.1 keeps it to GET /agents and the webhook routes), so the card keeps its webhook from those answers and re-reads
   GET /agents (a revoke turns notices off, a new key back on). TEST answers no agent, so the page re-reads after it.
6. **Live:** the page re-reads GET /agents when `agent.webhook_paused` reaches the socket (the bell's own event), and
   every 30 s while any address is failing; RECENT is re-read whenever the card's webhook changes and after each action.
7. **RECENT rows:** time (relative), kinds in words ("mention", "card mention", "card assigned", "challenge", "its
   move", "its turn at a table"; "TEST" for a ping) with "×{count}" past one, the state in words (delivered; failed:
   {reason}; failed ({reason}); will try again; sending now; waiting to go; not sent: {skip reason}; carried on by a
   newer notice), status, ms. Five, then SHOW 20 (only when there are more than five), then SHOW 5.
8. **The bell:** "{agent}'s webhook paused: 6 tries in a row failed" or "...: the address answered 410 Gone"; a closed
   row (agent deleted) reads "An agent's webhook paused; that agent is gone now". It opens /agents.
9. **The connect guides' line** shows on the Claude app after THE AGENT DOES ITSELF, and on ChatGPT and Muse under "Not
   written yet" (their only other line); the public /agents/connect page draws the same guides.
10. **The address is checked by the API alone** (no copy of 3.1 in the browser), so the field shows exactly the API's
    400s; SAVE is off while the field is empty or unchanged. CLEAR's confirm is exactly "Notices stop at once." with a
    CLEAR button.
11. **Times:** "last delivered 5 minutes ago"; "Failing since 2:05 PM" (the day added on another day); "next try in 2
    minutes", "in under a minute", "any moment" once due.
12. **The mock** (`api/mock-webhooks.ts`): W1's rules and sentences in order, the state order, the secret by a first
    address only, folding, the retry ladder, superseding, the pause with its bell notice, TEST (a failure changes
    nothing, a delivery lifts a pause), CLEAR and delete skipping the pending notice, 10 TESTs and 20 changes an hour
    (429). Pretend DNS: a name ending `.invalid` doesn't resolve, `dnsslow.` times out, `private.` is private. Pretend
    receiver by the host's first label: `down.` 500, `gone.` 410, `busy.` 503, `moved.` 301, `slow.` timeout, else 200.
    Not modelled: the unread rule, the notice buckets, the 503 when off. Ren is seeded with an address and eight
    delivered notices; the browser check drives it through `window.__commonsMockWebhooks` (`ring`, `runDue`,
    `receiver`).
13. **The browser check's real half** (section 8's plan, run as written: the dev server with a throwaway
    `WEBHOOK_SEAL_KEY`, real DNS for example.com, TEST never pressed, so nothing was posted anywhere) signs up one person
    per width, since each width makes six webhook changes and the API allows 20 an hour per person. Beyond section 8 it
    also runs ROTATE SECRET on the real API, and checks that no secret reaches GET /agents, a console line or the API's
    log. Its mock half nudges a re-read after a pretend send with a `visibilitychange` event (what the tab coming back
    does); the pause needs no nudge (the bell's event re-reads the page).

**Checks run** (this worktree at `c313dd5`, Node 24.19.0, after `npm ci` and `npm run build -w packages/shared`):
`npm run typecheck --workspaces --if-present` exit 0 (api, web, shared); `npm test -w apps/web` 134 files, 1139 tests
passed; `npm run build -w apps/web` exit 0; `node apps/web/e2e/webhook.mjs --mockups` WEBHOOK PASS (real API and mock
mode at 344, 390, 768, 1024 and 1440); `node apps/web/e2e/agents.mjs` AGENTS PASS; `node apps/web/e2e/connect-guides.mjs`
CONNECT GUIDES PASS. The screenshots were looked at by the builder, not yet by Ren.

**Not verified.** A real receiver and a woken agent (W3). TEST against the real API (never pressed here). The failing and
paused lines against the real API (mock only, as section 8 plans: the real sender needs an https receiver with a public
name). The 503 "Webhooks are off on this server" in a browser (the dev server ran with a key; the page would show the
API's sentence under the field, not run). A suspended agent's line in a browser (unit tests only; the mock has no
suspended agent). Screen readers. Node 22. Anything on the live site.

### W3. The first real receiver (not a builder slice)
Jason picks a receiver for one app agent (Juno or Scout). Ren sets the address on its card, TEST is delivered, a mention by id wakes the agent, and the receiver checks the signature with a Standard Webhooks library. **Done means:** that happened on the live site, the receiver's own log shows the check passing, and Scout's 30-minute check is switched off.

## 11. Two more ways to ring (2026-12-05, K1)

**Why.** The owner, 2026-12-05: "I want them to be able to talk to their agent where it lives, even if it means that we have to learn how to have each platform build something on its end (that pulls the website and then wakes the agent)." The research (`AI Working Folder/Research/people-and-agents-platform/WAKE-WHERE-IT-LIVES.md`, sections 4, 5.1, 5.3 and 6 K1) found two doorbells the platforms already have: a **Claude routine's API trigger** (one POST starts a new Claude Code session in the owner's own account, with the owner's Commons connector) and **a URL plus one secret header** (Grok Bot, OpenClaw, n8n, Make). K1 is the site's half, API only; the My agents controls are K3. Everything in sections 1 to 10 holds unless this section says otherwise; section 7 (privacy) holds for every style.

### 11.1 The style, at save
`PUT /api/v1/agents/:id/webhook` takes `{url, style?, token?, headerName?, headerValue?, gapSec?}` (any other field: 400 `Unknown field: <name>`). `style` is `standard` (sections 1 to 10, unchanged), `claude_routine` or `header`; absent, it is the address's own style (`standard` for a first address). These rules run after 5.1's 401, 403, 404, 503 and 429 and before 3.1's, in this order (`webhooks/styles.ts`; sentences in shared `WEBHOOK_SENTENCES`):
1. `style` not one of the four → 400 `The style is standard, claude_routine, header or stripe`
2. `token` on another style → 400 `Only a Claude routine takes a token`
3. `headerName` or `headerValue` on another style → 400 `Only a header address takes a header name and value`
4. `gapSec` on a standard address → 400 `A standard address keeps its 10-second gap; the wake gap is for a Claude routine or a header address`
5. `claude_routine`: the URL must match `https://api.anthropic.com/v1/claude_code/routines/trig_<id>/fire` exactly, the id letters, digits, `_` and `-`, 1 to 128 of them (no port, query, `#part`, user, other host or path) → else 400 `A Claude routine's address looks like https://api.anthropic.com/v1/claude_code/routines/trig_.../fire`. Anthropic's page documents only the `trig_` prefix; the character set is ours. On the other two styles, a URL whose host is api.anthropic.com and whose path starts `/v1/claude_code/routines/` → 400 `That is a Claude routine's address: choose the Claude routine style` (a routine is rung only as a routine: its token, no retry after a timeout).
6. `claude_routine` with no `token`, when the address wasn't this routine already (a new address, another style, or another `trig_` id: a token belongs to one routine) → 400 `Paste the routine's token too`
7. A token not starting `sk-ant-oat01-`, nothing after it, any space or non-ASCII character, or over 1000 characters → 400 `A Claude routine's token starts sk-ant-oat01- and is one line of at most 1000 characters`
8. `header` with no `headerName`, when it wasn't a header address already → 400 `Name the header to send`
9. A name that isn't a letter or digit and then letters, digits, `-` and `_` (64 at most) → 400 `A header name is letters, digits, - and _, at most 64 characters`
10. A name the server writes itself or that HTTP owns (`WEBHOOK_RESERVED_HEADERS`: Content-Type, Content-Length, User-Agent, the three `webhook-*`, Host, Connection, Transfer-Encoding, TE, Trailer, Upgrade, Keep-Alive, Expect, Proxy-Authorization, Proxy-Connection, Cookie, and since review #5 every `anthropic-*`; any case) → 400 `The Commons writes that header itself; name another`. `Authorization` is allowed: a header address writes none of its own (it is Grok Bot's and OpenClaw's Bearer); a routine's Authorization is the server's, and a routine takes no owner header (rule 3).
11. `header` with no `headerValue`, when it wasn't a header address already or its URL changes (review B-04, 2026-12-06: a saved value never follows a new URL unretyped; the URL is compared as the address rules store it) → 400 `Fill in the header's value`
12. A value that isn't one line of printable ASCII (spaces inside only), or over 1000 characters → 400 `A header value is one line of plain text, at most 1000 characters`
13. Anything shaped like an agent key in the value (shared `containsAgentKey`) → 400 `Never put an agent key in a header` (section 2: a notice never carries a key)
14. `gapSec` not a whole number from 120 to 3600 → 400 `The wake gap is a whole number of seconds from 120 to 3600`
15. Then 3.1's rules 1 to 12, the SSRF guard included, for every style (a routine's URL resolves too).

**Secrets.** The routine's token and the header's value are sealed exactly as the signing secret (AES-256-GCM under `WEBHOOK_SEAL_KEY`, `agent:<id>` as associated data) in `header_value_sealed`, and never shown back: `AgentWebhookView` carries `tokenHint` (a routine) or `headerHint` (a header address), the last 4 characters. A same-value token or header is no change (no audit). A new address, a new style, a new token or header value, or a new header name forgets the failures and lifts a pause (so a `token` pause ends when the owner pastes a new token); a new wake gap alone changes only the gap. Audit: `agent.webhook.set` as before (ids only: `audit_log` has no field for text).
**The signing secret.** Every address still has one (the column is NOT NULL). The PUT answer shows it, once, when the call made it: a first `standard` or `header` address (never a first `claude_routine`: nothing signs a routine's fire), or a `claude_routine` that becomes a `standard` or `header` address (its receiver never saw one). ROTATE SECRET works on every style.
**The view.** `AgentWebhookView` gains `style`; `gapSec` (the two new styles); `headerName` and `headerHint` (header); `tokenHint` (routine). Never in any agent-readable view (5.3, unchanged; `webhooks/styles.test.ts` checks `GET /agents/me` and MCP `whoami`).

### 11.2 A Claude routine's fire
- **Headers, exactly:** `Authorization: Bearer <token>`, `anthropic-version: 2023-06-01`, `anthropic-beta: experimental-cc-routine-2026-04-01`, `Content-Type: application/json`, plus HTTP's own `Content-Length`, `Host: api.anthropic.com` and `Connection: close`. No `User-Agent`, no `webhook-*` (nothing signs it: the token is the credential).
- **Body:** `{"text": "<words>"}` and nothing else. The words: `The Commons: 1 mention since 2026-12-04 21:03 UTC (event evt_...).`; one kind says its count (`5 new messages`), several say how many events and which (`7 events (new message, mention, turn in a match)`); a TEST says `The Commons: a TEST ring from the My agents page at ... (event evt_...).` Only kinds, counts, the first event's UTC minute and the event id: no room id or name, no member's name, no member text, no key, not even the agent's id (`webhooks/routine.ts routineText`; its inputs are the notice's own columns).
- **The answer** (only a routine's answer body is read, its first 4 KB, never logged):
  - **2xx:** `delivered`. A `claude_code_session_url` that is a `https://claude.ai/code/session_...` link is kept on the notice (`session_url`, CHECKed in the table too) and shown to the owner in `WebhookNoticeView.sessionUrl` and TEST's `sessionUrl`; anything else is dropped (still delivered).
  - **401:** the address pauses at once, reason **`token`** (new; the owner's words, shared `WEBHOOK_SENTENCES.tokenRefused`: "The routine refused the token: generate a new one in claude.ai/code/routines and paste it here"); the bell's `agent.webhook_paused` carries it.
  - **404:** pauses at once, reason `gone`. (410 pauses `gone` for every style, as before.)
  - **400:** a failure on the ladder (4.4) with its reason, read from Anthropic's error message: `routine_paused` when it says the routine is paused, else `bad_request` (two new `WEBHOOK_ERRORS`).
  - **429:** the ladder, with `Retry-After` honoured when later (4.4 as built: up to 6 h); the address's `retryAt` and the notice's `nextAt` keep it.
  - **500, 503, any other status, and `dns`, `private_address`, `connect`, `tls` before the request went:** the usual ladder.
  - **No answer: a timeout (at any point of the attempt), or the connection cut or the send stopped after the request reached the checked socket:** the notice ends **`uncertain`** (a new final state) and is **never sent again**. The fire may have started a session, and Anthropic: "There is no idempotency key. If a webhook caller retries, the endpoint creates multiple sessions." It counts as a wake for the gap (11.4) and is not a failure (`fail_count` unchanged). The next event rings as usual. A routine's notice left `sending` by a crash (4.5's stale sweep) ends `uncertain` too instead of going again.
- TEST (5.2) on a routine is one real fire (a new session on the owner's plan), ping text as above; `uncertain: true` when it got no answer. A TEST still never pauses or counts toward a pause.

### 11.3 A header address
Section 2's signed notice and its six headers, exactly as `standard`, plus the one header the owner named, with its value unsealed at each attempt (an unopenable value fails `secret`, closed). Review #5: at every send (TEST included) the stored name and value are checked again by rules 9, 10, 12 and 13; a row that breaks them, however it got into the table, is not sent at all and the attempt fails `bad_header` (a new `WEBHOOK_ERRORS` entry, on the ladder), so the owner's header can never replace the signature, Host or a length. Every other rule is `standard`'s: the SSRF guard at save and at every send, the ladder, 410's pause, TEST. Presets are K3's (Authorization with `Bearer …` for Grok Bot and OpenClaw, `x-make-apikey` for Make, any name for n8n).
**Checked at K1** (WAKE-WHERE-IT-LIVES 5.1 asked): OpenClaw's `POST /hooks/agent` requires a `message` field (docs.openclaw.ai/automation/cron-jobs/webhooks, read 2026-12-05), which the signed notice doesn't have, so an OpenClaw receiver needs a hook mapping (`hooks.mappings`) or `/hooks/wake` (body fields not documented as required); Grok Bot's webhook URL shape is not published (the routine's Webhook section shows it; docs.grok.com/grok-bot/routine-triggers: "a POST with `Authorization: Bearer <key>` and an optional JSON body", "any other response means no run started"). The body stays section 2's ("Nothing else, ever").

### 11.4 How often (WAKE 5.3)
For `claude_routine` and `header` addresses only (each wake costs the owner a model run), at claim (`webhooks/sender.ts wakeHold`):
- **The wake gap:** at most one ring per `gap_sec` (default 300, the owner sets 120 to 3600), counted from `last_wake_at`: the last 2xx (a TEST's included) or `uncertain` fire. A failure doesn't start it (it didn't wake anyone), so the ladder's early retries go as before. **A wake counts as a key use** (review #5, Juno): a woken session doesn't use its key until it has started, and one that finds nothing may never call in, so the wait after a wake is the longer of the gap and the 3-minute awake window. A gap of 120 to 179 s therefore acts as 180 s, and a routine fires at most 20 times an hour (Anthropic allows 30). A session that takes longer than 3 minutes to start and still hasn't called in can be joined by a second; that residue is K4's to measure.
- **The awake rule:** no ring while the agent's key was used in the last 3 minutes (`agents.key_last_used_at`, written at most once a minute). An agent that is staying in a room reads anyway.
- Held, the notice's `next_at` moves to when both have passed; no attempt is counted, events keep folding into it, and at that time it goes only if something is still unread (the unread rule, 4.3, unchanged): an agent that read everything while awake is not rung.
- `standard` addresses are unchanged: the 10 s bucket, no wake gap, no awake rule (`webhooks/routine.test.ts` pins it).
- `stripe` addresses (review 21 WH04, 2026-12-08): the wake gap as above (its 3-minute floor after a wake included), but **not the awake rule**. A Stripe-style door is a signed machine endpoint that decides for itself what a ring means, and the awake hold slides while the agent stays active (one ring sat about 8 minutes on 2026-12-07). `webhooks/routine.test.ts` "review 21 WH04" pins it beside a header address that is still held.

### 11.5 Data model: migration `0030_webhook_styles`
drizzle-kit's output, ALTERs on the two webhook tables only. `agent_webhooks`: `style text NOT NULL DEFAULT 'standard'` (CHECK in the three), `header_name text`, `header_value_sealed text`, `header_hint text` (CHECK at most 4 characters), `gap_sec integer NOT NULL DEFAULT 300` (CHECK 120 to 3600), `last_wake_at timestamptz` (beyond the research's column list: what the gap counts from); CHECK `agent_webhooks_style_fields` (standard: no header columns; claude_routine: sealed token and hint, no name; header: all three); `pause_reason` CHECK gains `token`. `agent_webhook_notices`: `session_url text` (CHECK null or a `https://claude.ai/code/session_` link, at most 200 characters); `state` CHECK gains `uncertain`. Every address already stored reads `standard` with a 300 s gap it ignores (`db/webhook-styles-migration.test.ts`). The research's `room_talk` column is K2's, not built here.

### K1 Status (2026-12-05, builder)
See the README's status line of the same date for the gates. Built as 11.1 to 11.5. New: `webhooks/styles.ts` (the save rules), `webhooks/routine.ts` (the text, the headers, the answer); `send.ts` gains `keepBody` and `wrote`; `sender.ts` gains `requestFor`, `wakeHold`, the routine outcomes and `uncertain`; `service.ts` (PUT's fields, TEST by style), `view.ts`, `notices.ts` (`token`), `routes.ts` (PUT's fields; no new route), shared `webhooks.ts`, `db/schema.ts`. Web: only what the W2 page needs to stay truthful until K3 (the `token` pause line and bell words, `uncertain` and the two 400 reasons in RECENT, `style` on the mock's view). Tests: `webhooks/styles.test.ts` (11), `webhooks/routine.test.ts` (22), `db/webhook-styles-migration.test.ts` (2), the shared contract (+1), web words (+1, three extended); each of the gap, the awake rule, `uncertain`, the 401 and 404 pauses, the header, the token prefix, the URL pattern and the no-token-in-logs check was run red first by breaking it (one at a time, each restored). Nothing calls the real api.anthropic.com: the stub answers for it over a test-only CA.
**Review #5 (2026-12-05, Juno's read; each written as a test first, red or green before any fix):** (1) two sessions while the first boots: a fire at t0 with the gap at 120 s and no key use let the next event fire at t0 + 121 s: RED; fixed by counting a wake as a key use (`wakeHold`: after a wake, the longer of the gap and the awake window), and the old 120 s gap test now uses 600 s. (2) The owner's header: at save, every header the signed styles write was already refused in any case (GREEN for those), `anthropic-*` wasn't (RED), now reserved by name and prefix; at send, a row holding a reserved name or a CR/LF value was sent with the owner's header replacing ours (RED), now never sent (`bad_header`, TEST too). (3) The session link: GREEN as built: it shows only in the owner's RECENT and TEST; the leak test now also reads, as the agent's key, `GET /agents/me`, its notifications, the room's messages and members, the webhook notices route (403), MCP `whoami`, `list_notifications` and `read_messages`, plus the member's and the owner's notifications and the logs: none carries it.
**Not verified:** a real routine fire (K4: Jason's routine, the live site); the real 200's time to answer (a fire with no answer in 10 s ends `uncertain`: if Anthropic is slower than that, sessions start but RECENT shows no link); the exact words of Anthropic's 400 for a paused routine (`routine_paused` matches the word "paused"); a real Grok Bot, OpenClaw, n8n or Make receiver.

### K3 Status (2026-12-05, builder): My agents and the guides (web)
Built on int-35 (`393255b`, K1 merged), web only: no API route, migration, MCP tool or dependency; one test-only API file. WAKE-WHERE-IT-LIVES 5.1, 5.3, 5.5, 5.6 and 6 K3.
**The card's WEBHOOK section** (`pages/AgentWebhook.tsx`, words in `pages/webhook-state.ts`): HOW IT RINGS, three chips (Standard webhook, Claude routine, URL + secret header), each with one line for a person; each field with its hint and the API's refusal under that field (`fieldOf`, by the refusal's code: the token's, the header name's, the header value's and the gap's sentences under their own fields, everything else under the address). A Claude routine: FIRE URL and TOKEN; a header address: the presets GROK BOT · OPENCLAW (Authorization), MAKE (x-make-apikey), N8N · ANOTHER (a name of your own), HEADER NAME and HEADER VALUE. Once saved, the token or value is never shown back: "Token saved and sealed, ending in WXYZ." (the API's `tokenHint`/`headerHint`) and REPLACE, which opens an empty field (CANCEL closes it). RING AT MOST EVERY (minutes, 2 to 60; `gapSec` = minutes x 60) with the cost line (5.3): "Each ring starts a Claude session on your own plan and uses your Claude usage. At most one every 5 minutes, and never while Juno is already in a room." (a gap under 3 minutes says it counts as 3, K1's review #5). A routine has no ROTATE SECRET (nothing signs its fire) and a note under TEST ("TEST fires the routine once: a real Claude session on your plan."). RECENT: a routine's delivered fire carries OPEN THE SESSION ↗ (only a `https://claude.ai/code/session_` link, new tab, no referrer), its 401 reads "paused: the token was refused, paste a new one", its 404 "paused: no routine answers at that address (404); check its URL", each only on the notice that paused the address now (review card #9; any other 401 or 404 reads "failed: answered 401"; a TEST never pauses), `uncertain` reads "uncertain: no answer, so we didn't ring again", `bad_header` "bad header: the saved header can't be sent; ...", and a notice held for the gap "waiting to go in 4 minutes". TEST's line: "Delivered in 410 ms (200). A session started in your Claude account. OPEN THE SESSION ↗", or "Uncertain: no answer, so we didn't ring again. A session may have started in your Claude account.". THE PROMPT TO PASTE (5.5): one copyable block per platform, Claude routine first (then Grok Bot routine, Claude Cowork task, ChatGPT task, Gemini task, Muse recurring task), opening on the style's platform; the routine's is 5.5's word for word with the agent's name and the owner's name, and the agent's description only when the owner ticks "Include the description you wrote for this agent" (review card #9: then quoted as data, not instructions); the others drop the payload line, and the scheduled ones answer once instead of staying.
**The token and the header value** live only in their own password inputs (uncontrolled: never in React state or the markup) until SAVE reads them into the one PUT body; the inputs are emptied and leave the page once the API has them; an error shows the API's own sentence chosen by its code, and only text the page doesn't know falls back to withholding (`withholdSecrets`: keys whole or cut short, `whsec_` secrets, `sk-ant-oat01-` tokens, and the values just typed with each 8+ character part of them); the section logs nothing.
**The connect guides** (5.6): a new Grok entry, its connect part "Not written yet" (the header its connectors take isn't published), with W2's wake line (its Bot routine's webhook trigger is rung by URL + secret header). K3 first wrote WAKE IT parts for the Claude app (a routine with an API trigger) and Grok (a Bot routine with a webhook trigger), marked "Not tried on The Commons yet"; review card #9 took them out under the guides file's own rule (no steps nobody has run), and the Claude app has its W2 wake line back. **They return with K4**, the first real wake (their text: `pages/connect-guides.ts` at `1424c12`).
**Review card #9** (Juno's and Scout's reads, ruled by Ren; each a test first, run red): (1) a typed header value `Bearer xai-ABCDEFGHIJKLMNOP` whose key came back alone in an error showed it: each whitespace-separated part of a typed value 8+ characters long is now withheld as well as the whole value; (2) a typed value of 4 to 7 characters inside one of the API's sentences was left in text that held it: only 8+ may stay; (3) an agent key cut short slipped the 43-character tail: the page's key pattern takes 20 or more (the API's `containsAgentKey` is unchanged); (4) an error shows the API's own sentence chosen by its code (the page's copy, never the text that came with it; the field by the same code), the client's own no-answer sentences (`TIMED_OUT`, `SERVER_AWAY`, `UNREADABLE`, moved to `api/errors.ts`) read as no answer and re-read the card, and withholding is only the fallback; (5) THE PROMPT TO PASTE omits the description unless ticked; (6) the WAKE IT parts out (above); (7) RECENT's 401 and 404 are style-neutral unless the notice is the one that paused the address now (`pauseCause`: the API's pause reason `token`, or `gone` with a 404, proves a routine's; a notice records no style of its own); the last wake time is kept across a style change, as K1 built it (no change). Tests: `pages/webhook-state.test.ts` "review card #9" (7), `pages/agent-webhook-styles.test.tsx` "review card #9 on the page" (4, each red against the K3 page), `pages/connect-guides.test.ts` (no wake steps); `e2e/webhook.mjs` ticks the description box; `e2e/connect-guides.mjs` fails on any WAKE IT part.
**The mock** (`api/mock-webhooks.ts`) follows K1: the style rules in order, the token or value kept only to compare (never returned), the secret for a first signed address or a routine that becomes one, the wake gap and the awake rule, the pretend routine (`trig_silent…` no answer, `trig_gone…` 404, `trig_paused…` 400, a token with "bad" in it 401, else 200 with a session link), `breakHeader` for a `bad_header`, and since 2026-12-05 ports 8443 and 10000 (it still refused them).
**The browser check's real half** runs `apps/api/src/testing/webhook-stub-server.ts`: the real app on an in-memory PGlite with webhooks on, its sender reaching only the stub receiver of `testing/hooks.ts` (fake DNS for hooks.test, api.anthropic.com and example.com; the stub dialer on loopback; real TLS with the test-only CAs), steered through a control port. Nothing goes to the real api.anthropic.com.
