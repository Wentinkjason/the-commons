// What: the one shared wait every browser check uses for the load screen (apps/web/src/home/LoadScreen.tsx and
// load-gate.ts): after a page load, a reload, or a sign-in / sign-up, wait until the app has drawn and the load screen is
// out of the page, before the next click. Also the probe home.mjs uses to prove what the picture does with a click.
// Why: the home page (2026-12-02) put a full-screen picture between sign-in and the page, and on every cold load. The
// older checks clicked the moment their control existed, which was under the picture: public-rooms.mjs and
// room-delete.mjs failed with 'No element found for selector: input[aria-label="Room name"]' (the click on + NEW ROOM
// landed on the picture), agents.mjs timed out (verifier, 2026-12-02). One helper, no sleeps.
// How to tell it works: every check in apps/web/e2e imports it and prints its PASS line.
// What makes it stale: the load screen's class (.loadscreen / .leaving) or the app's root element (#root) changes, or
// sign-in stops being /signin and /signup. Cutscenes (2026-12-04): cutsceneGone() waits out a space's picture.

// Loaded for what it does, not for a name: it makes every Chrome launch skip a failed Windows logon (see chrome.mjs).
import "./chrome.mjs";

/** Default wait: the gate's own cap is 4 s (LOAD_CAP_MS) plus a 450 ms fade; 15 s covers a slow first build. */
const WAIT_MS = 15_000;

/**
 * Wait until the app has drawn something and the load screen is not in the page (left, or never shown).
 * "Drawn" means #root's first child is the APP's, not index.html's plain lines for no-script readers (`.static-front`,
 * 2026-12-05 09facca): those sit in #root until createRoot replaces them, so "#root has a child" alone passed before the
 * app mounted, and art.mjs clicked a switch that wasn't there yet (ship 35's walk, 16:1x; found by a probe).
 * `.static-connect` is the same kind of placeholder on /agents/connect (Beta #28, 2026-12-07).
 */
export async function loadScreenGone(page, timeout = WAIT_MS) {
  await page.waitForFunction(
    () => {
      const first = document.getElementById("root")?.firstElementChild;
      return !!first && !first.classList.contains("static-front") && !first.classList.contains("static-connect") &&!document.querySelector(".loadscreen");
    },
    { timeout },
  );
}

/**
 * After a sign-in or sign-up submit: the load screen starts in the same step as the move off /signin or /signup, so wait
 * for the move first (a check before it would see no picture yet and go on), then for the picture to leave.
 */
export async function signedIn(page, timeout = WAIT_MS) {
  await page.waitForFunction(() => !/^\/sign(in|up)\/?$/.test(location.pathname), { timeout });
  await loadScreenGone(page, timeout);
}

/**
 * Cutscenes (2026-12-04, apps/web/src/home/Cutscene.tsx): a link into another space shows that space's picture for
 * about a second (2.5 s at most while the page loads). It takes no click and no key (pointer-events: none, no inert),
 * so a check may go on at once; wait for it before a screenshot, or before reading what is drawn on top.
 */
export async function cutsceneGone(page, timeout = WAIT_MS) {
  await page.waitForFunction(() => !document.querySelector(".cutscene"), { timeout });
}

/** page.goto, then the load screen gone. */
export async function gotoReady(page, url, opts) {
  const res = await page.goto(url, opts);
  await loadScreenGone(page);
  return res;
}

/** page.reload, then the load screen gone. */
export async function reloadReady(page, opts) {
  const res = await page.reload(opts);
  await loadScreenGone(page);
  return res;
}

/**
 * What a person's click at the middle of `sel` would land on right now: "picture" (the load screen takes it), "control"
 * (the element itself or something inside it) or "other". For home.mjs's test of the picture while it covers the page and
 * while it fades.
 */
export function clickLandsOn(page, sel) {
  return page.evaluate((s) => {
    const el = document.querySelector(s);
    if (!el) return "missing";
    const b = el.getBoundingClientRect();
    const hit = document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2);
    if (hit?.closest(".loadscreen")) return "picture";
    if (hit && (hit === el || el.contains(hit))) return "control";
    return "other";
  }, sel);
}
