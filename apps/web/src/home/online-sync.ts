// What: WHO'S ONLINE kept true on the home page (PHASE1-SPEC "Home page", repair 2026-12-02): GET /presence read when
// asked (the first time at once, later ones debounced), read again at once after the live socket reconnects, and the
// socket's presence events applied in between, including the ones that land while a read is in flight (queued and
// replayed onto its answer). An answer older than one already shown is dropped.
// Why: presence events sent while this tab's socket was down are lost, and nothing re-read after the reconnect: a phone
// that locked or a laptop that slept came back showing people who had left and missing people who came (reviewers,
// 2026-12-02). And an event that arrived before the first answer, or during a re-read, was dropped or overwritten by an
// answer computed before it.
// How to tell it works: home/online-sync.test.ts (a fake api: reconnect re-reads, an event during a read survives its
// answer, a stale answer is dropped, an event before the first answer is kept); HomeView uses it.
// What makes it stale: presence gaining states (away, idle), or the socket replaying missed events after a reconnect
// (then the re-read could go).
import type { PresenceEvent, PresenceList } from "@commons/shared";
import { applyPresence } from "./home-state";

export interface OnlineApi {
  getPresence(): Promise<PresenceList>;
  onPresence(fn: (ev: PresenceEvent) => void): () => void;
  onReconnect(fn: () => void): () => void;
}

/** What WHO'S ONLINE shows: the list (undefined until the first answer) or the failure's words. */
export interface OnlineState { list?: PresenceList; error?: string }

export const ONLINE_DEBOUNCE_MS = 300;
const FAILED = "Couldn't load who's online.";

type Timer = (fn: () => void, ms: number) => () => void;
const realTimer: Timer = (fn, ms) => { const t = setTimeout(fn, ms); return () => clearTimeout(t); };

export class OnlineFollower {
  private list?: PresenceList;
  private seq = 0;
  private shownSeq = 0;
  /** Events heard while each read (by its number) is in flight, to replay onto its answer. */
  private readonly inFlight = new Map<number, PresenceEvent[]>();
  private cancelLater?: () => void;
  private stopped = false;

  constructor(
    private readonly api: OnlineApi,
    private readonly meId: () => string | undefined,
    private readonly emit: (s: OnlineState) => void,
    private readonly timer: Timer = realTimer,
  ) {}

  /** Listen to presence events and reconnects. Returns the stop (no more reads, no more emits). */
  start(): () => void {
    const offEvents = this.api.onPresence((ev) => this.heard(ev));
    const offReconnect = this.api.onReconnect(() => this.read());
    return () => {
      this.stopped = true;
      this.cancelLater?.();
      offEvents();
      offReconnect();
    };
  }

  /** Read now. */
  read() {
    if (this.stopped) return;
    this.cancelLater?.();
    this.cancelLater = undefined;
    const n = ++this.seq;
    this.inFlight.set(n, []);
    this.api.getPresence().then(
      (fresh) => {
        const heard = this.inFlight.get(n) ?? [];
        this.inFlight.delete(n);
        if (this.stopped || n < this.shownSeq) return; // a newer answer is already shown
        this.shownSeq = n;
        this.list = heard.reduce((l, ev) => applyPresence(l, ev, this.meId()), fresh);
        this.emit({ list: this.list });
      },
      (err) => {
        this.inFlight.delete(n);
        if (this.stopped || n < this.seq) return; // a later read is on its way
        this.emit({ list: this.list, error: err instanceof Error ? err.message : FAILED });
      },
    );
  }

  /** Read once, `ONLINE_DEBOUNCE_MS` after the last of a burst of asks. */
  later() {
    if (this.stopped) return;
    this.cancelLater?.();
    this.cancelLater = this.timer(() => { this.cancelLater = undefined; this.read(); }, ONLINE_DEBOUNCE_MS);
  }

  private heard(ev: PresenceEvent) {
    if (this.stopped) return;
    for (const q of this.inFlight.values()) q.push(ev);
    if (!this.list) return; // no list yet: the read in flight replays it
    const next = applyPresence(this.list, ev, this.meId());
    if (next === this.list) return;
    this.list = next;
    this.emit({ list: next });
  }
}
