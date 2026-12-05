// What: the browser's side of live co-editing (PHASE3-SPEC D3, speaking D2's frames). One DocSession per open document:
// it holds the Yjs doc, opens it on the app's one socket (doc.open with its state vector), applies the state and other
// editors' changes, sends this person's typing merged over 80 ms (doc.update, one at a time, the next after doc.ack),
// keeps who else is in the document (doc.presence), and decides what happens on every refusal and reset.
// Why: the page must never lose what a person typed to a dropped connection, never send a refused change again, and
// always tell the person in words what happened. Keeping these rules in one plain class lets a fake socket drive exactly
// what the page runs (live/doc-session.test.ts).
// How it works:
//   - Reconnect: the socket dropping keeps the local doc and everything unsent. When the room is live again the session
//     opens with its state vector, applies the gap the server sends, then sends whatever the server's vector shows it
//     lacks (Y.encodeStateAsUpdate against the server's `sv`). A change whose ack was lost is sent again this way; Yjs
//     applies a change once, so nothing doubles.
//   - Refusal (doc.rejected) and reset (doc.reset): stop, keep what was unsent as words for the person (a copy box on the
//     page), throw the local doc away and open fresh. A rejected change is never sent again. More than three fresh opens
//     in 30 s stop the session with a TRY AGAIN instead of looping. A copy box the person has not dismissed is added
//     to by later refusals and resets, never replaced; the "reset" refusal of a change that was in flight when the
//     doc.reset came opens nothing more.
//   - Answers come in the order opens were sent: an answer to an open that a newer open replaced is stale and ignored.
//     Changes that arrive while an open is unanswered are kept and applied after its state.
//   - A doc.state with `stateUrl` (a large doc): fetch the bytes with this vector, apply, then open again for the gap.
//     A failed fetch there stops with TRY AGAIN and tries again by itself after RETRY_BUSY_MS, as a busy refusal does.
//   - Another editor's change too large for a frame (doc.update with `stateUrl`): fetch what this vector lacks. A failed
//     fetch is tried again after 1, 2 and 4 s (STATE_RETRY_MS), then the doc is opened again with its vector so the hub
//     sends the gap (2026-12-04: one failure used to be dropped, and the page showed the old text until the socket
//     happened to drop).
//   - One change over DOC_SOCKET_UPDATE_MAX bytes (a big paste) goes by REST (POST /docs/:id/updates) instead.
//   - Close 4008 (DOC_SOCKETS_CLOSE: this person opened docs on a ninth connection): the session stops and does not open
//     again by itself, so two tabs never keep closing each other (D2 decision 1); the page offers OPEN HERE AGAIN.
//   - Leaving with changes the server has not acknowledged (in flight on the socket or by REST, or still inside the
//     80 ms window) while the doc is open on a live socket: they are kept on this device as a draft (live/doc-drafts.ts,
//     per person and document) and handed to a delivery that outlives the page: POST /docs/:id/updates, tried
//     LEAVE_TRIES times over about ten seconds; the draft goes once the server took them. If every try fails (or the
//     tab closes first), the next open of the document replays the draft after the server's state: Yjs applies a change
//     once, so only what the server lacks is sent, nothing doubles, and the page says "Restored N unsaved changes". A
//     draft from before a compaction, or one this person may no longer write, comes back as words in the copy box
//     instead. The page also keeps a draft when it is hidden or unloaded (keepDraft). Typing that could not be sent at
//     all (offline, opening again, stopped) is unchanged: words in the copy box, never sent by itself.
// How to tell it works: live/doc-session.test.ts (a fake socket and a fake server Y.Doc: reconnect with unsent edits
// converges, a lost ack is resent without doubling, a refusal surfaces the local text and is never resent, a stale
// doc.state is ignored, a stateUrl open fetches then re-opens, a large change's failed fetch is tried again and then
// re-opened, presence and the 4008 stop, a copy box that survives a
// reset and a refusal, typing left behind on leaving offline comes back in the copy box), live/doc-session-leave.test.ts
// (a paste left before its ack, every send failing, comes back exactly once; delivered, the draft goes; two editors
// converge), e2e/docs.mjs (the leave steps).
// What makes it stale: D2's frames changing (packages/shared holds their types), D4a's agent edits (they already arrive
// as doc.update with `by` an agent), a second API process (presence would then cover more sockets), cursors drawn in the
// text (the page shows names and line numbers only; a CodeMirror editor would draw them).
import * as Y from "yjs";
import {
  DOC_SOCKETS_CLOSE, DOC_SOCKET_UPDATE_MAX,
  type DocClosedReason, type DocCursor, type DocPeer, type DocRefusedReason, type DocRejectedReason,
} from "@commons/shared";
import { fromB64, toB64 } from "./b64";
import { docDrafts, type DocDraftStore } from "./doc-drafts";

/** Local typing is merged for this long before it is sent (D3; the two-typists timing used the same window). */
export const MERGE_MS = 80;
/** Cursor frames: at most one per this many ms (the hub drops the 11th in a second). */
export const CURSOR_MS = 200;
/** Fresh opens allowed in REOPEN_WINDOW_MS before the session stops and asks the person (no loop). */
export const REOPEN_MAX = 3;
export const REOPEN_WINDOW_MS = 30_000;
/** A refused open for `busy` or `slow` is tried again by itself after this long. */
export const RETRY_BUSY_MS = 15_000;
export const RETRY_SLOW_MS = 2_000;
/**
 * Another editor's change too large for a frame comes as a stateUrl to fetch: a failed fetch is tried again after each
 * of these waits, and after the last the doc is opened again with its vector (the hub then sends the gap itself).
 */
export const STATE_RETRY_MS = [1_000, 2_000, 4_000];
/** Changes handed over when the page is left: POSTed this many times at most, waiting LEAVE_RETRY_MS between tries. */
export const LEAVE_TRIES = 3;
export const LEAVE_RETRY_MS = [2_000, 8_000];

/** Origins of Yjs transactions: this person's typing, and everything that came from the server. */
export const LOCAL = Symbol("local");
const REMOTE = Symbol("remote");

export type DocPhase =
  /** Waiting for the room to be live, or for the answer to doc.open. */
  | "opening"
  /** Open and in step with the server. */
  | "open"
  /** The connection dropped; typing is kept and sent when it comes back. */
  | "offline"
  /** Stopped: `stop` says why; nothing more is sent until retry(). */
  | "stopped";

export type StopWhy =
  | { kind: "refused"; reason: DocRefusedReason; error: string }
  | { kind: "closed"; reason: Exclude<DocClosedReason, "closed"> }
  /** Close 4008: this person opened docs on a ninth connection and this one was closed. */
  | { kind: "replaced" }
  /** Too many fresh opens in a row (refusals or resets): the last one's words. */
  | { kind: "looping"; error: string };

/** Something the page tells the person once (a refusal or a reset), with the text that was not saved. */
export interface DocNotice {
  /** `left`: the page was left before this typing could be sent; it was kept and is shown on the way back in. */
  kind: "rejected" | "reset" | "rest_failed" | "closed" | "left";
  reason?: DocRejectedReason;
  error: string;
  /** What this person typed that the server never took, as text (empty when only deletions were lost). */
  unsent: string;
  /** True when changes were lost (typing or deletions), so the page can say so even when `unsent` is empty. */
  lost: boolean;
}

export interface DocSessionDeps {
  docId: string;
  /** Send one op frame on the app's socket; false when it is not open (the frame is dropped). */
  send: (frame: Record<string, unknown>) => boolean;
  /** True when the socket is open and the doc's room is subscribed (api.isLiveFor). */
  isLive: () => boolean;
  /** GET stateUrl?sv= : the bytes this vector lacks, and the epoch they belong to. */
  fetchState: (url: string, sv: Uint8Array) => Promise<{ update: Uint8Array; epoch: number }>;
  /** POST /docs/:id/updates for one change too big for a frame. */
  postUpdate: (epoch: number, update: Uint8Array) => Promise<{ version: number; epoch: number }>;
  /** Anything shown changed: phase, peers, version, notice, rights. */
  onChange: () => void;
  /** The text changed from outside this person's typing; `sel` is their selection carried through the change. */
  onText?: (text: string, sel: [number, number] | null) => void;
  /** The textarea's selection now (to carry it through a remote change), or null. */
  selection?: () => [number, number] | null;
  /**
   * Where this person's changes wait until the server has them (live/doc-drafts.ts docDrafts, per person and document);
   * without one, this tab's memory.
   */
  drafts?: DocDraftStore;
  now?: () => number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (h: unknown) => void;
}

/** A change sent and not yet acknowledged; `done` is its POST when it went by REST. */
interface Inflight { update: Uint8Array; via: "socket" | "rest"; done?: Promise<{ version: number; epoch: number }> }

const merged = (updates: Uint8Array[]) => (updates.length === 1 ? updates[0] : Y.mergeUpdates(updates));

/** A failed POST worth trying again: no answer at all (the network), 429, or a 5xx. A refusal is not. */
function retryable(e: unknown): boolean {
  const status = (e as { status?: unknown } | null)?.status;
  return typeof status !== "number" || status === 0 || status === 429 || status >= 500;
}

// Yjs bytes travel as base64 in JSON frames (live/b64.ts).
export { fromB64, toB64 };

/** The words a `left` notice says. */
export const LEFT_WORDS = "You left this document before your last typing was saved, so it was not saved.";

/**
 * Words typed into a document that the page left before they could be sent (or that sat in its copy box), per
 * document, for as long as this tab runs: destroy() puts them here, and the page opening that document again takes
 * them into its copy box (carryOver). Never sent anywhere.
 */
const leftBehind = new Map<string, string>();

/** The words left behind in this document, taken (so they are shown once). */
export function takeLeftBehind(docId: string): string | undefined {
  const words = leftBehind.get(docId);
  leftBehind.delete(docId);
  return words;
}

const joinWords = (...parts: string[]) => parts.filter(Boolean).join("\n");

/**
 * The text a set of unsent updates inserted that is still there: merged first, so typing that a later unsent change
 * deleted again is not counted (only characters no deletion in them covers).
 */
export function insertedText(updates: Uint8Array[]): string {
  if (!updates.length) return "";
  let decoded: { structs: unknown[]; ds: ReturnType<typeof Y.createDeleteSet> };
  try { decoded = Y.decodeUpdate(updates.length === 1 ? updates[0] : Y.mergeUpdates(updates)) as typeof decoded; } catch { return ""; }
  let out = "";
  for (const s of decoded.structs) {
    if (!(s instanceof Y.Item) || !(s.content instanceof Y.ContentString)) continue;
    const str = s.content.str;
    for (let i = 0; i < str.length; i++) {
      if (!Y.isDeleted(decoded.ds, Y.createID(s.id.client, s.id.clock + i))) out += str[i];
    }
  }
  return out;
}

// ---------------------------------------------------------------- the session

export class DocSession {
  doc: Y.Doc;
  text: Y.Text;
  /** The text as the page shows it (kept in step on every change, so a keystroke never re-reads the whole Y.Text). */
  shown = "";
  phase: DocPhase = "opening";
  stop?: StopWhy;
  epoch?: number;
  version = 0;
  canEdit = false;
  notice?: DocNotice;
  /** Other sockets in the doc, by the server's socket id. */
  peers = new Map<string, DocPeer>();
  /** Who made the last change that arrived from elsewhere (an agent's REST write shows as `type: "agent"`), and when. */
  lastBy?: { type: "user" | "agent"; id: string; at: number };
  /** Drafts of this document an earlier page left unacknowledged that this open sent again ("Restored N unsaved changes"). */
  restored = 0;

  private pending: Uint8Array[] = [];
  private inflight?: Inflight;
  private readonly drafts: DocDraftStore;
  /** The drafts were read and replayed (once a session, at its first open). */
  private restoreDone = false;
  /** Drafts whose changes this session now carries (replayed, or kept by keepDraft): removed once all is acknowledged. */
  private draftKeys: string[] = [];
  /** The draft keepDraft last made (a later one replaces it). */
  private pageDraft?: string;
  /** Answers still owed to doc.open frames sent on this socket, oldest first; only the last one is current. */
  private opens = 0;
  /** Updates that arrived while an open was unanswered (applied after its state). */
  private early: { epoch: number; update: Uint8Array }[] = [];
  /** Remote updates held back while the person composes (IME); applied when hold(false). */
  private held: Uint8Array[] | null = null;
  private mergeTimer?: unknown;
  /** When the last change went out (MERGE_MS between two). */
  private sentAt = -Infinity;
  private retryTimer?: unknown;
  private cursorTimer?: unknown;
  private cursorOwed?: DocCursor | null;
  private cursorAt = 0;
  private reopens: number[] = [];
  /** A fetch for stateUrl is running (its re-open waits for it). */
  private fetching = false;
  /** Another editor's large change: failed fetches of its state in a row, the retry waiting, the highest version owed. */
  private stateFails = 0;
  private stateTimer?: unknown;
  private stateOwed = 0;
  private destroyed = false;

  constructor(private readonly d: DocSessionDeps) {
    this.doc = new Y.Doc();
    this.text = this.doc.getText("content");
    this.drafts = d.drafts ?? docDrafts("", d.docId, undefined);
    this.watch();
  }

  private now() { return this.d.now?.() ?? Date.now(); }
  private timer(fn: () => void, ms: number) { return (this.d.setTimer ?? ((f, m) => setTimeout(f, m)))(fn, ms); }
  private untimer(h: unknown) { if (h !== undefined) (this.d.clearTimer ?? ((x) => clearTimeout(x as ReturnType<typeof setTimeout>)))(h); }

  private watch() {
    this.doc.on("update", (u: Uint8Array, origin: unknown) => {
      if (origin !== LOCAL) return;
      this.pending.push(u);
      if (this.mergeTimer === undefined) this.mergeTimer = this.timer(() => { this.mergeTimer = undefined; this.flush(); }, MERGE_MS);
    });
  }

  /** True while something this person typed has not been acked by the server. */
  hasUnsent(): boolean { return this.pending.length > 0 || !!this.inflight; }

  /**
   * True when leaving the page now would not send this person's typing: something is unsent and the doc is not open
   * on a live socket (offline, opening again, or stopped), so destroy() could not send it on the way out.
   */
  wouldLoseOnLeave(): boolean {
    return this.hasUnsent() && !(this.phase === "open" && this.epoch !== undefined && this.d.isLive());
  }

  /** Words left behind in this document by an earlier page (takeLeftBehind): shown in the copy box, added to one there. */
  carryOver(words: string | undefined) {
    if (!words) return;
    const had = this.notice;
    this.notice = had?.lost
      ? { ...had, unsent: joinWords(had.unsent, words) }
      : { kind: "left", error: LEFT_WORDS, unsent: words, lost: true };
    this.d.onChange();
  }

  /** Open the doc now if the room is live (else when live() is called). */
  start() { if (this.d.isLive()) this.sendOpen(true); }

  // ------------------------------------------------ the connection

  /** The socket is open and the room subscribed (again): open the doc with what this tab holds. */
  live() {
    if (this.destroyed || this.phase === "stopped" || this.fetching) return;
    if (this.phase === "offline" || (this.phase === "opening" && this.opens === 0)) this.sendOpen(true);
  }

  /** The socket closed (any code). 4008: stop for good until the person asks; else wait to be live again. */
  socketClosed(code?: number) {
    if (this.destroyed) return;
    this.opens = 0;
    this.early = [];
    this.fetching = false;
    this.dropCatchUp(); // the re-open when the room is live again brings the gap
    this.peers.clear();
    if (this.inflight?.via === "socket") {
      // Its ack may be lost: put it back in front of what is pending, so the catch-up after the re-open covers it.
      this.pending.unshift(this.inflight.update);
      this.inflight = undefined;
    }
    if (code === DOC_SOCKETS_CLOSE) return this.halt({ kind: "replaced" });
    if (this.phase !== "stopped") this.phase = "offline";
    this.d.onChange();
  }

  /** The person asked to try again (after a stop): a fresh open when the local copy can't be trusted, else with its vector. */
  retry() {
    if (this.destroyed) return;
    this.untimer(this.retryTimer);
    this.retryTimer = undefined;
    this.stop = undefined;
    this.reopens = [];
    this.phase = "opening";
    this.d.onChange();
    if (this.d.isLive()) this.sendOpen(true);
  }

  /**
   * The page closes the doc: typing still inside the 80 ms window goes out first (the hub answers frames in order, so it
   * lands before the close), then doc.close, and nothing more from this session on the socket. Every change the server
   * has not acknowledged (in flight, by socket or REST, and that typing) is kept as a draft and delivered by REST after
   * the page is gone (handOff); the draft goes once the server took it, else the next open replays it. Typing it can't
   * send (not open on a live socket) and the words in an undismissed copy box are left behind for the next page of this
   * document in this tab (takeLeftBehind), as before. Returns the words of everything not yet saved when the page was
   * left: those left behind, then those handed over ("" when none). The page does not show them: a handed-over change
   * comes back by itself, so it must never also go into a copy box.
   */
  destroy(): string {
    if (this.destroyed) return "";
    const lose = this.wouldLoseOnLeave();
    const socketInflight = this.inflight?.via === "socket" ? [this.inflight.update] : [];
    const unsent = lose ? insertedText([...socketInflight, ...this.pending]) : "";
    const words = joinWords(this.notice?.lost ? this.notice.unsent : "", unsent);
    if (words) leftBehind.set(this.d.docId, joinWords(leftBehind.get(this.d.docId) ?? "", words));
    this.destroyed = true;
    for (const h of [this.mergeTimer, this.retryTimer, this.cursorTimer, this.stateTimer]) this.untimer(h);
    if (!lose && this.pending.length && this.epoch !== undefined) {
      const update = merged(this.pending);
      if (update.length <= DOC_SOCKET_UPDATE_MAX) this.d.send({ op: "doc.update", docId: this.d.docId, epoch: this.epoch, update: toB64(update) });
    }
    // Open on a live socket: what is in flight and pending is handed over. Not (offline, opening, stopped): only a POST
    // already in flight is (it was sent while open); the rest is the copy box's words above.
    const rest = this.inflight?.via === "rest" ? this.inflight : undefined;
    const owed = lose ? [] : [...socketInflight, ...this.pending];
    const handed = this.epoch !== undefined && (rest || owed.length) ? this.handOff(this.epoch, rest, owed) : "";
    // Drafts this session carried that were not handed over now live as the copy box's words (or were acknowledged).
    for (const k of this.draftKeys.splice(0)) this.drafts.remove(k);
    this.pending = [];
    this.inflight = undefined;
    if (this.d.isLive()) this.d.send({ op: "doc.close", docId: this.d.docId });
    this.doc.destroy();
    return joinWords(words, handed);
  }

  /**
   * The page is being hidden or unloaded (pagehide): what the server has not acknowledged is kept on this device as a
   * draft, so a tab closed (or reloaded) before the ack loses nothing; the next open replays it. Only while open on a
   * live socket: typing that could not be sent stays the copy box's. Removed once everything is acknowledged.
   */
  keepDraft() {
    if (this.destroyed || this.epoch === undefined || !this.hasUnsent() || this.wouldLoseOnLeave()) return;
    const key = this.drafts.save(this.epoch, merged([...(this.inflight ? [this.inflight.update] : []), ...this.pending]));
    if (this.pageDraft) {
      this.drafts.remove(this.pageDraft);
      this.draftKeys = this.draftKeys.filter((k) => k !== this.pageDraft);
    }
    this.pageDraft = key;
    this.draftKeys.push(key);
  }

  /**
   * Leaving with unacknowledged changes: keep them as one draft (it replaces the drafts this session carried, whose
   * changes it holds), then deliver them by REST in the background: wait for a POST already in flight, then POST what
   * is still owed, up to LEAVE_TRIES times; the draft goes once the server took everything. Returns their words.
   */
  private handOff(epoch: number, rest: Inflight | undefined, owed: Uint8Array[]): string {
    const all = [...(rest ? [rest.update] : []), ...owed];
    const key = this.drafts.save(epoch, merged(all));
    for (const k of this.draftKeys.splice(0)) this.drafts.remove(k);
    void this.deliver(epoch, rest, owed.length ? merged(owed) : undefined).then((took) => { if (took) this.drafts.remove(key); });
    return insertedText(all);
  }

  /** True once the server took `rest` (its own POST) and `owed`; false when every try failed or one was refused. */
  private async deliver(epoch: number, rest: Inflight | undefined, owed: Uint8Array | undefined): Promise<boolean> {
    let left = owed;
    if (rest) {
      try {
        if (!rest.done) throw new Error("not sent");
        await rest.done;
      } catch {
        left = left ? Y.mergeUpdates([rest.update, left]) : rest.update;
      }
    }
    for (let i = 0; left; i++) {
      try {
        await this.d.postUpdate(epoch, left);
        left = undefined;
      } catch (e) {
        // A refusal (an old epoch, no right to edit, a bad change) won't pass by itself, and the last try is the last:
        // the draft stays, and the next open of the document replays it (or shows its words).
        if (i + 1 >= LEAVE_TRIES || !retryable(e)) return false;
        await new Promise<void>((r) => { this.timer(r, LEAVE_RETRY_MS[Math.min(i, LEAVE_RETRY_MS.length - 1)]); });
      }
    }
    return true;
  }

  /** Everything sent was acknowledged: the drafts this session carried are on the server, so they go. */
  private settled() {
    if (this.hasUnsent() || !this.draftKeys.length) return;
    for (const k of this.draftKeys.splice(0)) this.drafts.remove(k);
    this.pageDraft = undefined;
  }

  /**
   * The first open's state is in: replay the drafts an earlier page of this document left (handOff, keepDraft) as this
   * person's changes. Yjs applies a change once, so a draft the server already has adds nothing and simply goes; what
   * it lacks becomes pending and is sent like typing (the draft goes on its ack). A draft from another epoch (the doc
   * was compacted since), one that can't be placed, or any while this person may not edit: its words go to the copy
   * box instead, and the draft goes.
   */
  private restore(epoch: number) {
    this.restoreDone = true;
    const kept = this.drafts.list();
    if (!kept.length) return;
    const words: string[] = [];
    for (const k of kept) {
      if (k.epoch !== epoch || !this.canEdit) {
        words.push(insertedText([k.update]));
        this.drafts.remove(k.key);
        continue;
      }
      const before = this.pending.length;
      try {
        this.integrate(k.update, LOCAL);
      } catch {
        words.push(insertedText([k.update]));
        this.drafts.remove(k.key);
        continue;
      }
      if (this.doc.store.pendingStructs || this.doc.store.pendingDs) {
        // Its changes build on ones the server never had: they can't be placed (and are not kept in the doc, which
        // would send them on), so the person gets the words.
        this.doc.store.pendingStructs = null;
        this.doc.store.pendingDs = null;
        words.push(insertedText([k.update]));
        this.drafts.remove(k.key);
      } else if (this.pending.length > before) {
        this.restored++;
        this.draftKeys.push(k.key);
      } else {
        this.drafts.remove(k.key); // the server already had all of it
      }
    }
    const lost = joinWords(...words);
    if (lost) this.carryOver(lost);
  }

  private sendOpen(withVector: boolean) {
    const frame: Record<string, unknown> = { op: "doc.open", docId: this.d.docId };
    if (withVector) frame.sv = toB64(Y.encodeStateVector(this.doc));
    if (!this.d.send(frame)) { this.phase = "offline"; this.d.onChange(); return; }
    this.opens++;
    this.phase = "opening";
    this.d.onChange();
  }

  /**
   * Whatever was unsent becomes the notice's words (for the copy box) and is dropped from what will be sent. A notice
   * still on the page that holds lost text is added to, never replaced: those words exist nowhere else, so only the
   * person dismissing it (clearNotice) takes them away.
   */
  private keepUnsent(notice: Omit<DocNotice, "unsent" | "lost">) {
    const lostUpdates = [...(this.inflight ? [this.inflight.update] : []), ...this.pending];
    const unsent = insertedText(lostUpdates);
    const lost = lostUpdates.length > 0;
    const had = this.notice;
    if (had?.lost) {
      this.notice = { ...had, unsent: joinWords(had.unsent, unsent), lost: true };
    } else {
      this.notice = { ...notice, unsent, lost };
    }
    // Replayed or kept drafts among what was lost: their words are in the copy box now, so they are never sent again.
    if (lost && this.draftKeys.length) {
      for (const k of this.draftKeys.splice(0)) this.drafts.remove(k);
      this.pageDraft = undefined;
      this.restored = 0;
    }
    this.pending = [];
    this.inflight = undefined;
    this.untimer(this.mergeTimer);
    this.mergeTimer = undefined;
  }

  private halt(why: StopWhy) {
    this.phase = "stopped";
    this.stop = why;
    this.peers.clear();
    this.d.onChange();
  }

  /**
   * Throw the local doc away and open fresh (after a refusal or a reset), keeping what was unsent as words. A rejected
   * change is never sent again: it lived only in the doc being thrown away.
   */
  private reopenFresh(notice: Omit<DocNotice, "unsent" | "lost">) {
    this.keepUnsent(notice);
    this.early = [];
    this.dropCatchUp();
    this.held = this.held ? [] : null;
    this.peers.clear();
    this.doc.destroy();
    this.doc = new Y.Doc();
    this.text = this.doc.getText("content");
    this.watch();
    this.epoch = undefined;
    const now = this.now();
    this.reopens = this.reopens.filter((t) => now - t < REOPEN_WINDOW_MS);
    this.reopens.push(now);
    // The page keeps showing the text it had (read-only while stopped); the next state replaces it.
    if (this.reopens.length > REOPEN_MAX) return this.halt({ kind: "looping", error: notice.error });
    if (this.d.isLive()) this.sendOpen(false);
    else { this.phase = "offline"; this.d.onChange(); }
  }

  // ------------------------------------------------ frames from the server

  /** One op frame from the socket (any doc's: frames for another doc are ignored). */
  handle(f: Record<string, unknown>) {
    if (this.destroyed || f.docId !== this.d.docId) return;
    switch (f.op) {
      case "doc.state": return this.onState(f);
      case "doc.refused": return this.onRefused(f);
      case "doc.update": return this.onUpdate(f);
      case "doc.ack": return this.onAck(f);
      case "doc.rejected": return this.onRejected(f);
      case "doc.reset": return this.reopenFresh({ kind: "reset", error: "Someone reset this document (it was compacted). It is open again with the newest text." });
      case "doc.closed": return this.onClosed(f);
      case "doc.presence": return this.onPresence(f);
    }
  }

  /** True when this answer belongs to an open a newer open replaced (or to no open at all): ignore it. */
  private staleAnswer(): boolean {
    if (this.opens <= 0) return true;
    this.opens--;
    return this.opens > 0;
  }

  private onState(f: Record<string, unknown>) {
    if (this.staleAnswer() || this.phase === "stopped") return;
    const epoch = f.epoch as number;
    if (this.epoch !== undefined && epoch !== this.epoch) {
      // The doc was compacted while this tab was away: its local copy belongs to the old epoch.
      return this.reopenFresh({ kind: "reset", error: "Someone reset this document (it was compacted) while you were away. It is open again with the newest text." });
    }
    this.canEdit = f.canEdit === true;
    if (typeof f.stateUrl === "string") return void this.fetchThenReopen(f.stateUrl, epoch);
    const update = typeof f.update === "string" ? fromB64(f.update) : undefined;
    if (!update) return this.reopenFresh({ kind: "rejected", error: "The document's state could not be read. It was opened again." });
    this.epoch = epoch;
    this.version = typeof f.version === "number" ? f.version : this.version;
    this.peers.clear();
    for (const p of (f.present as DocPeer[] | undefined) ?? []) this.peers.set(p.socket, p);
    this.applyRemote(update);
    for (const e of this.early.splice(0)) if (e.epoch === epoch) this.applyRemote(e.update);
    this.phase = "open";
    this.dropCatchUp(); // this state holds whatever a large change's failed fetch was owed
    // Drafts an earlier page left: replayed once the server's state is in (not while an IME holds it back: hold(false)).
    if (!this.restoreDone && !this.held) this.restore(epoch);
    // What the server lacks (the catch-up after a reconnect, a lost ack, a replayed draft): only when something was unsent.
    if (this.hasUnsent()) {
      const sv = typeof f.sv === "string" ? fromB64(f.sv) : undefined;
      this.pending = [];
      this.untimer(this.mergeTimer);
      this.mergeTimer = undefined;
      const lacks = Y.encodeStateAsUpdate(this.doc, sv);
      this.inflight = undefined;
      this.pending.push(lacks);
      this.flush();
    }
    this.settled();
    this.d.onChange();
  }

  private async fetchThenReopen(url: string, epoch: number) {
    this.fetching = true;
    let got: { update: Uint8Array; epoch: number };
    try {
      got = await this.d.fetchState(url, Y.encodeStateVector(this.doc));
    } catch {
      this.fetching = false;
      if (this.destroyed) return;
      this.halt({ kind: "refused", reason: "busy", error: "The document is large and could not be loaded. Try again." });
      // As a busy refusal: TRY AGAIN, and by itself after RETRY_BUSY_MS (the stop box says so).
      return this.retryLater(RETRY_BUSY_MS);
    }
    if (this.destroyed || !this.fetching) return; // the socket dropped meanwhile: the next live() opens again
    this.fetching = false;
    if (got.epoch !== epoch) {
      return this.reopenFresh({ kind: "reset", error: "Someone reset this document (it was compacted). It is open again with the newest text." });
    }
    this.applyRemote(got.update);
    this.sendOpen(true);
  }

  private onRefused(f: Record<string, unknown>) {
    if (this.staleAnswer() || this.phase === "stopped") return;
    const reason = f.reason as DocRefusedReason;
    const error = typeof f.error === "string" ? f.error : "The document could not be opened.";
    this.halt({ kind: "refused", reason, error });
    // Busy and slow pass by themselves: try again later without the person (the page still offers TRY AGAIN).
    if (reason === "busy" || reason === "slow") this.retryLater(reason === "busy" ? RETRY_BUSY_MS : RETRY_SLOW_MS);
  }

  /** Stopped on a refusal that passes by itself: retry() after `ms`, unless the person did or something else stopped it. */
  private retryLater(ms: number) {
    this.untimer(this.retryTimer);
    this.retryTimer = this.timer(() => { this.retryTimer = undefined; if (this.phase === "stopped" && this.stop?.kind === "refused") this.retry(); }, ms);
  }

  private onUpdate(f: Record<string, unknown>) {
    const epoch = f.epoch as number;
    if (typeof f.stateUrl === "string" && !f.update) {
      // A change too large for a frame: fetch what this vector lacks.
      if (this.phase !== "open" || epoch !== this.epoch) return;
      if (typeof f.version === "number" && f.version > this.stateOwed) this.stateOwed = f.version;
      this.catchUp(f.stateUrl);
      return;
    }
    const update = typeof f.update === "string" ? fromB64(f.update) : undefined;
    if (!update) return;
    if (this.opens > 0 || this.fetching) { this.early.push({ epoch, update }); return; }
    if (this.phase !== "open" || epoch !== this.epoch) return;
    this.applyRemote(update);
    if (typeof f.version === "number" && f.version > this.version) this.version = f.version;
    const by = f.by as { type?: unknown; id?: unknown } | undefined;
    if (by && (by.type === "user" || by.type === "agent") && typeof by.id === "string") this.lastBy = { type: by.type, id: by.id, at: this.now() };
    this.d.onChange();
  }

  /**
   * Fetch what this vector lacks after another editor's large change. A failed fetch is not dropped (the page would
   * show the old text until the socket happened to drop): it is tried again after 1, 2 and 4 s, then the doc is opened
   * again with its vector, so the hub sends the gap (inline, or as a stateUrl that fetchThenReopen fetches and, failing
   * that, stops on with TRY AGAIN, trying again by itself). One waiting retry covers every large change meanwhile: it
   * fetches everything the vector lacks then.
   */
  private catchUp(url: string) {
    if (this.stateTimer !== undefined) return;
    const epoch = this.epoch;
    const owed = this.stateOwed;
    void this.d.fetchState(url, Y.encodeStateVector(this.doc)).then((got) => {
      if (this.destroyed || got.epoch !== this.epoch) return;
      this.stateFails = 0;
      this.untimer(this.stateTimer); // a fetch taken after the failed one's change already holds it
      this.stateTimer = undefined;
      this.applyRemote(got.update);
      if (owed > this.version) this.version = owed;
      this.d.onChange();
    }, () => {
      // Opened again since (a reconnect, a reset) or a retry already waiting: that brings the gap.
      if (this.destroyed || this.phase !== "open" || this.epoch !== epoch || this.stateTimer !== undefined) return;
      const wait = STATE_RETRY_MS[this.stateFails++];
      if (wait === undefined) {
        this.stateFails = 0;
        this.sendOpen(true);
        return;
      }
      this.stateTimer = this.timer(() => {
        this.stateTimer = undefined;
        if (!this.destroyed && this.phase === "open" && this.epoch === epoch) this.catchUp(url);
      }, wait);
    });
  }

  /** A large change's catch-up is over (an open brings the whole gap, or the session closes or starts again). */
  private dropCatchUp() {
    this.untimer(this.stateTimer);
    this.stateTimer = undefined;
    this.stateFails = 0;
  }

  private onAck(f: Record<string, unknown>) {
    if (!this.inflight || this.inflight.via !== "socket") return;
    this.inflight = undefined;
    if (typeof f.version === "number" && f.version > this.version) this.version = f.version;
    this.flush();
    this.settled();
    this.d.onChange();
  }

  private onRejected(f: Record<string, unknown>) {
    const reason = f.reason as DocRejectedReason;
    const error = typeof f.error === "string" ? f.error : "That change was refused.";
    if (reason === "not_found") {
      this.keepUnsent({ kind: "closed", error: "This document is no longer here for you, so your last change was not saved." });
      return this.halt({ kind: "closed", reason: "not_found" });
    }
    // The change in flight when a doc.reset came is refused "reset" right after it: the reset already kept its words
    // and opened fresh, so a second fresh open would only cost one of the REOPEN_MAX.
    if (reason === "reset" && this.epoch === undefined && this.opens > 0) return;
    this.reopenFresh({ kind: "rejected", reason, error });
  }

  private onClosed(f: Record<string, unknown>) {
    const reason = f.reason as DocClosedReason;
    if (reason === "closed") return; // the answer to my own doc.close
    if (this.hasUnsent()) this.keepUnsent({ kind: "closed", error: "The document closed before your last change was saved." });
    this.halt({ kind: "closed", reason });
  }

  private onPresence(f: Record<string, unknown>) {
    if (this.phase !== "open" || typeof f.socket !== "string") return;
    if (f.left === true) this.peers.delete(f.socket);
    else this.peers.set(f.socket, { actor: f.actor as DocPeer["actor"], socket: f.socket, cursor: (f.cursor as DocCursor | null) ?? null });
    this.d.onChange();
  }

  // ------------------------------------------------ text in and out

  /** Hold remote changes while the person composes with an IME (true), and apply them after (false). */
  hold(on: boolean) {
    if (on) { this.held ??= []; return; }
    const q = this.held;
    this.held = null;
    if (q?.length) { for (const u of q) this.applyRemote(u); this.d.onChange(); }
    // The doc opened while the person composed: its drafts are replayed now (they go out after the 80 ms window).
    if (!this.restoreDone && this.phase === "open" && this.epoch !== undefined) { this.restore(this.epoch); this.d.onChange(); }
  }

  private applyRemote(update: Uint8Array) {
    if (this.held) { this.held.push(update); return; }
    this.integrate(update, REMOTE);
  }

  /** Apply an update (from the server, or a replayed draft as this person's), keeping the textarea and its selection. */
  private integrate(update: Uint8Array, origin: symbol) {
    const sel = this.d.selection?.() ?? null;
    // A fresh doc (after a reset or a refusal) has nothing to anchor to: the selection is only clamped.
    const fresh = this.text.length === 0;
    const rel = sel && !fresh ? sel.map((i) => Y.createRelativePositionFromTypeIndex(this.text, Math.min(i, this.text.length))) : null;
    const before = this.shown;
    Y.applyUpdate(this.doc, update, origin);
    const after = this.text.toString();
    this.shown = after;
    if (after === before) return;
    let mapped: [number, number] | null = null;
    if (rel) {
      const abs = rel.map((r) => Y.createAbsolutePositionFromRelativePosition(r, this.doc)?.index ?? 0);
      mapped = [abs[0], abs[1]];
    } else if (sel) {
      mapped = [Math.min(sel[0], after.length), Math.min(sel[1], after.length)];
    }
    this.d.onText?.(after, mapped);
  }

  /**
   * The person's textarea now reads `next` (it read `this.shown` before): the change, as one delete and one insert
   * between the common start and end, goes into the Y.Text as this person's typing. False when it can't be taken (no
   * right to edit, not open, over `max`): the page then puts the textarea back. Typing that lands in the moment between
   * a refusal and the fresh open joins the notice's unsent text, so even those keystrokes stay in the copy box.
   */
  edit(next: string, max: number): boolean {
    if (!this.canEdit || this.phase === "stopped" || this.epoch === undefined) {
      if (this.notice && next.length > this.shown.length) {
        let a = 0;
        while (a < this.shown.length && this.shown.charCodeAt(a) === next.charCodeAt(a)) a++;
        const added = next.slice(a, a + next.length - this.shown.length);
        this.notice = { ...this.notice, unsent: this.notice.unsent + added, lost: true };
        this.d.onChange();
      }
      return false;
    }
    if (next.length > max && next.length > this.shown.length) return false;
    const prev = this.shown;
    if (next === prev) return true;
    let start = 0;
    const lim = Math.min(prev.length, next.length);
    while (start < lim && prev.charCodeAt(start) === next.charCodeAt(start)) start++;
    let endPrev = prev.length;
    let endNext = next.length;
    while (endPrev > start && endNext > start && prev.charCodeAt(endPrev - 1) === next.charCodeAt(endNext - 1)) { endPrev--; endNext--; }
    // Never split a surrogate pair: widen to the whole character on either side.
    if (start > 0 && isHigh(prev.charCodeAt(start - 1))) start--;
    if (endPrev < prev.length && isLow(prev.charCodeAt(endPrev))) { endPrev++; endNext++; }
    this.doc.transact(() => {
      if (endPrev > start) this.text.delete(start, endPrev - start);
      if (endNext > start) this.text.insert(start, next.slice(start, endNext));
    }, LOCAL);
    this.shown = next;
    return true;
  }

  /**
   * Send what is pending: one change at a time, the next after its ack and never sooner than MERGE_MS after the last
   * one (an ack comes back in a few milliseconds, so without the second rule fast typing would send a frame per key and
   * pass the hub's 30 doc ops a second); a change too big for a frame goes by REST.
   */
  private flush() {
    if (this.inflight || !this.pending.length || this.phase !== "open" || this.epoch === undefined) return;
    const wait = this.sentAt + MERGE_MS - this.now();
    if (wait > 0) {
      if (this.mergeTimer === undefined) this.mergeTimer = this.timer(() => { this.mergeTimer = undefined; this.flush(); }, wait);
      return;
    }
    this.sentAt = this.now();
    const update = this.pending.length === 1 ? this.pending[0] : Y.mergeUpdates(this.pending);
    this.pending = [];
    if (update.length > DOC_SOCKET_UPDATE_MAX) {
      const sent: Inflight = { update, via: "rest" };
      this.inflight = sent;
      const epoch = this.epoch;
      // Kept on the change, so a page left while it is in flight can wait for its answer (handOff).
      sent.done = this.d.postUpdate(epoch, update);
      sent.done.then((out) => {
        if (this.destroyed || this.inflight?.update !== update) return;
        this.inflight = undefined;
        if (out.version > this.version) this.version = out.version;
        this.flush();
        this.settled();
        this.d.onChange();
      }, (e: unknown) => {
        if (this.destroyed || this.inflight?.update !== update) return;
        this.reopenFresh({ kind: "rest_failed", error: e instanceof Error && e.message ? e.message : "That change could not be saved." });
      });
      return;
    }
    this.inflight = { update, via: "socket" };
    if (!this.d.send({ op: "doc.update", docId: this.d.docId, epoch: this.epoch, update: toB64(update) })) {
      // The socket is down: the change waits (socketClosed puts it back in front of pending).
      this.pending.unshift(update);
      this.inflight = undefined;
    }
  }

  /** This person's cursor (textarea offsets), sent at most every CURSOR_MS as Yjs relative positions. */
  cursor(anchor: number, head: number) {
    if (this.phase !== "open") return;
    const pos = (i: number) => Y.relativePositionToJSON(Y.createRelativePositionFromTypeIndex(this.text, Math.max(0, Math.min(i, this.text.length))));
    this.cursorOwed = { anchor: pos(anchor), head: pos(head) };
    const wait = this.cursorAt + CURSOR_MS - this.now();
    if (wait <= 0) return this.sendCursor();
    if (this.cursorTimer === undefined) this.cursorTimer = this.timer(() => { this.cursorTimer = undefined; this.sendCursor(); }, wait);
  }

  private sendCursor() {
    if (this.cursorOwed === undefined || this.phase !== "open") return;
    this.cursorAt = this.now();
    this.d.send({ op: "doc.presence", docId: this.d.docId, cursor: this.cursorOwed });
    this.cursorOwed = undefined;
  }

  /** The person read the notice (dismissed it). */
  clearNotice() { this.notice = undefined; this.d.onChange(); }

  /** Where a peer's cursor is, as a 1-based line number, or null when it can't be read (never throws). */
  peerLine(p: DocPeer): number | null {
    try {
      if (!p.cursor) return null;
      const rel = Y.createRelativePositionFromJSON(p.cursor.head);
      const abs = Y.createAbsolutePositionFromRelativePosition(rel, this.doc);
      if (!abs || abs.type !== this.text) return null;
      let line = 1;
      const s = this.shown;
      for (let i = 0; i < abs.index && i < s.length; i++) if (s.charCodeAt(i) === 10) line++;
      return line;
    } catch {
      return null;
    }
  }
}

const isHigh = (c: number) => c >= 0xd800 && c <= 0xdbff;
const isLow = (c: number) => c >= 0xdc00 && c <= 0xdfff;
