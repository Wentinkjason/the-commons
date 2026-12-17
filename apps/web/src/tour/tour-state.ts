// What: the first-time tour's pure rules (FIRST-TIME-TOUR-SPEC T2): which tour a page has, when one may start, which
// steps are on the page (renumbered, never a light around nothing), what an ending writes, the keyboard (Escape skips,
// Tab stays among the card's buttons), where the light and the card go (beside the control on a wide screen, a sheet
// at the top or bottom of a phone that never covers it when it can help it).
// Why: tested without a browser (tour/tour-state.test.ts); TourHost.tsx only measures the page and calls these.
// How to tell it works: `npm test -w apps/web -- tour-state`; e2e/tour.mjs checks the same rules on the real page.
// What makes it stale: a fourth tour's page, the shell's drawer widths (760 and 1100 px, styles.css), or the owner
// changing what SKIP ends (tours.ts SKIP_ENDS).
import type { Me, TourEnd, TourId, ToursPatch } from "@commons/shared";
import { SKIP_ENDS, TOUR_WORDS, type TourDef, type TourVariant } from "./tours";

/** The tour a page has: home on "/", the room tour on a room's chat (/r/:id), My agents on /agents. */
export function tourForPath(path: string): TourId | undefined {
  if (path === "/") return "home";
  if (/^\/r\/[^/]+\/?$/.test(path)) return "room";
  if (/^\/agents\/?$/.test(path)) return "agents";
  return undefined;
}

export interface StartAsk {
  /** The page's tour (tourForPath). */
  tour: TourId | undefined;
  me?: Pick<Me, "id" | "tours">;
  /** The load screen is off or gone (never under it). */
  loadGone: boolean;
  /** No cutscene is showing. */
  cutGone: boolean;
  /** The page said its data is in (tour-store: home's rooms, the room, the agents list). */
  ready: boolean;
  /** Tours this tab already ended (a failed save still ends it here). */
  endedHere: ReadonlySet<TourId>;
  /** The browser checks' switch (tour-store toursSwitchedOff): no tour at all. */
  switchedOff: boolean;
  /** A dialog, menu or picture viewer is open on the page: wait until it closes. */
  dialogOpen: boolean;
  /** A tour is showing already (one at a time). */
  open: boolean;
  /**
   * UX walk card #41 (2026-12-17): the person has already pressed or typed on this page (since arriving at it). The tour
   * waits for their next visit instead of dimming the page under a click: its first click on + NEW AGENT opened only
   * the tour.
   */
  acted?: boolean;
}

/** Whether the page's tour may start now. */
export function shouldStart(a: StartAsk): boolean {
  if (!a.tour || !a.me || a.switchedOff || a.open) return false;
  if (a.me.tours[a.tour]) return false; // ended on some device
  if (a.endedHere.has(a.tour)) return false;
  if (a.acted) return false;
  return a.loadGone && a.cutGone && a.ready && !a.dialogOpen;
}

export interface ShownStep { id: string; variant: TourVariant }

/** The steps whose control is on the page (the first present variant of each), in order; a centred step always is. */
export function presentSteps(def: TourDef, isShown: (mark: string) => boolean): ShownStep[] {
  const out: ShownStep[] = [];
  for (const step of def.steps) {
    const v = step.variants.find((x) => !x.mark || isShown(x.mark));
    if (v) out.push({ id: step.id, variant: v });
  }
  return out;
}

/** Whether a tour is worth starting: at least one step lights something. */
export const worthShowing = (steps: readonly ShownStep[]) => steps.some((s) => !!s.variant.mark);

/** What an ending writes: DONE ends that tour; SKIP (or Escape, or leaving the page) every tour in SKIP_ENDS. */
export function endPatch(tour: TourId, how: TourEnd, skipEnds: readonly TourId[] = SKIP_ENDS): ToursPatch {
  if (how === "done") return { [tour]: "done" };
  const out: ToursPatch = { [tour]: "skipped" };
  for (const id of skipEnds) out[id] = "skipped";
  return out;
}

/** The main button's word: SHOW ME on a first step that lights nothing, DONE on the last, else NEXT. */
export function primaryWord(index: number, count: number, centredFirst: boolean): string {
  if (index >= count - 1) return TOUR_WORDS.done;
  if (index === 0 && centredFirst) return TOUR_WORDS.first;
  return TOUR_WORDS.next;
}

export type KeyAction = "skip" | "tab" | "tab-back" | null;
/** Escape skips; Tab and Shift+Tab move among the card's buttons (trapTab); anything else is the page's own. */
export function keyAction(key: string, shift: boolean): KeyAction {
  if (key === "Escape" || key === "Esc") return "skip";
  if (key === "Tab") return shift ? "tab-back" : "tab";
  return null;
}

/**
 * The next button for Tab (or Shift+Tab) among `count` buttons, wrapping, past disabled ones. `focused` -1: focus is
 * outside the card (Tab enters it at the first enabled button, Shift+Tab at the last).
 */
export function trapTab(count: number, focused: number, back: boolean, disabled: readonly boolean[] = []): number {
  const ok = (i: number) => !disabled[i];
  if (!Array.from({ length: count }, (_, i) => i).some(ok)) return -1;
  let i = focused < 0 ? (back ? count : -1) : focused;
  for (let n = 0; n < count; n++) {
    i = (i + (back ? -1 : 1) + count) % count;
    if (ok(i)) return i;
  }
  return focused;
}

/** #root is inert while a card shows (nothing behind it takes a click, a key or focus), and only then. */
export const inertWhile = (open: boolean) => open;

export interface Box { left: number; top: number; width: number; height: number }
export interface Size { width: number; height: number }
export const PHONE_MAX = 760;
export const GAP = 12;
export const EDGE = 8;
export const LIGHT_PAD = 6;

const right = (b: Box) => b.left + b.width;
const bottom = (b: Box) => b.top + b.height;
export function overlaps(a: Box, b: Box): boolean {
  return a.left < right(b) && b.left < right(a) && a.top < bottom(b) && b.top < bottom(a);
}

/** The control's box as seen: clamped to the screen. */
export function visiblePart(c: Box, view: Size): Box {
  const left = Math.max(0, c.left);
  const top = Math.max(0, c.top);
  return { left, top, width: Math.max(0, Math.min(view.width, right(c)) - left), height: Math.max(0, Math.min(view.height, bottom(c)) - top) };
}

/** The light: the control's visible box plus LIGHT_PAD on every side, kept 2 px inside the screen. */
export function lightBox(c: Box, view: Size): Box {
  const v = visiblePart(c, view);
  const left = Math.max(2, v.left - LIGHT_PAD);
  const top = Math.max(2, v.top - LIGHT_PAD);
  const r = Math.min(view.width - 2, right(v) + LIGHT_PAD);
  const b = Math.min(view.height - 2, bottom(v) + LIGHT_PAD);
  return { left, top, width: Math.max(0, r - left), height: Math.max(0, b - top) };
}

export type CardKind = "centre" | "sheet-top" | "sheet-bottom" | "below" | "above" | "right" | "left" | "corner";
export interface CardPlace { kind: CardKind; left: number; top: number; width: number }

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

/**
 * Where the card goes. Nothing lit: the middle of the screen. A phone (PHONE_MAX and narrower): a sheet across the
 * bottom, or across the top when the control sits where the bottom sheet would cover it (it is in the lower part of
 * the screen); a control too tall for either side keeps its start in view (the sheet covers its end). Wider: beside the light, never past the
 * screen's edge: to the right of a control in the left quarter (the spine and the list), else below it, above it, to
 * its right, its left, or the bottom-right corner when nothing else fits.
 */
export function cardPlace(control: Box | null, view: Size, card: Size): CardPlace {
  const phone = view.width <= PHONE_MAX;
  const width = phone ? view.width - 2 * EDGE : Math.min(card.width, view.width - 2 * EDGE);
  const h = card.height;
  if (!control) {
    return { kind: "centre", left: (view.width - width) / 2, top: Math.max(EDGE, (view.height - h) / 2), width };
  }
  const lit = lightBox(control, view);
  if (phone) {
    const below = view.height - bottom(lit) - EDGE;
    const above = lit.top - EDGE;
    const need = h + GAP;
    // Too tall for either side (YOUR ROOMS with eight rooms, the members drawer): keep its start in view (its heading)
    // and cover its end: the bottom sheet, unless the control starts in the lower part of the screen.
    const toTop = below >= need ? false : above >= need ? true : lit.top > view.height * 0.45;
    return { kind: toTop ? "sheet-top" : "sheet-bottom", left: EDGE, top: toTop ? EDGE : view.height - h - EDGE, width };
  }
  const fitsBelow = bottom(lit) + GAP + h <= view.height - EDGE;
  const fitsAbove = lit.top - GAP - h >= EDGE;
  const fitsRight = right(lit) + GAP + width <= view.width - EDGE;
  const fitsLeft = lit.left - GAP - width >= EDGE;
  const across = clamp(lit.left, EDGE, view.width - width - EDGE);
  const down = clamp(lit.top, EDGE, view.height - h - EDGE);
  if (fitsRight && right(lit) < view.width * 0.25) return { kind: "right", left: right(lit) + GAP, top: down, width };
  if (fitsBelow) return { kind: "below", left: across, top: bottom(lit) + GAP, width };
  if (fitsAbove) return { kind: "above", left: across, top: lit.top - GAP - h, width };
  if (fitsRight) return { kind: "right", left: right(lit) + GAP, top: down, width };
  if (fitsLeft) return { kind: "left", left: lit.left - GAP - width, top: down, width };
  return { kind: "corner", left: view.width - width - EDGE, top: view.height - h - EDGE, width };
}

/** Which drawer a step needs open at this width (none on a screen wide enough to show the control in place). */
export function drawerFor(v: TourVariant, viewWidth: number): "rooms" | "members" | null {
  if (v.drawer === "rooms" && viewWidth <= PHONE_MAX) return "rooms";
  if (v.drawer === "members" && viewWidth <= 1100) return "members";
  return null;
}
