// What: the app's answer when the server ends the websocket's session (close code 4001, LiveSocket stops retrying):
// re-check GET /me. Still signed in (the session had only slid past the expiry the socket was opened with): keep me
// and resume the socket. A 401 (the session is really gone): sign out, so RequireAuth shows the sign-in page.
// Anything else (a network error, a 5xx: the API is down or restarting) says nothing about the session, so I stay
// signed in and the /me check retries after 1, 2, 4, 8, 15 s, then every 30 s, until it gets an answer.
// Why (repair 2026-12-01): the socket used to retry /ws forever with a dead cookie after a logout in another tab or
// an expired session, while the page kept looking signed in. Second round: the first version signed out on ANY /me
// failure, so an API restart (which closes sockets) could throw a signed-in user to the sign-in page. Kept out of
// auth.tsx so it is tested without a DOM.
// Review round 3: a manual sign-out (or sign-in) in this tab ends a re-check in flight (sessionChanged): its answer is
// about the old cookie, and a late 401 used to sign out the NEXT person who signed in here.
// Round 4: signOut ends the re-check only AFTER the server answered the logout. Ended first, a logout that failed on
// the network left a session the server had already ended shown as signed in, with nothing checking any more. signIn
// and signOut are what AuthProvider (auth.tsx) runs, kept here so the tests drive the same code.
// How to tell it works: the watchSessionEnd / signOut tests in live-socket.test.ts pass; in a browser, sign out in a second tab
// and the first one lands on the sign-in page instead of hammering /ws.
// Stale when: the API stops closing sockets with 4001 (live/hub.ts SESSION_ENDED_CLOSE), /me stops answering 401 for
// a dead session, or sessions get a refresh flow (then "re-check" should become "refresh, then re-check").
// Repair (2026-12-02, privacy): whenever this tab learns the person is signed out (a sign-out the server answered, or the
// re-check's 401), this browser forgets what it kept per person (live/seen-visibility.ts forgetSeen: the
// commons.seenVisibility.* keys, the only per-person storage the app writes), so the next person on a shared computer
// can't read the last one's room ids and their visibility.
// Merge seam (2026-12-02, run 3's composer drafts): the same two moments also remove this tab's kept drafts
// (components/composer-draft.ts forgetDrafts: the commons.draft.* keys in sessionStorage, which hold the person's id,
// a room id and what they had typed). localStorage and sessionStorage are two stores, so each is passed on its own.
// 2026-12-04: the same two moments forget the document drafts (live/doc-drafts.ts forgetDocDrafts: the
// commons.docDraft.* keys in localStorage, changes to a document not yet acknowledged by the server, with the person's id).
import type { Me } from "@commons/shared";
import type { CommonsApi } from "./client";
import { ApiRequestError } from "./errors";
import { browserStore, forgetSeen, type ForgetStore } from "../live/seen-visibility";
import { browserTabStore, forgetDrafts } from "../components/composer-draft";
import { forgetLastRoom } from "../components/spine-state";
import { forgetFloatChat } from "../components/float-chat-state";
import { forgetDocDrafts } from "../live/doc-drafts";

/** Waits between /me re-checks that got no answer about the session (network error, 5xx); the last one repeats. */
export const SESSION_RECHECK_DELAYS = [1000, 2000, 4000, 8000, 15_000, 30_000];

/** Outside review 2026-12-02, M26: the boot's words when /me got no answer at all (offline, a dropped connection). */
export const BOOT_OFFLINE = "Couldn't reach the server. Check your connection and try again.";

/**
 * M26: the app's first GET /me, as AuthProvider reads it. A 401 is "signed out" (no me, no error). Anything else (a
 * network error, the request timing out, a 5xx while the API restarts) says nothing about the session, so it is an
 * error the page offers to try again, and the person is NOT sent to the sign-in page (they used to be, on any failure).
 */
export async function firstMe(api: Pick<CommonsApi, "me">): Promise<{ me?: Me; error?: string }> {
  try {
    return { me: await api.me() };
  } catch (e) {
    if (e instanceof ApiRequestError && e.status === 401) return {};
    return { error: e instanceof ApiRequestError && e.message ? e.message : BOOT_OFFLINE };
  }
}

export interface SessionWatch {
  /** AuthProvider unmounted: no more re-checks. */
  stop(): void;
  /**
   * I signed out or in by hand in this tab: a re-check in flight (or waiting to retry) is about the old cookie, so it
   * ends and its answer is ignored. A later 4001 starts a new one.
   */
  sessionChanged(): void;
}

export function watchSessionEnd(
  api: Pick<CommonsApi, "onSessionEnded" | "me" | "resumeLive">,
  setMe: (me: Me | undefined) => void,
  store: ForgetStore | undefined = browserStore(),
  tabStore: ForgetStore | undefined = browserTabStore(),
): SessionWatch {
  let checking = false;
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  /** Bumped by sessionChanged(): answers to an older check are dropped. */
  let generation = 0;

  const check = (tries: number, gen: number) => {
    api.me().then(
      (me) => {
        if (stopped || gen !== generation) return;
        checking = false;
        setMe(me);
        api.resumeLive();
      },
      (e: unknown) => {
        if (stopped || gen !== generation) return;
        if (e instanceof ApiRequestError && e.status === 401) {
          checking = false;
          forgetSeen(store);
          forgetDocDrafts(store);
          forgetDrafts(tabStore);
          forgetLastRoom(tabStore);
          forgetFloatChat(store);
          setMe(undefined);
          return;
        }
        const delay = SESSION_RECHECK_DELAYS[Math.min(tries, SESSION_RECHECK_DELAYS.length - 1)];
        timer = setTimeout(() => check(tries + 1, gen), delay);
      },
    );
  };

  const off = api.onSessionEnded(() => {
    if (checking || stopped) return;
    checking = true;
    check(0, generation);
  });
  return {
    stop() {
      stopped = true;
      clearTimeout(timer);
      off();
    },
    sessionChanged() {
      generation++;
      checking = false;
      clearTimeout(timer);
    },
  };
}

/**
 * Sign in or up by hand (AuthProvider.login / signup): once the server answered with the new person, a re-check of
 * the old cookie still in flight ends, then the new person is shown. A failed request changes nothing (it throws).
 */
export async function signIn(
  call: () => Promise<Me>,
  watch: () => SessionWatch | undefined,
  setMe: (me: Me | undefined) => void,
): Promise<void> {
  const m = await call();
  watch()?.sessionChanged();
  setMe(m);
}

/**
 * Sign out by hand (AuthProvider.logout). The re-check ends only once the server answered: if POST /auth/logout fails
 * (network, 5xx) it throws and nothing changes here, so a /me re-check already running keeps going and still signs
 * me out if the server had ended the session (round 4).
 */
export async function signOut(
  api: Pick<CommonsApi, "logout">,
  watch: () => SessionWatch | undefined,
  setMe: (me: Me | undefined) => void,
  store: ForgetStore | undefined = browserStore(),
  tabStore: ForgetStore | undefined = browserTabStore(),
): Promise<void> {
  await api.logout();
  watch()?.sessionChanged();
  forgetSeen(store);
  forgetDocDrafts(store);
  forgetDrafts(tabStore);
  forgetLastRoom(tabStore);
  forgetFloatChat(store);
  setMe(undefined);
}

/**
 * Re-read /me once, for a page that has no live socket to hear a 4001 (repair 2026-12-02, /agents: a sign-out or a
 * different sign-in in another tab left the page showing the first person's agents). The page calls it when an
 * agents request answers 401 and when the tab comes back into view. A 401 signs out (RequireAuth takes over); a
 * different person replaces me (the page keys its data on me.id); a network error or 5xx keeps what we have. If I
 * changed by hand in this tab while it was in flight (`current()` is no longer what it was), its answer is about the
 * old cookie and is dropped (the round-3 race).
 */
export async function recheckSession<M>(
  api: { me: () => Promise<M> },
  current: () => M | undefined,
  setMe: (me: M | undefined) => void,
): Promise<void> {
  const before = current();
  let next: M | undefined;
  try {
    next = await api.me();
  } catch (e) {
    if (!(e instanceof ApiRequestError && e.status === 401)) return;
    next = undefined;
  }
  if (current() !== before) return;
  setMe(next);
}
