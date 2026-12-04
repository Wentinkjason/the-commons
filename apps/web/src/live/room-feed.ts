// What: the open room's message feed as a plain state machine (no React, no DOM): the first page, live events, my
// posts, my reactions, scrolling up for older pages, and catching up after the websocket was down. RoomView.tsx
// creates one per open room and only renders `state` and keeps the scroll; room-feed.walk.test.ts drives this exact
// code against an in-memory server, so what is tested is what the component runs.
// Why (repair 2026-12-01, review round 3): rounds 1 and 2 guessed "did the reconnect page reach the feed" from a
// snapshot of ids taken when the socket dropped. Verifiers broke each version (a room opened during an outage, a drop
// while the catch-up was in flight, a half-open socket, my own REST post, a first page read late, a loadOlder racing
// a restart, retries that ran out). This version tracks contiguity explicitly instead of guessing it.
//
// THE RULE. The feed is oldest-first. Some of its messages are ANCHORED: they came from a server read known to be
// contiguous with the other anchored ones, so the feed holds every server message between the oldest and the newest
// anchored one, and nothing older than the oldest except via "scroll up" (hasMore).
//   - A newest-page read (the first page or a catch-up) JOINS the feed only if it contains an anchored message
//     (two contiguous ranges that overlap are one contiguous range). Otherwise it RESTARTS the feed: the page plus
//     what arrived after it, everything older dropped, hasMore = the page's. The first page always restarts.
//   - An older page (scroll up) is contiguous with the message it paged before; it is dropped if the feed no longer
//     starts at that message (a restart landed while it was in flight).
//   - A live message.created is anchored only while the feed is CLEAN (below). My own post over REST is never
//     anchored when it lands (a REST answer proves nothing about the socket: it also works while the socket is
//     half-open); its live echo anchors it like any live message.
//   - CLEAN means: a newest-page read was sent while the socket was live for this room (subscription acknowledged by
//     the server, LiveSocket.isLiveFor) and applied with no drop since it was sent. Everything posted after that read
//     then reaches me live, in order, so live arrivals of that socket session (epoch) are contiguous with it. A drop
//     (the room stops being live) ends CLEAN; so does opening the room while the socket is down (it starts unclean).
//   - Every time the room becomes live again a new newest-page read starts (an older one in flight is superseded).
//     A failed read retries after 1, 2, 4, 8, 15 s, then every 30 s, while the room is open; only a 4xx (not a
//     member any more, the room is gone) stops it.
//   - The read marker only moves to the newest ANCHORED message, so it never passes a hole the person can't scroll to.
// Edits, deletes and reactions: a page never undoes a newer live event (messages.ts reconcile; `stamp` says which
// reactions are newer than a page), and an event about a message not in the feed yet, received while a page is in
// flight, is replayed on that message when the page brings it in (`pending`).
// How to tell it works: room-feed.walk.test.ts (seeded random walks, 0 broken) and room-feed.test.ts pass; in a
// browser, kill the API for a few seconds while someone else posts and edits, bring it back, and the open room shows
// the new messages and edits without a reload (or, after more than a page, "scroll up for older" fills the rest).
// Stale when: the feed stops being oldest-first with newest-first pages (spec S3), the hub stops acknowledging a
// subscribe with {op:"subscribed"} before it sends that room's events, messages gain a hard delete, or LiveSocket starts
// replaying missed events itself (then the catch-up is redundant).
// PHASE3-SPEC B1 (2026-12-02): "client-only" means a line this feed DREW (join, leave, public/private:
// live/system-lines.ts isClientLine). A STORED system line, hidden or not, is a server message like any chat message: it
// anchors, may be the read marker and the "scroll up" cursor (live/room-feed.stored.test.ts).
// UPLOADS-SPEC F1g (2026-12-03): file.removed, file.restored and file.updated swap one picture of a message (replayed on
// a message a page in flight brings, like an edit), and setFile puts my own removal's stub (with its undo), a restore's
// answer or a description's answer in its place.
import {
  isRemovedFile, type FileRemovedEvent, type FileRestoredEvent, type FileUpdatedEvent, type FileView, type MentionRef, type MessagePage,
  type MessageView, type Reaction, type RoomMember, type RoomUpdatedEvent,
} from "@commons/shared";
import { visibilityLine } from "./public-rooms";
import type { CommonsApi, LiveEvent } from "../api/client";
import { ApiRequestError } from "../api/errors";
import { applyEdit, applyFile, applyReactions, before, foldPage, insertSorted } from "./messages";
import { isClientLine } from "./system-lines";

export interface FeedState {
  /** Oldest-first; join/leave lines (client-only, drawn: isClientLine) and B1's stored lines included. */
  messages: MessageView[];
  /** Older messages exist above the feed ("scroll up for older"). */
  hasMore: boolean;
  /** No newest-page read has been applied yet. */
  loading: boolean;
  loadingOlder: boolean;
}

/** Why the state changed, so RoomView can keep the scroll: "first"/"restart"/"mine" go to the bottom, "older" keeps the place. */
export type FeedChange = "first" | "restart" | "catchup" | "live" | "mine" | "older" | "update";

export type RoomFeedApi = Pick<
  CommonsApi,
  "listMessages" | "postMessage" | "addReaction" | "removeReaction" | "subscribe" | "isLiveFor" | "onLiveChange"
> & Partial<Pick<CommonsApi, "editMessage" | "deleteMessage" | "rollDice">>; // run 3: edit and delete; T1b: rolls

/** Waits between failed newest-page reads; the last one repeats while the room is open. */
export const CATCHUP_RETRY_DELAYS = [1000, 2000, 4000, 8000, 15_000, 30_000];

export interface RoomFeed {
  readonly state: FeedState;
  /** Scroll up: fetch the page before the oldest message. */
  loadOlder(): Promise<void>;
  /**
   * Post over REST; rejects like api.postMessage (the composer shows the error). `mentions` are the composer's picks
   * (PHASE2-SPEC "A3 mentions by id": the only way to mention an agent); sent only when there are any.
   */
  send(body: string, replyTo?: string, mentions?: MentionRef[], attachments?: string[]): Promise<void>; // F1f part 2: attachments
  /**
   * TABLETOP-SPEC T1b: the composer's `/roll` and dice sheet. The server rolls; its `dice.rolled` line joins the feed
   * like my own post (the live echo may beat it; one copy is kept). Rejects like api.rollDice (the API's sentence).
   */
  roll(dice: string): Promise<void>;
  toggleReaction(m: MessageView, emoji: string): Promise<void>;
  /**
   * Test crew run 3 (UX 1): my edit of my own message. The answer is applied like a live message.edited (an older edit
   * never wins, a delete sticks); rejects like api.editMessage (the edit box shows the error).
   */
  edit(m: MessageView, body: string): Promise<void>;
  /** Test crew run 3 (UX 1): delete a message (mine, or anyone's as the room's owner or a mod; the API decides). */
  remove(m: MessageView): Promise<void>;
  /** UPLOADS-SPEC F1g: one picture of a message replaced by an answer I got (my removal's stub, a restore, a description). */
  setFile(messageId: string, file: FileView): void;
  stop(): void;
}

interface HeadRead { seq: number; epoch: number; live: boolean }
type Update = { seq: number; f: (m: MessageView) => MessageView };

/** A 4xx other than timeout / rate limit: asking again won't help (not a member any more, the room is gone). */
function hopeless(e: unknown): boolean {
  return e instanceof ApiRequestError && e.status >= 400 && e.status < 500 && e.status !== 408 && e.status !== 429;
}

export function openRoomFeed(opts: {
  api: RoomFeedApi;
  roomId: string;
  meId: string;
  limit: number;
  onChange: (state: FeedState, why: FeedChange) => void;
  /** Move the read marker (never past a message the person can't reach). */
  onRead: (messageId: string) => void;
  /** Whether the page is on screen (live arrivals only count as read then). */
  visible: () => boolean;
}): RoomFeed {
  const { api, roomId, limit } = opts;
  let state: FeedState = { messages: [], hasMore: false, loading: true, loadingOlder: false };
  let stopped = false;
  /** Logical clock: every request sent and every event received takes the next tick. */
  let tick = 0;
  /** Socket sessions for this room: +1 at every drop. */
  let epoch = 0;
  let live = api.isLiveFor(roomId);
  let clean = false;
  const anchored = new Set<string>();
  /** Message id -> the epoch its live message.created arrived in (my REST post gets one when its echo arrives). */
  const arrivedLive = new Map<string, number>();
  /** Message id -> tick of the freshest reactions we hold (a page asked for before that keeps ours). */
  const stamp = new Map<string, number>();
  /** Events about messages not in the feed, kept while a page is in flight (replayed when the page brings them). */
  const pending = new Map<string, Update[]>();
  const inFlight = new Set<number>();
  let head: HeadRead | undefined;
  let headTimer: ReturnType<typeof setTimeout> | undefined;
  let headTries = 0;
  let lastRead: MessageView | undefined;

  const emit = (why: FeedChange) => { if (!stopped) opts.onChange(state, why); };
  const has = (id: string) => state.messages.some((m) => m.id === id);
  const done = (seq: number) => {
    inFlight.delete(seq);
    if (!inFlight.size) pending.clear();
  };

  const markRead = (first: boolean) => {
    let newest: MessageView | undefined;
    for (let i = state.messages.length - 1; i >= 0; i--) {
      const m = state.messages[i];
      if (!isClientLine(m) && anchored.has(m.id)) { newest = m; break; }
    }
    if (!newest || (lastRead && !before(lastRead, newest))) return;
    if (!first && !opts.visible()) return;
    lastRead = newest;
    opts.onRead(newest.id);
  };

  /** Messages a read brought into the feed get the live updates that arrived after the read was sent. */
  const replay = (msgs: MessageView[], newIds: Set<string>, seq: number): MessageView[] =>
    msgs.map((m) => {
      if (!newIds.has(m.id)) return m;
      let out = m;
      for (const u of pending.get(m.id) ?? []) if (u.seq > seq) out = u.f(out);
      return out;
    });

  const applyHead = (page: MessagePage, req: HeadRead) => {
    const fresh = [...page.messages].reverse();
    const prev = state.messages;
    const joins = fresh.some((m) => anchored.has(m.id));
    const newIds = new Set(fresh.filter((m) => !prev.some((p) => p.id === m.id)).map((m) => m.id));
    const keep = (id: string) => (stamp.get(id) ?? 0) > req.seq;
    for (const m of fresh) if (!keep(m.id)) stamp.set(m.id, req.seq);
    const messages = replay(foldPage(prev, fresh, !joins, keep), newIds, req.seq);
    if (!joins) anchored.clear();
    for (const m of fresh) anchored.add(m.id);
    // CLEAN: sent while live, no drop since. (Today superseding a read at every "live again" already implies the first
    // two; they stay as the rule's plain statement.)
    if (req.live && req.epoch === epoch && live) {
      clean = true;
      for (const m of messages) if (arrivedLive.get(m.id) === epoch) anchored.add(m.id);
    }
    const first = state.loading;
    state = { ...state, messages, loading: false, hasMore: joins ? state.hasMore : page.hasMore };
    emit(first ? "first" : joins ? "catchup" : "restart");
    markRead(first);
    if (!clean && live) startHead(true); // safety net: a read that couldn't clear the gap while the room is live
  };

  function startHead(resetTries: boolean) {
    if (stopped) return;
    clearTimeout(headTimer);
    headTimer = undefined;
    if (resetTries) headTries = 0;
    const req: HeadRead = { seq: ++tick, epoch, live };
    head = req;
    inFlight.add(req.seq);
    api.listMessages(roomId, { limit }).then(
      (page) => {
        if (stopped) return;
        if (head === req) { head = undefined; applyHead(page, req); }
        done(req.seq);
      },
      (e: unknown) => {
        if (stopped) return;
        done(req.seq);
        if (head !== req) return;
        head = undefined;
        if (hopeless(e)) {
          if (state.loading) { state = { ...state, loading: false }; emit("update"); }
          return;
        }
        const delay = CATCHUP_RETRY_DELAYS[Math.min(headTries++, CATCHUP_RETRY_DELAYS.length - 1)];
        headTimer = setTimeout(() => { if (!head) startHead(false); }, delay);
      },
    );
  }

  const offLive = api.onLiveChange(() => {
    if (stopped) return;
    const now = api.isLiveFor(roomId);
    if (now === live) return;
    live = now;
    if (!now) {
      epoch++; // a drop: what follows may have missed events
      clean = false;
      return;
    }
    startHead(true); // live again: catch up (supersedes a read sent before)
  });

  /**
   * A message older than the oldest anchored one sits below the contiguous range: showing it there would put a hole
   * between it and the range (and make it the cursor for "scroll up"). It is left out; scrolling up brings it. This is
   * a live event delivered after a page that was read late, or my own post answered after a restart.
   */
  const belowRange = (m: MessageView) => {
    const oldest = state.messages.find((x) => !isClientLine(x) && anchored.has(x.id));
    return !!oldest && before(m, oldest);
  };

  const setMessages = (messages: MessageView[], why: FeedChange) => {
    if (messages === state.messages) return;
    state = { ...state, messages };
    emit(why);
    markRead(false);
  };

  /** An event about one message: applied now if it's in the feed, else kept for a page in flight. */
  const update = (id: string, f: (m: MessageView) => MessageView, seq: number) => {
    if (has(id)) {
      setMessages(state.messages.map((m) => (m.id === id ? f(m) : m)), "update");
    } else if (inFlight.size) {
      pending.set(id, [...(pending.get(id) ?? []), { seq, f }]);
    }
  };

  const offEvents = api.subscribe([roomId], (ev: LiveEvent) => {
    if (stopped || ev.roomId !== roomId) return;
    const now = ++tick;
    if (ev.event === "message.created") {
      const m = ev.data as MessageView;
      if (belowRange(m)) return;
      if (live) arrivedLive.set(m.id, epoch);
      if (live && clean) anchored.add(m.id);
      const next = insertSorted(state.messages, m);
      if (next !== state.messages) setMessages(next, m.author.id === opts.meId ? "mine" : "live");
      else markRead(false); // my post's echo: now anchored, so it may be read
    } else if (ev.event === "message.edited" || ev.event === "message.deleted") {
      const m = ev.data as MessageView;
      const deleted = ev.event === "message.deleted";
      update(m.id, (x) => applyEdit(x, m, deleted), now);
    } else if (ev.event === "reaction.added" || ev.event === "reaction.removed") {
      const d = ev.data as { messageId: string; reactions: Reaction[] };
      stamp.set(d.messageId, now);
      update(d.messageId, (x) => applyReactions(x, d.reactions), now);
    } else if (ev.event === "member.joined" || ev.event === "member.left") {
      const who = ev.data as RoomMember;
      if (who.id === opts.meId) return;
      // The model label comes from the event (RoomMember.agent), so a LEFT line keeps it once the agent is gone from the
      // member list (PHASE2-SPEC A7a repair, done in A4a; room-feed.system.test.ts).
      const actor = {
        type: who.type, id: who.id, name: who.name, isAgent: who.isAgent, ownerName: who.ownerName,
        ...(who.agent?.modelLabel ? { modelLabel: who.agent.modelLabel } : {}),
      };
      const line: MessageView = {
        id: `sys:${ev.event}:${who.type}:${who.id}:${ev.at}`,
        roomId,
        author: actor,
        body: "",
        createdAt: ev.at,
        system: { kind: ev.event, actor },
      };
      if (!belowRange(line)) setMessages(insertSorted(state.messages, line), "live");
    } else if (ev.event === "file.removed") {
      // UPLOADS-SPEC F1g: the tile becomes its stub (as everyone reads it: no undo, no reason; the remover's own answer
      // carries those, through setFile).
      const d = ev.data as FileRemovedEvent;
      if (d.unit?.type !== "message") return;
      update(d.unit.id, (x) => applyFile(x, d.fileId, (v) => (isRemovedFile(v) ? v : { id: d.fileId, roomId: d.roomId, removed: { by: d.by, at: ev.at, canRestore: false } })), now);
    } else if (ev.event === "file.restored") {
      const d = ev.data as FileRestoredEvent;
      if (d.unit?.type !== "message") return;
      update(d.unit.id, (x) => applyFile(x, d.file.id, () => d.file), now);
    } else if (ev.event === "file.updated") {
      const d = ev.data as FileUpdatedEvent;
      if (d.unit?.type !== "message") return;
      update(d.unit.id, (x) => applyFile(x, d.fileId, (v) => {
        if (isRemovedFile(v)) return v;
        const { alt: _old, ...rest } = v;
        return d.alt ? { ...rest, alt: d.alt } : rest;
      }), now);
    } else if (ev.event === "room.updated") {
      // Public rooms (2026-12-02): "This room is now public / private", drawn from the event like join lines (the API
      // stores none of these: B1's stored kinds are boards, cards and docs only, and join, leave and visibility lines
      // stay drawn). live/public-rooms.test.ts.
      const line = visibilityLine(roomId, ev.data as RoomUpdatedEvent, ev.at);
      if (!belowRange(line)) setMessages(insertSorted(state.messages, line), "live");
    }
  });

  startHead(true); // the first page
  emit("update");

  return {
    get state() { return state; },

    async loadOlder() {
      if (stopped || state.loadingOlder || !state.hasMore) return;
      const cursor = state.messages.find((m) => !isClientLine(m));
      if (!cursor) return;
      const seq = ++tick;
      inFlight.add(seq);
      state = { ...state, loadingOlder: true };
      emit("update");
      let page: MessagePage;
      try {
        page = await api.listMessages(roomId, { before: cursor.id, limit });
      } catch {
        done(seq);
        if (!stopped) { state = { ...state, loadingOlder: false }; emit("update"); }
        return;
      }
      if (stopped) return;
      const still = state.hasMore && state.messages.find((m) => !isClientLine(m))?.id === cursor.id;
      if (!still) {
        // The feed restarted while this was in flight: the page no longer touches it.
        done(seq);
        state = { ...state, loadingOlder: false };
        emit("update");
        return;
      }
      const fresh = [...page.messages].reverse().filter((m) => !has(m.id));
      const replayed = replay(fresh, new Set(fresh.map((m) => m.id)), seq);
      done(seq);
      for (const m of fresh) {
        anchored.add(m.id);
        if ((stamp.get(m.id) ?? 0) < seq) stamp.set(m.id, seq);
      }
      state = { ...state, messages: [...replayed, ...state.messages], hasMore: page.hasMore, loadingOlder: false };
      emit("older");
    },

    async send(body, replyTo, mentions, attachments) {
      const seq = ++tick;
      inFlight.add(seq);
      let m: MessageView;
      try {
        m = await api.postMessage(roomId, { body, replyTo, ...(mentions?.length ? { mentions } : {}), ...(attachments?.length ? { attachments } : {}) });
      } catch (e) {
        done(seq);
        throw e;
      }
      // An edit / delete / reaction event can beat the POST's answer (its echo was here first or the feed missed it).
      const [shown] = replay([m], new Set([m.id]), seq);
      done(seq);
      if (stopped || belowRange(m) || has(m.id)) return;
      setMessages(insertSorted(state.messages, shown), "mine"); // not anchored: see the header
    },

    async roll(dice) {
      if (!api.rollDice) throw new Error("Rolling isn't available here.");
      const seq = ++tick;
      inFlight.add(seq);
      let m: MessageView;
      try {
        m = await api.rollDice(roomId, dice);
      } catch (e) {
        done(seq);
        throw e;
      }
      const [shown] = replay([m], new Set([m.id]), seq);
      done(seq);
      if (stopped || belowRange(m) || has(m.id)) return;
      setMessages(insertSorted(state.messages, shown), "mine");
    },

    async toggleReaction(m, emoji) {
      const mine = m.reactions?.find((r) => r.emoji === emoji)?.mine;
      const sent = ++tick;
      const reactions = mine ? await api.removeReaction(m.id, emoji) : await api.addReaction(m.id, emoji);
      if (stopped) return;
      if ((stamp.get(m.id) ?? 0) > sent) return; // a live reaction event since I asked is at least as new
      // As fresh as the moment I asked (not the moment the answer landed): a page asked for later is newer.
      stamp.set(m.id, sent);
      update(m.id, (x) => applyReactions(x, reactions), sent);
    },

    async edit(m, body) {
      if (!api.editMessage) throw new Error("Editing isn't available here.");
      const sent = ++tick;
      const v = await api.editMessage(m.id, body);
      if (stopped) return;
      update(m.id, (x) => applyEdit(x, v, false), sent);
    },

    async remove(m) {
      if (!api.deleteMessage) throw new Error("Deleting isn't available here.");
      await api.deleteMessage(m.id);
      if (stopped) return;
      update(m.id, (x) => applyEdit(x, x, true), ++tick);
    },

    setFile(messageId, file) {
      if (stopped) return;
      update(messageId, (x) => applyFile(x, file.id, () => file), ++tick);
    },

    stop() {
      stopped = true;
      clearTimeout(headTimer);
      offLive();
      offEvents();
    },
  };
}
