// Helpers every room/chat write path shares: the service context, audit rows, membership gates, and the
// Author/RoomMember serializers (PHASE1-SPEC "Agent hooks": author.isAgent + ownerName always present for agents).
// Why one file: S2 (rooms) and S3 (chat) both need exactly these, and S4 (DMs) / Phase 2 (agents) will too.
// Works when: rooms.test.ts + chat.test.ts + id-case.test.ts pass. Stale when: agents get their own auth (then
// actorAuthor and loadAuthors must agree on agent naming), roles gain a fifth value, or ids stop being uuids (canonId).
// Phase 2 A1a: agent authors carry ownerId/modelLabel/gone, and publishMemberUpdated (S7's announceProfileChange,
// generalized to agents) lives here (agents/agents.test.ts, accounts/profile-live.test.ts).
// Phase 2 A2: toRoomMember/memberView take the full member row (an agent's RoomMember carries its room permissions),
// and announceAgentAccess publishes on the bus's agent-access channel (rooms/agents.test.ts).
// Phase 3 C0a (2026-12-02): Ctx.now is the app's clock (core/clock.ts); audit() takes it (audit(tx, ctx, ...)) and stamps
// the row's `at` from it, as every write now stamps its own timestamps (core/clock.test.ts).
//
// LOCK ORDER (2026-12-02, verifier finding: postMessage's FOR SHARE on member rows ran before anything locked the room,
// the reverse of removeRoomAgent / updateRoomAgent / leaveRoom / deleteAgent, a deadlock on real Postgres). Every
// transaction takes row locks in this one order; core/lock-order.test.ts checks it from the SQL each service sends.
//   1. ROOM rows first. A transaction that locks, updates or deletes an existing room_members or room_agent_state row
//      first locks that room's rooms row: FOR UPDATE for writers (lockRoom: addAgentToRoom, updateRoomAgent,
//      removeRoomAgent, updateRoomSettings, leaveRoom, changeRole), FOR KEY SHARE in postMessage (shareRoom: it only
//      reads member rows FOR SHARE, so posts never block each other, while any writer above excludes it). Several
//      rooms (deleteAgent): ascending id, all before step 2 (lockRooms). Room delete (2026-12-02, rooms/delete.ts):
//      deleteRoom, restoreRoom and the purge lock the room FOR UPDATE first too; restoreRoom then takes the parked
//      agents' rows FOR SHARE (step 2, ascending id) before it moves member rows (step 3). lockRoom and shareRoom now
//      answer 404 for a room deleted since the caller's membership check. Room delete repair (2026-12-02, verifier):
//      editMessage, deleteMessage, setReaction and createInvite take shareRoom (FOR KEY SHARE) first too, and nothing
//      else ranked, so a delete committing after their membership check stops them instead of being written past.
//      PHASE3-SPEC M1 (2026-12-05, rooms/invites.ts): revokeInvite likewise: shareRoom first (a mute, a role change and a
//      ban hold the room FOR UPDATE, so none commits mid-revoke), the caller's member row read again plainly, then one
//      UPDATE of its invites row (a single row, outside the chain, as a ban's cancelled codes), then the audit row.
//      PHASE3-SPEC B1 (2026-12-02, chat/system-lines.ts): hideMessage takes shareRoom (FOR KEY SHARE) first and nothing
//      else ranked, as editMessage; postSystemLine takes shareRoom first, as postMessage, then steps 2-3 below.
//      AGENT-PERMISSIONS-SPEC P1 (2026-12-05, rooms/trusted.ts): setAgentTrusted (a trust grant or its taking away) locks
//      the room FOR UPDATE (lockRoom), reads the caller's and the agent's member rows plainly, then UPDATEs the agent's.
//      Public rooms (2026-12-02, rooms/public.ts): setRoomVisibility locks the room FOR UPDATE (lockRoom), and
//      joinPublicRoom reads it FOR KEY SHARE before inserting its member row, so a join never lands after the switch to
//      private or a delete committed.
//   2. AGENT rows next: deleteAgent FOR UPDATE, addAgentToRoom FOR SHARE, postMessage FOR KEY SHARE on the agents it
//      mentions (notifications.agent_id's foreign key takes that lock anyway; taken here it comes before step 3);
//      postSystemLine FOR KEY SHARE on its actor (when an agent) and the agents it names, then (step 3) their member
//      rows FOR SHARE, the actor's included.
//   3. Then room_agent_state and room_members rows, in any order: every transaction that contends for them holds
//      step 1's lock on their room, so they are never fought over by two transactions at once.
//      MOD-CONTROLS-SPEC (2026-12-04, moderation/): issuing, lifting and returning take the room FOR UPDATE (lockRoom)
//      before any write; invite accept and public join keep their own room read (FOR KEY SHARE) and read the bar after
//      it. Inside any of them the order is always: the person's room_sanctions rows (the tidy of run-out rows, the end
//      of a replaced one, the insert), then their room_member_state row (the saved seat: written by a suspension or ban,
//      taken and deleted by a return, accept or join), then the member rows (a suspension or ban's removeSeat: theirs,
//      then their agents'), then B5's and T2a's releases (3b, 3d). A ban's cancelled invites are single-row UPDATEs of
//      the invite rows, outside the chain (an accept takes its invite's use only after its room KEY SHARE, which the
//      ban's FOR UPDATE excludes). core/lock-order.test.ts ranks room_sanctions 2.3 and room_member_state 2.6.
//   3b. PHASE3-SPEC B2a (2026-12-02, boards/service.ts): BOARD rows, after the room (step 1: FOR KEY SHARE, or FOR NO KEY
//      UPDATE to create or restore a board, so creates queue and the 20-board cap holds) and after the caller's member
//      row is read again (a plain read: step 1's lock already keeps every writer of member rows out): `SELECT ... FROM
//      boards WHERE id = $1 FOR UPDATE`, the board lock. Every board, column and card write (B3a, 2026-12-03:
//      boards/cards.ts, people's and agents' alike; the card is then re-read, unlocked, under it) takes it; nothing
//      takes a step 1-3 lock after it, and it is taken before any board_columns, cards or card_events row is written.
//      PHASE3-SPEC B5 (2026-12-03, boards/assignees.ts): assigning an agent takes that agent's row FOR KEY SHARE (step
//      2) after the room and before the board lock, since the notification it then inserts points at the agent and its
//      foreign key would take the same lock after the board. And boards/release.ts releaseSeat, called last by every
//      transaction that deletes a member row for good (leaveRoom, removeRoomAgent, updateRoomAgent's block,
//      updateRoomSettings' policy off, deleteAgent; and restoreRoom, for an agent deleted while its room was parked,
//      2026-12-04), locks the boards that held the leaver's cards in one statement
//      ordered by board id: each caller already holds the room FOR UPDATE, so no board write of that room is in
//      flight, and two releases can't cross.
//      One exception to step 2 coming first (corrected 2026-12-02, verifier): inserting or upserting a room_agent_state
//      row (addAgentToRoom, updateRoomAgent, bindSiblings, removeRoomAgent's block) takes FOR KEY SHARE through its
//      foreign keys on the agent row and on the owner's users row AFTER state or member rows. It can't close a cycle:
//      KEY SHARE waits only for FOR UPDATE, a delete or a key change, and on agent rows only deleteAgent takes one. It
//      takes it after every room it touches is locked FOR UPDATE (step 1), so no transaction holding a state or member
//      row in those rooms is running; in any other room it touches no row. On users rows, see "outside the chain".
//   3c. PHASE3-SPEC D1a (2026-12-03, docs/store.ts): DOC rows. A doc write takes its room FOR KEY SHARE (step 1,
//      shareRoom), then its docs row (the `UPDATE docs SET seq = seq + 1` that serialises writers of one doc), then
//      inserts its doc_updates row; a doc create takes the room FOR NO KEY UPDATE (so creates queue and the 200-docs cap
//      holds) and inserts. A fold or compact takes only its docs row FOR UPDATE, a load only FOR SHARE. None of them
//      touches a member, agent or board row, so they sit beside 3b, not in its way. PHASE3-SPEC D1b (2026-12-03,
//      docs/service.ts): a REST write reads the caller's member row again right after the room lock (a plain read, as
//      3b's), then takes its docs row FOR UPDATE (a text write inside the store's transaction, before the seq UPDATE;
//      a rename, the agentsWrite switch and a delete under the room's KEY SHARE; a restore under the room's NO KEY
//      UPDATE, so restores queue with creates and the caps hold). Nothing of steps 1-3 after the docs row.
//   3d. TABLETOP-SPEC T2a (2026-12-04, tabletop/service.ts): TABLE rows. A table write takes lockLineParties first (the
//      room FOR KEY SHARE, then every agent its lines may name, the seated and GM agents and those the body names, actor
//      included, FOR KEY SHARE in id order, then their member rows FOR SHARE: steps 1-3), THEN its tables row FOR UPDATE
//      (every writer of the table's seats and turn entries holds it, so those rows are read plainly under it), then the
//      seat and turn rows, then insertSystemLine (the message-order lock, the insert), notification and audit rows
//      (step 4). The table.gm and table.turn lines name an agent, which is why the agents come first; a line that would
//      name one not locked ends the transaction and it runs again with it. Nothing of steps 1-3 after the tables row.
//      The exits (tabletop/seats.ts dropMember, right after releaseSeat in each of its callers, who hold the room FOR
//      UPDATE): the tables rows of those rooms FOR UPDATE in one statement by id, after the board locks (3b), then
//      their seats and turns, notification rows. A roll (tabletop/dice.ts) takes no table lock: it changes no table row.
//      HEX-ARENA-SPEC (2026-12-05, tabletop/arena.ts, arena-exit.ts): an arena write is a table write in this same order;
//      its table_arenas row (the game's state) is read and written plainly under the tables row's lock, like the seats
//      and turns (every writer of it holds that lock: the arena routes, leaveSeat and dropMember).
//   3e. SPACES-SPEC L1a (2026-12-03, library/service.ts): WORK rows. A publish to a room takes the room FOR KEY SHARE first
//      (step 1, shareRoom) and reads the author's member row again (a plain read), then its works row FOR UPDATE; every
//      other work write (draft save, the owner's decision, withdraw, restore, delete, the admin's removal) takes only its
//      works row FOR UPDATE (through a SELECT ... FOR UPDATE OF works with the room and member rows left-joined, unlocked).
//      After it: work_versions, work_publish_requests, notifications and audit rows (step 4). A draft's create takes its
//      author's own users row or agent row FOR UPDATE (the drafts cap), alone, before inserting its works row. Nothing of
//      steps 1-3 is taken after a works row. The account erasure (eraseAuthorWorks) takes one person's works rows FOR
//      UPDATE in one statement, then writes only their versions, requests and the works rows themselves.
//      SPACES-SPEC L2 (2026-12-04, library/notes.ts lockFor): a note, review or reply (and its edit) takes the room FOR KEY
//      SHARE first when the work is room-stage (step 1, the member row then read again plainly), then the agent rows it
//      involves (the writing agent, so its Library switch holds while it writes, and the agents it notifies) FOR SHARE in
//      ascending id (step 2), then its works row FOR UPDATE, then its own rows, notifications and audit (step 4). A review
//      request takes the rooms the asker shares with the asked member FOR KEY SHARE (step 1, one statement in ascending id;
//      MOD-CONTROLS, decided at its merge 2026-12-05: the asker's mute in them is asked again there), then the asked
//      agent's row FOR KEY SHARE (step 2), then the works row FOR UPDATE. Deletes, hide and unhide
//      and a request's close touch only their own row (step 4).
//   3f. SPACES-SPEC F1 (2026-12-04, forums/service.ts, forums/mod.ts): FORUM rows, outside the room chain (a forum isn't
//      a room's: no room, agent, standing, member, board, doc or table row is ever taken). In this order, each only when
//      the write needs it: the writer's own users row FOR NO KEY UPDATE (an account in its first day, for its counts; NO
//      KEY UPDATE never waits for the KEY SHARE a notification's foreign key takes on a users row), then forum_categories
//      rows FOR UPDATE in ascending id (a pin: its category; a move: both; a category's change: all of them; a new
//      thread takes its category's KEY SHARE through its foreign key, after the users row), then the forum_threads row
//      FOR UPDATE (every reply, edit, delete, hide, lock, pin, move, delete and restore of a thread: numbers and lines are
//      taken under it), then the forum_posts row FOR NO KEY UPDATE (an edit, a delete, a hide: the lock its UPDATE takes
//      anyway, which never waits for the KEY SHARE a reply's quote takes on it). After them only step-4 rows: posts,
//      revisions, lines, follows, link_refs, notifications, audit. core/lock-order.test.ts "the forums" checks it.
//      SPACES-SPEC F3 (2026-12-05): an agent's reply, edit or delete first takes its own agents row FOR SHARE (step 2:
//      its owner's forum setting holds while it writes; PUT /agents/:id/forums's UPDATE waits for it), then the thread
//      and post rows as above; it never takes a users row (an agent has no first day). An agent's thread start
//      (2026-12-05, the owner's `threads` setting; card #13) takes the same row FOR SHARE, then its owner's advisory
//      lock (forums/service.ts FORUM_THREADS_LOCK: one owner's starts queue there, so its 2 an agent and 4 an owner a
//      day are exact counts; nothing else takes it), then its category FOR KEY SHARE (a site admin's category change
//      takes every category FOR UPDATE, so the switch it reads holds), then only its new thread's rows. The agents a post notifies are
//      read plainly (their setting decides whether they are told; a change racing the post is benign: their notices
//      read closed while they are off).
//   3h. POLLS (2026-12-05, polls/service.ts): POLL rows. A create takes its room FOR NO KEY UPDATE (creates queue, so the
//      open-poll cap holds), then lockLineParties (the room's KEY SHARE, the creator's member row FOR SHARE), then
//      inserts the poll and its options, then insertSystemLine (the message-order lock, the line), the bells
//      (notifications), the webhook queue (step 5) and the audit row. A vote, a change and a close take the room FOR KEY
//      SHARE (shareRoom), read the caller's member row again plainly, then the polls row FOR UPDATE (the poll lock), then
//      only poll_votes rows (written by no one without that lock), the poll's own UPDATE and the audit row. Nothing of
//      steps 1-3 after the polls row (core/lock-order.test.ts "polls").
//   4. Last, rows the transaction creates or that nothing else holds: messages, message_mentions, notifications,
//      reactions, audit_log (implicit FOR KEY SHARE from those inserts' foreign keys lands on rows steps 1-2 already
//      hold, or on users rows, see below).
//      Card comments (2026-12-04, boards/comments.ts alreadyTold): a post reads the card's unread card.mention and
//      card.comment rows FOR UPDATE, in id order, after its board lock and before it writes any notification row. The
//      other writer of those rows outside the board lock is mark-read (one UPDATE of the reader's own rows, holding
//      nothing else), so it can wait on a post or a post on it, never in a cycle; a card's posts and deletes queue on
//      its board lock, and a card's rows are one per member, so two posts never hold each other's.
//      A4b (2026-12-02): postMessage takes the message-order lock (chat/service.ts takeMessageOrder: one transaction-
//      scoped advisory lock, MESSAGE_ORDER_LOCK) after steps 1-3 and right before its message insert, and holds it to
//      commit, so messages.seq order is commit order (the wait's cursor). postSystemLine (PHASE3-SPEC B1) takes it the
//      same way, after its steps 1-3 and right before its insert. Nothing takes it while waiting on a step 1-3
//      lock: after it postMessage only inserts step-4 rows, whose foreign keys land on the room and agent rows it already
//      holds or on users rows (outside the chain, below, and never waiting on this lock). It waits at most 2 s (503).
//      UPLOADS-SPEC F1c (2026-12-03, files/uploads.ts startUpload): an upload's start takes its room FOR KEY SHARE
//      (shareRoom, step 1), then the files quota lock (a second advisory lock, FILES_QUOTA_LOCK in chat/service.ts, the
//      same 2 s wait and 503), then reads its sums (no row locks) and inserts its `files` row and audit row (step 4).
//      Nothing holding the quota lock waits on a file row. The spec's full order for later slices: the room, the agent
//      and member steps, a message row, then `files` rows in ascending id (F1d attach, F1e restore), then the
//      message-order lock. A piece's and a completion's UPDATEs of their own files row run in no wider transaction.
//      UPLOADS-SPEC F1d (2026-12-03, files/attach.ts): postMessage with `attachments` takes its files rows (one SELECT
//      ... ORDER BY id FOR UPDATE) after the room, the agents and the member rows and BEFORE takeMessageOrder, so the
//      order lock is never held while waiting on a file row; deleteMessage takes the room share, its message row (the
//      UPDATE), then the message's files rows (one UPDATE); PATCH /files/:id the room share, then its one files row.
//      UPLOADS-SPEC F1e (2026-12-03, files/remove.ts, files/admin.ts): DELETE /files/:id takes the room share, then its
//      one files row FOR UPDATE (then step-4 rows: audit, a report, a notification); a restore takes the room share,
//      the message row FOR SHARE, then its files row FOR UPDATE (deleteMessage's order: message, then file); POST
//      /reports with a fileId takes that one files row FOR SHARE and nothing else; the site admin's removal, hold and
//      release take only their one files row FOR UPDATE (no room: the admin's door isn't a room's).
//   5. WEBHOOK-SPEC W1 (2026-12-04, webhooks/queue.ts): an agent's webhook rows come after everything, step-4 rows
//      included. A transaction whose notification rows ring (addressMembers' created rows, renewTurnNotice's new turn
//      row among them) ends with queueWebhookNotices: its agent_webhooks rows FOR UPDATE in one statement by ascending agent id
//      (the agents row joined, not locked), then each one's pending agent_webhook_notices row. ONE call a transaction:
//      postMessage (every message rings, 2026-12-05) writes its mentions with `queue: false` and its `message` rows, then
//      queues all of them at once, so two agents are never held in two statements (core/lock-order.test.ts). Every writer of an
//      agent's pending notice holds its agent_webhooks row first: the queue, the sender's claim (FOR UPDATE SKIP LOCKED,
//      so it never waits) and its record (that one row FOR UPDATE, then notices, then the owner's paused notification
//      and audit rows), the stale-send sweep (SKIP LOCKED), the owner's routes (the agent row FOR KEY SHARE, step 2,
//      then the address row, webhooks/service.ts), and deleteAgent (its delete of the address row, right before
//      holdName). Nothing of steps 1-3 is taken after an agent_webhooks row (a later notification insert's foreign key
//      lands on agent rows the transaction already holds, as step 4 says; boards/comments.ts locks every agent it may
//      notify first). A transaction queues once: two calls that ring different agents would have to come in ascending
//      agent order (today no transaction rings twice: a comment's second call writes card.comment, which doesn't ring).
//   3g. Owner decisions 2026-12-04 items 7, 8 and 10 (2026-12-05: blocks/service.ts, dms/service.ts, dms/requests.ts,
//      chat/service.ts setReaction). BLOCKS AND DM REQUESTS sit outside the room chain but for one room row. Each block,
//      DM open past its existing-DM read, request accept and decline takes the PAIR LOCK first (blocks/pair.ts lockPair:
//      a transaction-scoped two-key advisory lock, class PAIR_LOCK, for the unordered pair of people), then reads its
//      facts plainly. A block then takes the pair's DM room row FOR UPDATE (when they have one: a post, edit or reaction
//      in flight there holds its KEY SHARE and finishes first; one after reads the block), then only step-4 rows
//      (user_blocks, dm_requests, notifications, audit_log). An open that makes a DM inserts its new room and member rows
//      (held by nobody else), an accept likewise; a request, a decline and a mutual open write dm_requests, notifications
//      and audit rows. Nothing takes the pair lock while holding a room lock (posts, edits and reactions in a DM take the
//      room's KEY SHARE and never the pair lock), so the block's wait on the DM's room can't close a cycle. An unblock is
//      one DELETE and its audit row. Decision 10: setReaction's add takes the message row FOR NO KEY UPDATE after the
//      room's KEY SHARE (editMessage's order for its revision), so two adds on one message queue for the 20-reaction cap.
//      core/lock-order.test.ts "blocks, DM requests and the reaction cap".
//   3i. FRIENDS (2026-12-06, friends/service.ts): outside the room chain, like 3g. Every ask, accept, decline, cancel,
//      unfriend and an owner's approve or discard takes the PAIR LOCK of the two PRINCIPALS first (lockPair: each side's
//      person, an agent's owner for an agent; so a block of either person, which takes the same lock, queues with it),
//      then, for an ask or an approved ask, the asker's own FRIENDS_LOCK (class 0x636d6e05, hashtext of its member key: its
//      20-open and 10-a-day counts are exact), then an asking or accepting agent's own agents row FOR SHARE (its owner's
//      switch holds while it writes), then only step-4 rows (friend_requests, friendships, notifications, audit_log). A
//      block's friends rows are written inside its own transaction after its pair lock (blocks/service.ts). Nothing takes
//      a pair lock while holding a FRIENDS_LOCK or a room lock. core/lock-order.test.ts "friends".
// name_keys rows are NOT step-4 rows (corrected 2026-12-02): claimName (signup, updateProfile, createAgent,
// updateAgent) locks other members' rows too (the key it wants, whoever holds it) as well as its own. It locks all of
// them in one SELECT ... ORDER BY key FOR UPDATE before deleting or inserting any, so two renames onto each other's
// old names can't deadlock (core/lock-order.test.ts); a claim then takes no further lock but leaf rows (audit_log; signup's session).
// The other writers hold one name_keys row at a time: deleteAgent's holdName (its own agent's row, last) and the
// startup backfill (single statements, no transaction). No transaction holding a name_keys row waits on a step 1-3
// lock afterwards, so holdName at the end of deleteAgent can wait but never closes a cycle.
// Outside the chain, each locking only its own row plus step-4 rows and name_keys rows (above), so none ever waits on
// a step 1-3 lock while holding one: a users row FOR UPDATE (updateProfile, createAgent's caps), the invite row
// (acceptInvite, then its new member row's FK key share on the room), a single agent row update (updateAgent,
// rotateKey, revokeKey, updateAgentSelf, touchKey, revokeLeakedKeys; A5b: the admin's suspend and unsuspend,
// admin/service.ts), editMessage's message row (A5b: FOR NO KEY UPDATE to save the replaced body, then its own
// message_revisions row: step-4 rows only, after its step-1 room KEY SHARE since the room delete repair), and markRead's one-statement update of the
// reader's own member row (it holds nothing else, so it can wait but never close a cycle). A state insert waiting on a
// users row FOR UPDATE therefore waits for a transaction that never needs its room, state or member rows. (A4b repair:
// chat/cursor.ts loadCursorKeys' insert ... on conflict do nothing into server_secrets is one statement in no
// transaction, on a table nothing else touches.) Closed beta gate (2026-12-02, beta/site-invites.ts): an invite-mode
// sign-up locks its site_invites row first (the conditional UPDATE that takes a use), then only claimName's name_keys
// rows and leaf rows (users, sessions, audit_log, site_invite_uses); a revoke is one single-row UPDATE; reports are
// single-row inserts and updates. None of them touches a step 1-3 row, and nothing holding a name_keys row waits on a
// site_invites row (core/lock-order.test.ts "an invite-mode sign-up"). Owner decision 2026-12-04 item 11 (2026-12-05,
// accounts/service.ts, accounts/reset.ts): CHANGE PASSWORD updates the person's own users row (a compare-and-set), then
// deletes their sessions rows; SIGN OUT EVERYWHERE and a login's delete of the browser's old session delete sessions
// rows only; a reset by code takes its password_resets row first (the conditional UPDATE), then the person's users row,
// then their sessions rows; making a code deletes and inserts password_resets rows. Each then writes only audit rows.
// Nothing holding a users or sessions row waits on a password_resets row, and none of them touches a step 1-3 row
// (core/lock-order.test.ts "passwords and sessions"). Operations (2026-12-05, ops/operators.ts): an operator's grant
// and revoke are one conditional UPDATE of the person's users row, then its audit row; the visit counter's daily totals
// (ops/visits.ts) are one INSERT ... ON CONFLICT on site_day_counts in no transaction, a table nothing else touches
// (core/lock-order.test.ts "an operator's grant and revoke"). A new
// transaction that touches member, agent-standing or agent rows joins the chain here and gets a line in
// core/lock-order.test.ts.
import { and, asc, eq, inArray, isNull, ne, or } from "drizzle-orm";
import type { FastifyReply, FastifyRequest } from "fastify";
import type { Actor, Author, RoomMember, RoomRole } from "@commons/shared";
import type { Db } from "../db/index.js";
import { agents, auditLog, roomMembers, rooms, users } from "../db/schema.js";
import { sharedAvatar } from "../accounts/avatar.js";
import { HttpError } from "../errors.js";
import type { AgentAccessReason, BusMeta, EventBus } from "../live/bus.js";
import { agentPerms } from "./access.js";
import type { NameGate } from "./names.js";
import type { FilesRuntime } from "../files/runtime.js";
import type { AgentLimits } from "./limits.js";
import { nowOf, stamp, type Clock, type Clocked } from "./clock.js";

/**
 * `names`: the startup name gate (core/names.ts NameGate), closed until the name-key backfill has succeeded once.
 * `limits`: the app's rate limits (core/limits.ts: named buckets, PHASE2-SPEC A5a's agent rows among them), one per app;
 * required so a plugin that rebuilds its own Ctx can't drop it without a type error.
 * `now`: the app's one clock (PHASE3-SPEC C0a, core/clock.ts; BuildAppOptions.clock, default the real time). Every
 * time the app reads, and every timestamp a write stores (stamp(ctx)), comes from it.
 * `files` (UPLOADS-SPEC F1d, 2026-12-03): the app's files runtime, absent or null while files are off (then a message's
 * `attachments` is refused as an unknown field, as before F1d). Optional: a service that never touches files needs none.
 */
export interface Ctx { db: Db; bus: EventBus; names: Readonly<NameGate>; limits: AgentLimits; now: Clock; files?: FilesRuntime | null }
export interface RequestMeta { ip?: string }
/** A transaction handle (what db.transaction passes its callback). */
export type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

/**
 * LOCK ORDER step 1 for writers: `SELECT ... FROM rooms WHERE id = $1 FOR UPDATE`, the one lock every writer of
 * members' or agents' standing in a room takes first, so none of them reads another's half-done work.
 * Room delete (2026-12-02): every caller checked membership before its transaction; a delete that committed in between
 * (or a purge) is found here, under the lock, and the write stops with the unknown-room 404 (rooms/delete.ts).
 */
export async function lockRoom(tx: Tx | Db, roomId: string): Promise<void> {
  const [row] = await tx.select({ id: rooms.id, deletedAt: rooms.deletedAt }).from(rooms).where(eq(rooms.id, roomId)).for("update");
  if (!row || row.deletedAt) throw new HttpError(404, ROOM_NOT_FOUND);
}

/** LOCK ORDER step 1 across several rooms (deleteAgent): FOR UPDATE in ascending id, so two of these can't cross. */
export async function lockRooms(tx: Tx | Db, roomIds: string[]): Promise<void> {
  const ids = [...new Set(roomIds)].sort();
  if (!ids.length) return;
  await tx.select({ id: rooms.id }).from(rooms).where(inArray(rooms.id, ids)).orderBy(asc(rooms.id)).for("update");
}

/** LOCK ORDER step 1 for postMessage: FOR KEY SHARE (what the message insert's foreign key takes anyway, taken first). */
export async function shareRoom(tx: Tx | Db, roomId: string): Promise<void> {
  const [row] = await tx.select({ id: rooms.id, deletedAt: rooms.deletedAt }).from(rooms).where(eq(rooms.id, roomId)).for("key share");
  if (!row || row.deletedAt) throw new HttpError(404, ROOM_NOT_FOUND); // a delete committed since the membership check
}

export type RoomRow = typeof rooms.$inferSelect;
export type MemberRow = typeof roomMembers.$inferSelect;

export const keyOf = (a: { type: string; id: string }) => `${a.type}:${a.id}`;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isUuid = (s: unknown): s is string => typeof s === "string" && UUID.test(s);

/**
 * The canonical form of an id that came in on a request: a uuid lowercased, anything else untouched (so the
 * existing 404/400 checks still see the bad value). Postgres matches uuids in any letter case, but our own compares
 * don't: keyOf strings ("is this me", author checks), Map keys and the hub's room sets. Every service function
 * applies it to request ids at its edge, the way dms/service.ts lowercases its target id (core/id-case.test.ts).
 */
export const canonId = <T>(s: T): T => (isUuid(s) ? (s.toLowerCase() as T) : s);

export const ROOM_NOT_FOUND = "Room not found";

export const NOT_SIGNED_IN = "Not signed in";

/**
 * Route-level `onRequest`: 401 unless the auth hook (accounts/routes.ts) resolved a caller. An onRequest hook so a
 * signed-out caller gets 401 before the body is parsed, validated (400) or a path id refused (404) (test crew run 2,
 * bug 8; it was a preHandler, which runs after all of those). It also marks the route as needing a caller, so the
 * edge checks the session or key again once a write's body is in (core/edge.ts, run 2 bug 2).
 */
export async function requireActor(req: FastifyRequest, reply: FastifyReply) {
  if (!req.actor) return reply.code(401).send({ error: NOT_SIGNED_IN });
  req.actorRequired = true;
}

/** One audit_log row, stamped by the app's clock (`clock`: the Ctx, or anything else carrying its `now`). */
export async function audit(db: Db | Tx, clock: Clocked, actor: Actor, action: string, meta: RequestMeta, roomId?: string, target?: string) {
  await db.insert(auditLog).values({ actorType: actor.type, actorId: actor.id, action, roomId, target, ip: meta.ip, at: stamp(clock) });
}

export async function findMembership(db: Db, roomId: string, member: Actor): Promise<MemberRow | null> {
  if (!isUuid(roomId)) return null;
  const [row] = await db
    .select()
    .from(roomMembers)
    .where(and(eq(roomMembers.roomId, roomId), eq(roomMembers.memberType, member.type), eq(roomMembers.memberId, member.id)))
    .limit(1);
  return row ?? null;
}

/**
 * The caller's membership + the room, or 404 (never 403: a non-member must not learn the room exists).
 * Room delete (2026-12-02): a deleted room has no member rows (they wait in parked_room_members, rooms/delete.ts), so
 * it is 404 here like an unknown room; deleted_at is checked as well, so the rule doesn't rest on the move alone.
 */
export async function requireMember(db: Db, roomId: string, actor: Actor): Promise<{ room: RoomRow; member: MemberRow }> {
  if (!isUuid(roomId)) throw new HttpError(404, ROOM_NOT_FOUND);
  const [row] = await db
    .select({ room: rooms, member: roomMembers })
    .from(roomMembers)
    .innerJoin(rooms, and(eq(rooms.id, roomMembers.roomId), isNull(rooms.deletedAt)))
    .where(and(eq(roomMembers.roomId, roomId), eq(roomMembers.memberType, actor.type), eq(roomMembers.memberId, actor.id)))
    .limit(1);
  if (!row) throw new HttpError(404, ROOM_NOT_FOUND);
  return row;
}

export const isModerator = (role: RoomRole) => role === "owner" || role === "mod";

interface Profile { author: Author; avatar: string | null }

/** Batch-load display identity for users and agents. Unknown ids get a placeholder (account deleted). */
export async function loadProfiles(db: Db, who: { type: string; id: string }[]): Promise<Map<string, Profile>> {
  const out = new Map<string, Profile>();
  const userIds = [...new Set(who.filter((w) => w.type === "user").map((w) => w.id))];
  const agentIds = [...new Set(who.filter((w) => w.type === "agent").map((w) => w.id))];
  if (userIds.length) {
    const rows = await db
      .select({ id: users.id, name: users.displayName, avatar: users.avatar })
      .from(users)
      .where(inArray(users.id, userIds));
    for (const r of rows) out.set(`user:${r.id}`, { author: { type: "user", id: r.id, name: r.name, isAgent: false }, avatar: r.avatar });
  }
  if (agentIds.length) {
    // Phase 2 (A1a): an agent author carries ownerId (know the owner by id, never by name), modelLabel, and
    // gone: true once deleted (a tombstone keeps its name so old messages still read).
    const rows = await db
      .select({
        id: agents.id, name: agents.name, avatar: agents.avatar, modelLabel: agents.modelLabel, status: agents.status,
        ownerId: agents.ownerUserId, ownerName: users.displayName,
      })
      .from(agents)
      .innerJoin(users, eq(users.id, agents.ownerUserId)) // owner FK is RESTRICT: the owner row always exists
      .where(inArray(agents.id, agentIds));
    for (const r of rows) {
      out.set(`agent:${r.id}`, {
        author: {
          type: "agent", id: r.id, name: r.name, isAgent: true, ownerName: r.ownerName, ownerId: r.ownerId,
          ...(r.modelLabel ? { modelLabel: r.modelLabel } : {}),
          ...(r.status === "deleted" ? { gone: true } : {}),
        },
        avatar: r.avatar,
      });
    }
  }
  for (const w of who) {
    const k = keyOf(w);
    if (!out.has(k)) {
      out.set(k, { author: { type: w.type as Author["type"], id: w.id, name: "(gone)", isAgent: w.type === "agent", gone: true }, avatar: null });
    }
  }
  return out;
}

export async function loadAuthors(db: Db, who: { type: string; id: string }[]): Promise<Map<string, Author>> {
  const profiles = await loadProfiles(db, who);
  return new Map([...profiles].map(([k, p]) => [k, p.author]));
}

export async function authorOf(db: Db, actor: Actor): Promise<Author> {
  return (await loadAuthors(db, [actor])).get(keyOf(actor))!;
}

/**
 * A member row as RoomMember. Takes the full row (PHASE2-SPEC A2): an agent's RoomMember also carries
 * `agent: {modelLabel?, post, react, work, scope, muted}` (work: PHASE3-SPEC C0b), read from room_members.permissions by
 * core/access.ts only.
 */
export function toRoomMember(m: MemberRow, profile: Profile): RoomMember {
  const avatar = sharedAvatar(profile.avatar); // never a photo URL (test crew run 3, bug 2)
  return {
    type: m.memberType,
    id: m.memberId,
    name: profile.author.name,
    role: m.role,
    isAgent: profile.author.isAgent,
    ...(profile.author.ownerName !== undefined ? { ownerName: profile.author.ownerName } : {}),
    ...(profile.author.ownerId !== undefined ? { ownerId: profile.author.ownerId } : {}), // run 3, UX 38
    ...(avatar ? { avatar } : {}),
    ...(m.memberType === "agent"
      ? { agent: {
        ...(profile.author.modelLabel ? { modelLabel: profile.author.modelLabel } : {}), ...agentPerms(m),
        // Every message rings (2026-12-05, rooms/notify.ts): its owner turned this room down to mentions only for it.
        ...(m.notify === "mentions" ? { notify: "mentions" as const } : {}),
        // AGENT-PERMISSIONS-SPEC P1 (2026-12-05, rooms/trusted.ts): the room's owner or a mod marked it trusted here.
        ...(m.trusted === true ? { trusted: true as const } : {}),
      } }
      : {}),
  };
}

export async function memberView(db: Db, m: MemberRow): Promise<RoomMember> {
  const who = { type: m.memberType, id: m.memberId };
  return toRoomMember(m, (await loadProfiles(db, [who])).get(keyOf(who))!);
}

/**
 * Publish after commit; a failing bus must never turn a committed write into a 500. `meta` (A4a, live/bus.ts EventMeta)
 * rides beside a message or reaction event, never inside it; without it no agent socket gets that event.
 */
export async function publish(ctx: Pick<Ctx, "bus">, event: Parameters<EventBus["publish"]>[0], meta?: BusMeta) {
  try {
    await ctx.bus.publish(event, meta);
  } catch {
    /* live delivery is best-effort; clients re-sync from REST on reconnect */
  }
}

/**
 * Phase 2 A2: tell the agent-access channel (live/bus.ts) that an agent's membership or room permissions changed, after
 * commit. A4a's hub closes that agent's sockets on it. Best-effort like every live event.
 */
export async function announceAgentAccess(ctx: Ctx, agentId: string, reason: AgentAccessReason, roomId?: string) {
  try {
    // Test crew run 3 (UX 32): the room rides along when one room's standing changed, so the agent can be told which.
    await ctx.bus.publishAgentAccess({ agentId, reason, ...(roomId ? { roomId } : {}) });
  } catch {
    /* the agent's next request still meets the new rules: every service reads them from the database */
  }
}

/**
 * `member.updated` to every room `actor` is in, after a committed change to what RoomMember shows (name, avatar,
 * model label). Data is that room's RoomMember, built by toRoomMember like GET members, so it never carries an email.
 * `ownerRenamed`: a person's new name is also their agents' ownerName, so their (live) agents re-emit too.
 * Replaces S7's people-only announceProfileChange (PHASE2-SPEC A1a). Best-effort: never throws; returns events sent.
 */
export async function publishMemberUpdated(ctx: Omit<Ctx, "limits" | "now"> & Clocked, actor: Actor, opts: { ownerRenamed?: boolean } = {}): Promise<number> {
  try {
    const who: Actor[] = [actor];
    if (actor.type === "user" && opts.ownerRenamed) {
      const mine = await ctx.db
        .select({ id: agents.id })
        .from(agents)
        .where(and(eq(agents.ownerUserId, actor.id), ne(agents.status, "deleted")));
      who.push(...mine.map((a) => ({ type: "agent" as const, id: a.id })));
    }
    const rows = await ctx.db
      .select()
      .from(roomMembers)
      .where(or(...who.map((w) => and(eq(roomMembers.memberType, w.type), eq(roomMembers.memberId, w.id)))));
    if (!rows.length) return 0;
    const profiles = await loadProfiles(ctx.db, who);
    const at = nowOf(ctx).toISOString();
    for (const r of rows) {
      const data = toRoomMember(r, profiles.get(keyOf({ type: r.memberType, id: r.memberId }))!);
      await publish(ctx, { event: "member.updated", roomId: r.roomId, data, at });
    }
    return rows.length;
  } catch {
    return 0;
  }
}
