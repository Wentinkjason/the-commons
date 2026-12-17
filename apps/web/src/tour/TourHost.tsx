// What: the first-time tour on the page (FIRST-TIME-TOUR-SPEC T2 and T3, ticket d-20261202-103904), mounted once in
// main.tsx beside the load screen. When a person who hasn't ended a tour lands on its page (home "/", a group room's
// chat, My agents), the page has drawn what the tour points at, the load screen and any cutscene are gone and no dialog
// or menu is open, it waits START_DELAY_MS and starts: the page dims, one real control is lit (a box-shadow hole with an
// accent outline), and a card says in one sentence what it is for. NEXT, BACK, SKIP; Escape skips.
// Rules it keeps: it explains and never acts (the page behind is inert: no click, key or focus reaches it; the only
// things it changes are HomePage's drawers, opened to show a control inside them on a narrow screen and closed after,
// and the scroll position); a step whose control isn't on the page is left out and the count says so; SKIP is one tap;
// an ending is saved on the server (PATCH /me/tours) and remembered in this tab at once, so a failed save says so in a
// quiet line and lets the person go; leaving the page ends the tour (skipped, that tour only).
// Keyboard and screen reader: the card is a labelled modal dialog (TourCard.tsx); focus moves to its main button at
// each step (the card is new each step, so a reader announces it), Tab and Shift+Tab stay among its buttons, Escape
// skips; when it ends, focus goes to the page's heading (tours.ts endFocus).
// Why: the owner (PLAN.md "Added 2026-12-02, TG 36551"): "a coach marks overlay... The first time somebody logs on,
// there's an overlay that shows a tutorial: what all the different buttons do, what all the different pages are for".
// How to tell it works: tour/tour-state.test.ts, tour/tours.test.ts, tour/tour-card.test.tsx; e2e/tour.mjs (five widths,
// real API and mock, keyboard alone, a second browser, SHOW ME AROUND AGAIN, the room and My agents tours).
// UX walk card #41 (2026-12-17): a person who has pressed or typed on the page before the tour is ready keeps going: the
// tour holds off until their next visit (tour-state.ts `acted`), so it never takes a click meant for the page.
// What makes it stale: the load screen's or cutscene's gate, HomePage's drawers, the z-index ladder (it sits at 95:
// above the reaction layer's 90, under the load screen's 100), or a page that draws its controls late without saying so.
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore, type CSSProperties } from "react";
import { createPortal } from "react-dom";
import { useLocation } from "react-router-dom";
import type { TourEnd, TourId } from "@commons/shared";
import { api } from "../api/client";
import { canonId } from "../api/ids";
import { useAuth } from "../auth";
import { bootGate } from "../home/load-gate";
import { cutGate } from "../home/cutscene-rules";
import { TourCard } from "./TourCard";
import { TOURS, TOUR_WORDS } from "./tours";
import { toursSwitchedOff, tourStore, type DrawerName } from "./tour-store";
import {
  cardPlace, drawerFor, endPatch, keyAction, lightBox, presentSteps, primaryWord, shouldStart, tourForPath, trapTab, worthShowing,
  type Box, type ShownStep,
} from "./tour-state";
import "./Tour.css";

/** Wait after everything is ready, so the fade has finished and the page has settled. */
export const START_DELAY_MS = 400;
/** A control gone this long mid-tour (deleted live, hidden by a resize): the tour moves on. */
const GONE_MS = 400;
/** How long the quiet line about a failed save stays. */
const QUIET_MS = 12_000;
/** Anything open on the page that a tour must not start over (it waits until it closes). */
const OPEN_LAYERS = '[role="dialog"], [role="alertdialog"], [role="menu"], dialog[open], .me-menu, .modal-scrim, .viewer-scrim, .pic-dialog-scrim, .attach-sheet-scrim';

interface OpenTour { tour: TourId; path: string; steps: ShownStep[]; index: number; run: number }
interface Measure { control: Box | null; view: { width: number; height: number }; card: { width: number; height: number } }

function rendered(el: Element): boolean {
  if (!el.getClientRects().length) return false;
  const s = getComputedStyle(el);
  return s.visibility !== "hidden" && s.display !== "none";
}
function onScreen(el: Element): boolean {
  const r = el.getBoundingClientRect();
  return r.width > 0 && r.height > 0 && r.right > 0 && r.bottom > 0 && r.left < innerWidth && r.top < innerHeight;
}
/** The control a mark names: the first one on screen, else the first drawn (in a closed drawer, say). */
export function findControl(mark: string, doc: Document = document): HTMLElement | null {
  const list = [...doc.querySelectorAll<HTMLElement>(`[data-tour="${mark}"]`)].filter((el) => !el.closest(".tour-layer") && rendered(el));
  return list.find(onScreen) ?? list[0] ?? null;
}
/** The control's own name, as a screen reader would say it (data-tour-name, aria-label, aria-labelledby, its text). */
export function nameOf(el: HTMLElement, doc: Document = document): string {
  const own = el.getAttribute("data-tour-name") ?? el.getAttribute("aria-label");
  if (own?.trim()) return own.trim();
  const by = el.getAttribute("aria-labelledby");
  if (by) {
    const t = by.split(/\s+/).map((id) => doc.getElementById(id)?.textContent ?? "").join(" ").replace(/\s+/g, " ").trim();
    if (t) return t;
  }
  return (el.textContent ?? "").replace(/\s+/g, " ").trim().slice(0, 80);
}
const layerOpen = () => [...document.querySelectorAll(OPEN_LAYERS)].some((el) => !el.closest(".tour-layer") && rendered(el));
const boxOf = (r: DOMRect): Box => ({ left: r.left, top: r.top, width: r.width, height: r.height });
const sameMeasure = (a: Measure | null, b: Measure) =>
  !!a && JSON.stringify(a) === JSON.stringify(b);
const roomIdOf = (path: string) => canonId(/^\/r\/([^/]+)\/?$/.exec(path)?.[1]);

export function TourHost() {
  const { me, setTours } = useAuth();
  const loc = useLocation();
  const boot = useSyncExternalStore(bootGate.subscribe, bootGate.state, bootGate.state);
  const cut = useSyncExternalStore(cutGate.subscribe, cutGate.state, cutGate.state);
  const ready = useSyncExternalStore(tourStore.subscribe, tourStore.ready, tourStore.ready);
  const endedVersion = useSyncExternalStore(tourStore.subscribe, tourStore.version, tourStore.version);
  const [open, setOpen] = useState<OpenTour | null>(null);
  const [measure, setMeasure] = useState<Measure | null>(null);
  const [quiet, setQuiet] = useState<string>();
  const cardRef = useRef<HTMLDivElement>(null);
  const primaryRef = useRef<HTMLButtonElement>(null);
  const openedDrawer = useRef<DrawerName | null>(null);
  const focusAfter = useRef<string | null>(null);
  const runs = useRef(0);
  const base = useId();
  const ids = { title: `${base}-title`, text: `${base}-text`, step: `${base}-step`, lit: `${base}-lit` };

  const tour = tourForPath(loc.pathname);
  const pageReady = tour === "home" ? ready.home
    : tour === "room" ? !!ready.room && !ready.room.dm && ready.room.id === roomIdOf(loc.pathname)
    : tour === "agents" ? ready.agents : false;
  const loadGone = boot.phase === "off" || boot.phase === "gone";
  const cutGone = cut.phase === "off" || cut.phase === "gone";
  const seen = tour ? !!me?.tours?.[tour] : true;

  // Card #41: the page (by its history entry) on which the person last pressed or typed, outside a tour's card. A click
  // that leads to a new page is pressed on the old one (pointerdown comes before the navigation), so it never counts.
  const [actedOn, setActedOn] = useState<string | null>(null);
  const locKey = useRef(loc.key);
  locKey.current = loc.key;
  useEffect(() => {
    const act = (e: Event) => {
      if ((e.target as Element | null)?.closest?.(".tour-layer")) return;
      setActedOn(locKey.current);
    };
    document.addEventListener("pointerdown", act, true);
    document.addEventListener("keydown", act, true);
    return () => {
      document.removeEventListener("pointerdown", act, true);
      document.removeEventListener("keydown", act, true);
    };
  }, []);
  const acted = actedOn === loc.key;

  // Start: everything ready, then START_DELAY_MS, then (re)check for an open dialog or menu every half second.
  useEffect(() => {
    if (!tour || !shouldStart({
      tour, me, loadGone, cutGone, ready: pageReady, endedHere: tourStore.endedHere(), switchedOff: toursSwitchedOff(),
      dialogOpen: false, open: !!open, acted,
    })) return;
    const path = loc.pathname;
    let timer: ReturnType<typeof setTimeout>;
    const attempt = () => {
      if (layerOpen()) { timer = setTimeout(attempt, 500); return; }
      const steps = presentSteps(TOURS[tour], (mark) => !!findControl(mark));
      if (!worthShowing(steps)) return;
      setMeasure(null);
      setOpen({ tour, path, steps, index: 0, run: ++runs.current });
    };
    timer = setTimeout(attempt, START_DELAY_MS);
    return () => clearTimeout(timer);
  }, [tour, me?.id, seen, loadGone, cutGone, pageReady, endedVersion, !!open, loc.pathname, acted]); // eslint-disable-line react-hooks/exhaustive-deps

  const closeMyDrawer = () => {
    if (openedDrawer.current && tourStore.drawer() === openedDrawer.current) tourStore.setDrawer(null);
    openedDrawer.current = null;
  };

  // The open tour as of now, for the handlers (one ending per tour, whatever calls first).
  const openRef = useRef<OpenTour | null>(null);
  openRef.current = open;
  const finish = useCallback((how: TourEnd, onlyThis = false, focus = true) => {
    const cur = openRef.current;
    if (!cur) return;
    openRef.current = null;
    const patch = onlyThis ? { [cur.tour]: how } : endPatch(cur.tour, how);
    tourStore.endInTab(Object.keys(patch) as TourId[]); // this tab never shows them again, whatever the save does
    focusAfter.current = focus ? TOURS[cur.tour].endFocus : null;
    closeMyDrawer();
    setOpen(null);
    const who = me?.id;
    if (who) api.markTours(patch).then((t) => setTours(who, t), () => setQuiet(TOUR_WORDS.saveFailed));
  }, [me?.id, setTours]);

  // The page behind is inert while a card shows (as under the load screen).
  useLayoutEffect(() => {
    if (!open) return;
    const root = document.getElementById("root");
    if (!root) return;
    root.inert = true;
    return () => { root.inert = false; };
  }, [!!open]); // eslint-disable-line react-hooks/exhaustive-deps

  // After it ends: focus the page's heading (it is no longer inert by now).
  useEffect(() => {
    if (open || !focusAfter.current) return;
    const sel = focusAfter.current;
    focusAfter.current = null;
    requestAnimationFrame(() => document.querySelector<HTMLElement>(sel)?.focus());
  }, [open]);

  // Leaving the page while it shows (the browser's back button, a room deleted live): that tour only, skipped.
  useEffect(() => {
    if (open && loc.pathname !== open.path) finish("skipped", true, false);
  }, [loc.pathname]); // eslint-disable-line react-hooks/exhaustive-deps

  const step = open ? open.steps[open.index] : undefined;
  const mark = step?.variant.mark;

  // Each step: open (or close) the drawer it needs, bring the control into view, and focus the card's main button.
  useLayoutEffect(() => {
    if (!open || !step) return;
    const want = drawerFor(step.variant, innerWidth);
    const cur = tourStore.drawer();
    if (want && cur !== want) {
      tourStore.setDrawer(want);
      openedDrawer.current = want;
    } else if (!want) closeMyDrawer();
    // A control taller than half the screen is brought in by its start (its heading shows); anything else by the least
    // scroll that shows it.
    const reveal = () => {
      const el = mark ? findControl(mark) : null;
      if (!el) return;
      const tall = el.getBoundingClientRect().height > innerHeight / 2;
      el.scrollIntoView({ block: tall ? "start" : "nearest", inline: "nearest" });
    };
    reveal();
    const later = setTimeout(reveal, 250); // after a drawer's slide
    primaryRef.current?.focus({ preventScroll: true });
    return () => clearTimeout(later);
  }, [open?.run, open?.index]); // eslint-disable-line react-hooks/exhaustive-deps

  // Measure every frame while a card shows: the control (drawers slide, pages scroll, windows resize) and the card.
  useEffect(() => {
    if (!open) return;
    let raf = 0;
    let goneSince = 0;
    let last: Measure | null = null;
    const tick = () => {
      const el = mark ? findControl(mark) : null;
      if (mark && !el) {
        goneSince ||= performance.now();
        if (performance.now() - goneSince > GONE_MS) {
          // The control went: on to the next step, or done when it was the last.
          if (open.index >= open.steps.length - 1) finish("done");
          else setOpen((cur) => (cur ? { ...cur, index: cur.index + 1 } : cur));
          return;
        }
      } else goneSince = 0;
      const card = cardRef.current?.getBoundingClientRect();
      const next: Measure = {
        control: el ? boxOf(el.getBoundingClientRect()) : null,
        view: { width: innerWidth, height: innerHeight },
        card: { width: card?.width ?? 340, height: card?.height ?? 200 },
      };
      if (!sameMeasure(last, next)) { last = next; setMeasure(next); }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [open?.run, open?.index]); // eslint-disable-line react-hooks/exhaustive-deps

  // Escape skips; Tab and Shift+Tab stay among the card's buttons (caught first, before the page's own keys).
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      const act = keyAction(e.key, e.shiftKey);
      if (act === "skip") {
        e.preventDefault();
        e.stopPropagation();
        finish("skipped");
      } else if (act === "tab" || act === "tab-back") {
        const buttons = [...(cardRef.current?.querySelectorAll<HTMLButtonElement>("button") ?? [])];
        if (!buttons.length) return;
        e.preventDefault();
        const i = trapTab(buttons.length, buttons.indexOf(document.activeElement as HTMLButtonElement), act === "tab-back", buttons.map((b) => b.disabled));
        buttons[i]?.focus();
      }
    };
    document.addEventListener("keydown", onKey, true);
    return () => document.removeEventListener("keydown", onKey, true);
  }, [!!open, finish]); // eslint-disable-line react-hooks/exhaustive-deps

  // The quiet line leaves by itself.
  useEffect(() => {
    if (!quiet) return;
    const t = setTimeout(() => setQuiet(undefined), QUIET_MS);
    return () => clearTimeout(t);
  }, [quiet]);

  if (typeof document === "undefined") return null;
  const quietLine = quiet ? (
    <div className="tour-quiet" role="status">
      <span>{quiet}</span>
      <button type="button" className="iconbtn" aria-label={TOUR_WORDS.dismiss} onClick={() => setQuiet(undefined)}>✕</button>
    </div>
  ) : null;
  if (!open || !step) return quietLine ? createPortal(quietLine, document.body) : null;

  const view = measure?.view ?? { width: innerWidth, height: innerHeight };
  const lit = measure?.control && mark ? lightBox(measure.control, view) : null;
  const place = cardPlace(mark ? measure?.control ?? null : null, view, measure?.card ?? { width: 340, height: 200 });
  // Until the first measure the card is see-through (not hidden: its button must take the focus at once).
  const style: CSSProperties = { left: place.left, top: place.top, width: place.width, opacity: measure ? 1 : 0 };
  const el = mark ? findControl(mark) : null;
  const count = open.steps.length;
  const go = (d: 1 | -1) => setOpen((cur) => (cur ? { ...cur, index: Math.max(0, Math.min(cur.steps.length - 1, cur.index + d)) } : cur));

  return createPortal(
    <div className={`tour-layer${lit ? "" : " is-dim"}`} data-tour-open={open.tour} data-tour-step={step.id} data-tour-mark={mark ?? ""}>
      {lit && <div className="tour-light" style={{ left: lit.left, top: lit.top, width: lit.width, height: lit.height }} />}
      <TourCard
        key={`${open.run}-${open.index}`}
        ids={ids}
        title={step.variant.title}
        text={step.variant.text}
        litName={el ? nameOf(el) : undefined}
        index={open.index}
        count={count}
        primary={primaryWord(open.index, count, !open.steps[0].variant.mark)}
        place={{ kind: place.kind, style }}
        cardRef={cardRef}
        primaryRef={primaryRef}
        onNext={() => (open.index >= count - 1 ? finish("done") : go(1))}
        onBack={() => go(-1)}
        onSkip={() => finish("skipped")}
      />
      {quietLine}
    </div>,
    document.body,
  );
}
