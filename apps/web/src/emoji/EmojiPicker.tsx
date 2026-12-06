// What: the full emoji picker MORE opens from a message's quick reaction row (MessageActions.tsx). A search box (name
// and keyword: "poop" finds 💩), a skin-tone choice, the groups' buttons, RECENTLY USED first (this device), then
// every group, and a line naming the emoji under the pointer or the focus. From 641 px it is a NON-MODAL popover by
// the MORE button (no scrim, no aria-modal: the page stays usable; a press outside closes it; Tab past either end goes
// back to MORE, the row staying open); at 640 and under a MODAL sheet from the bottom of the screen over a scrim (Tab
// goes round inside; a tap on the scrim closes it; the phone's back button closes it, and closing it any way takes
// its history entry back). Escape closes either; picking closes it too (the room's toggleReaction, as a quick-row tap).
// Card #18 (review): no close leaves the focus on a node it removes (MessageActions.tsx closeMore / leaveMore).
// Keyboard: the search box first (on a mouse screen; a touch screen keeps the keyboard down until the box is tapped);
// Down or Tab into the grid; the arrow keys move (emoji-core.ts moveInGrid), Home and End; Enter or Space picks;
// Enter in the search box picks the first result; Up from the grid's first row is the search box again. Each emoji
// button is labelled with its name ("pile of poo"; "thumbs up: medium skin tone"), and one I have on the message
// already is pressed (picking it takes it back); the pressed state is the full picker's alone (the quick row's six
// are plain menu items, as before).
// Drawing: a group's buttons are drawn when it comes within about a screen of the view (an IntersectionObserver; until
// then a block of its height under its heading), because the first open drew all ~1,900 colour glyphs at once and
// spent about 0.9 s in layout (headless Chrome, Windows); the groups are memoized, so the pointer moving over the grid
// redraws only the name line. Where there is no IntersectionObserver every group is drawn at once.
// Why: the owner (Ren's Place 2026-12-05 23:29), six emoji "seems antiquated... I don't even get a poop emoji."
// This module and emoji-data.json are one chunk of their own, fetched only when MORE is opened
// (src/model/chunks.test.ts holds that).
// How to tell it works: e2e/room-page.mjs step 8 (1440 and 390, search "poop", live on the other page, toggle off,
// the keyboard path, the cap's words); src/emoji/emoji-picker.test.tsx; src/emoji/emoji-core.test.ts.
// What makes it stale: a second place that reacts (forum posts, card comments) wanting this picker; the feed's markup.
import { memo, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent } from "react";
import { createPortal } from "react-dom";
import raw from "./emoji-data.json";
import {
  TONE_NAMES, emojiName, moveInGrid, readEmojiData, readRecents, readTone, rememberRecent, saveTone, searchEmoji, shown, withTone,
  type EmojiDataFile, type EmojiItem, type Tone,
} from "./emoji-core";
import "./EmojiPicker.css";

export const EMOJI_DATA = readEmojiData(raw as EmojiDataFile);

const GROUP_ICONS: Record<string, string> = {
  "smileys-emotion": "😀", "people-body": "👋", "animals-nature": "🐻", "food-drink": "🍔", "travel-places": "✈️",
  activities: "⚽", objects: "💡", symbols: "🔣", flags: "🏳️",
};
const RECENT_ICON = "🕘";
const TONES: Tone[] = [0, 1, 2, 3, 4, 5];
/** At and under this width the picker is a sheet from the bottom. */
export const SHEET_MAX = 640;
const POP_W = 360;
const POP_H = 420;

export interface EmojiPickerProps {
  /** The MORE button (the popover sits by it). */
  anchor: HTMLElement | null;
  /** The reactions I have on this message already (picking one of them takes it back). */
  mine: readonly string[];
  /** The dialog's name: "More reactions for Avery's message". */
  label: string;
  onPick(emoji: string): void;
  /** Escape, a tap outside, or back: the picker and the quick row close. `outside`: a press outside the popover. */
  onClose(how?: "outside"): void;
  /**
   * The popover only (card #18, non-modal): the focus left it. `toMore`: by Tab past either end, so MORE takes the focus;
   * otherwise it went somewhere on the page, and keeps it. The quick row stays open.
   */
  onLeave(toMore: boolean): void;
}

interface Entry { e: string; item: EmojiItem; tone: Tone }
interface Section { key: string; name: string; icon?: string; entries: Entry[] }

/**
 * The sheet's history entry, so the phone's back button closes it (PictureViewer's way, made safe; card #18). The entry
 * carries a token in history.state; `entry` holds it while the entry is ours to take back. Closing the sheet any way
 * takes it back with history.back(), but only while it is still on top: if the app moved to another page meanwhile,
 * back() would take the person off that page, so the spent entry is left and passed over instead (one Back from the
 * new page lands on it and goes straight on, so Back never skips a page and never stops on nothing).
 */
let mounted = 0;
let entry: string | undefined;
const stateToken = () => (history.state as { commonsEmoji?: unknown } | null)?.commonsEmoji;
const entryOnTop = () => entry !== undefined && stateToken() === entry;
function passOver(token: string) {
  const onPop = () => {
    if (stateToken() !== token) return;
    removeEventListener("popstate", onPop);
    history.back();
  };
  addEventListener("popstate", onPop);
}
function pushEntry() {
  if (entryOnTop()) return;
  entry = `e${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
  history.pushState({ ...(history.state ?? {}), commonsEmoji: entry }, "");
}
/** After the last picker closes: take the entry back if it is on top, or pass over it later. */
function dropEntry() {
  if (mounted || entry === undefined) return;
  const token = entry;
  entry = undefined;
  if (stateToken() === token) history.back();
  else passOver(token);
}

const sheetNow = () => typeof innerWidth === "number" && innerWidth <= SHEET_MAX;
const touchNow = () => typeof matchMedia === "function" && matchMedia("(hover: none)").matches;

function popoverStyle(anchor: HTMLElement | null): CSSProperties {
  const h = Math.min(POP_H, innerHeight - 16);
  const r = anchor?.getBoundingClientRect();
  if (!r) return { left: Math.max(8, (innerWidth - POP_W) / 2), top: Math.max(8, (innerHeight - h) / 2), height: h };
  const left = Math.min(Math.max(8, r.right - POP_W), innerWidth - POP_W - 8);
  let top: number;
  if (r.bottom + 4 + h <= innerHeight - 8) top = r.bottom + 4;
  else if (r.top - 4 - h >= 8) top = r.top - 4 - h;
  else top = Math.max(8, innerHeight - h - 8);
  return { left: Math.max(8, left), top, height: h };
}

interface SectionProps {
  s: Section;
  /** The flat index of its first emoji. */
  start: number;
  /** The roving tab stop's index inside this section, or -1. */
  activeAt: number;
  mine: ReadonlySet<string>;
  cols: number;
  cellPx: number;
  drawn: boolean;
  nameId: string;
  onPick(x: Entry): void;
  onHover(x: Entry | undefined): void;
  onActive(i: number): void;
}

const EmojiSection = memo(function EmojiSection({ s, start, activeAt, mine, cols, cellPx, drawn, nameId, onPick, onHover, onActive }: SectionProps) {
  const rows = Math.ceil(s.entries.length / cols);
  return (
    <section data-section={s.key} className="emoji-section" aria-labelledby={nameId}>
      <h3 className="emoji-section-name pix" id={nameId}>{s.name.toUpperCase()}</h3>
      {!s.entries.length ? (
        <p className="emoji-none muted">Nothing matches. Try another word, like "heart" or "party".</p>
      ) : !drawn ? (
        <div className="emoji-later" style={{ height: rows * cellPx }} />
      ) : (
        <div className="emoji-grid" role="group" aria-labelledby={nameId} style={{ gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))` }}>
          {s.entries.map((x, k) => {
            const pressed = mine.has(x.e);
            return (
              <button
                key={x.e}
                type="button"
                className={`emoji-cell${pressed ? " is-mine" : ""}`}
                data-i={start + k}
                tabIndex={k === activeAt ? 0 : -1}
                aria-label={emojiName(x.item, x.tone)}
                aria-pressed={pressed}
                onClick={() => onPick(x)}
                onFocus={() => onActive(start + k)}
                onMouseEnter={() => onHover(x)}
              >
                {x.e}
              </button>
            );
          })}
        </div>
      )}
    </section>
  );
});

export default function EmojiPicker({ anchor, mine, label, onPick, onClose, onLeave }: EmojiPickerProps) {
  const data = EMOJI_DATA;
  const [query, setQuery] = useState("");
  const [tone, setTone] = useState<Tone>(() => readTone());
  const [toneOpen, setToneOpen] = useState(false);
  const [recents] = useState(() => readRecents(data));
  const [active, setActive] = useState(0);
  const [hover, setHover] = useState<Entry>();
  const [cols, setCols] = useState(8);
  const [sheet, setSheet] = useState(sheetNow);
  const [pos, setPos] = useState<CSSProperties>(() => popoverStyle(anchor));
  const [current, setCurrent] = useState<string>();
  const [catAt, setCatAt] = useState(0);
  // Sections whose buttons are drawn (all of them where nothing can tell what is near the view).
  const [drawn, setDrawn] = useState<ReadonlySet<string> | "all">(() => (typeof IntersectionObserver === "undefined" ? "all" : new Set(["recent", "results", data.groups[0]?.key ?? ""])));
  const box = useRef<HTMLDivElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const toneBtn = useRef<HTMLButtonElement>(null);
  const pendingFocus = useRef<number>();
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  const leaveRef = useRef(onLeave);
  leaveRef.current = onLeave;
  const id = useId();
  const mineKey = mine.join("\u0000");
  const mineSet = useMemo(() => new Set(mineKey ? mineKey.split("\u0000") : []), [mineKey]);
  const cellPx = touchNow() ? 44 : 40;

  const sections: Section[] = useMemo(() => {
    if (query.trim()) {
      const found = searchEmoji(data, query).map((item) => ({ e: shown(item, tone), item, tone }));
      return [{ key: "results", name: "Search results", entries: found }];
    }
    const recent = recents.map((e) => ({ e, ...data.lookup.get(e)! })).filter((x) => x.item);
    const groups = data.groups.map((g) => ({ key: g.key, name: g.name, icon: GROUP_ICONS[g.key], entries: g.items.map((item) => ({ e: shown(item, tone), item, tone })) }));
    return recent.length ? [{ key: "recent", name: "Recently used", icon: RECENT_ICON, entries: recent }, ...groups] : groups;
  }, [data, query, tone, recents]);
  const sizes = useMemo(() => sections.map((s) => s.entries.length), [sections]);
  const starts = useMemo(() => sizes.map((_, k) => sizes.slice(0, k).reduce((a, b) => a + b, 0)), [sizes]);
  const flat = useMemo(() => sections.flatMap((s) => s.entries), [sections]);
  const sectionsRef = useRef(sections);
  sectionsRef.current = sections;
  const searching = !!query.trim();
  const cats = useMemo(() => [
    ...(recents.length ? [{ key: "recent", name: "Recently used", icon: RECENT_ICON }] : []),
    ...data.groups.map((g) => ({ key: g.key, name: g.name, icon: GROUP_ICONS[g.key] })),
  ], [data, recents]);
  const isDrawn = (key: string) => drawn === "all" || drawn.has(key);
  const draw = useCallback((keys: string[]) => {
    setDrawn((d) => (d === "all" || keys.every((k) => d.has(k)) ? d : new Set([...d, ...keys])));
  }, []);

  // Open: focus (the search box on a mouse screen; the dialog itself on a touch one, so no keyboard pops up), and Back.
  useEffect(() => {
    if (touchNow()) box.current?.focus({ preventScroll: true });
    else search.current?.focus({ preventScroll: true });
    mounted++;
    // Back popped our entry: the sheet closes, and there is nothing left to take back.
    const onPop = () => { if (entry === undefined || stateToken() === entry) return; entry = undefined; closeRef.current(); };
    addEventListener("popstate", onPop);
    return () => {
      mounted--;
      removeEventListener("popstate", onPop);
      setTimeout(dropEntry, 0); // a StrictMode remount or the next picker opening at once keeps the entry
    };
  }, []);
  // The sheet (and only the sheet) has a history entry; one opened as a popover gets it if the window narrows.
  useEffect(() => { if (sheet) pushEntry(); }, [sheet]);

  // The popover is not modal (card #18): the page stays usable, a press outside closes it, and the focus may leave.
  useEffect(() => {
    if (sheet) return;
    const row = anchor?.closest(".msg-actions");
    const inside = (n: EventTarget | null) => n instanceof Node && (!!box.current?.contains(n) || !!row?.contains(n));
    const onDown = (e: Event) => { if (!inside(e.target)) closeRef.current("outside"); };
    // Focus moved out by other means (a screen reader's cursor, a script): close the popover, the focus stays put.
    const onFocusOut = (e: FocusEvent) => { if (e.relatedTarget && !inside(e.relatedTarget)) leaveRef.current(false); };
    const el = box.current;
    document.addEventListener("pointerdown", onDown, true);
    el?.addEventListener("focusout", onFocusOut);
    return () => { document.removeEventListener("pointerdown", onDown, true); el?.removeEventListener("focusout", onFocusOut); };
  }, [sheet, anchor]);
  useEffect(() => {
    const onResize = () => { setSheet(sheetNow()); setPos(popoverStyle(anchor)); };
    addEventListener("resize", onResize);
    // A phone's keyboard: keep the sheet above it.
    const vv = typeof visualViewport === "undefined" ? undefined : visualViewport ?? undefined;
    const onVv = () => {
      if (!vv || !box.current) return;
      const kb = Math.max(0, innerHeight - vv.height - vv.offsetTop);
      box.current.style.setProperty("--emoji-kb", `${Math.round(kb)}px`);
    };
    vv?.addEventListener("resize", onVv);
    return () => { removeEventListener("resize", onResize); vv?.removeEventListener("resize", onVv); };
  }, [anchor]);

  // The grid's columns follow its width (40 px cells with a mouse, 44 with a finger).
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const measure = () => { const w = el.clientWidth - 12; if (w > 0) setCols(Math.max(5, Math.floor(w / cellPx))); };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [sheet, cellPx]);

  // A group is drawn when it comes within about a screen of the view.
  useEffect(() => {
    const el = scroller.current;
    if (!el || drawn === "all") return;
    const io = new IntersectionObserver((seen) => {
      const keys = seen.filter((x) => x.isIntersecting).map((x) => (x.target as HTMLElement).dataset.section ?? "");
      if (keys.length) draw(keys);
    }, { root: el, rootMargin: "400px 0px" });
    for (const s of el.querySelectorAll("[data-section]")) io.observe(s);
    return () => io.disconnect();
  }, [sections, draw, drawn === "all"]);

  useEffect(() => { setActive(0); scroller.current?.scrollTo?.({ top: 0 }); }, [query]);

  const button = (i: number) => scroller.current?.querySelector<HTMLButtonElement>(`[data-i="${i}"]`);
  const focusNow = (b: HTMLButtonElement) => { b.focus({ preventScroll: true }); b.scrollIntoView?.({ block: "nearest" }); };
  function focusAt(i: number) {
    setActive(i);
    const b = button(i);
    if (b) { focusNow(b); return; }
    // Its group isn't drawn yet (End, or Down into a far group): draw it, then focus.
    const k = starts.findIndex((st, n) => i >= st && i < st + sizes[n]);
    if (k >= 0) draw([sections[k].key]);
    pendingFocus.current = i;
  }
  useEffect(() => {
    if (pendingFocus.current === undefined) return;
    const b = button(pendingFocus.current);
    if (b) { pendingFocus.current = undefined; focusNow(b); }
  });

  const pickRef = useRef<(x: Entry) => void>(() => undefined);
  pickRef.current = (x: Entry) => {
    if (!mineSet.has(x.e)) rememberRecent(x.e, data);
    onPick(x.e);
  };
  const pick = useCallback((x: Entry) => pickRef.current(x), []);

  function onGridKey(e: KeyboardEvent<HTMLDivElement>) {
    const t = e.target as HTMLElement;
    if (!t.dataset.i) return;
    const to = moveInGrid(sizes, Number(t.dataset.i), e.key, cols);
    if (to === undefined) return;
    e.preventDefault();
    if (to === "search") { search.current?.focus(); return; }
    focusAt(to);
  }

  function onSearchKey(e: KeyboardEvent<HTMLInputElement>) {
    if (e.key === "ArrowDown" && flat.length) { e.preventDefault(); focusAt(Math.min(active, flat.length - 1)); }
    else if (e.key === "Enter" && !e.nativeEvent.isComposing && searching && flat.length) { e.preventDefault(); pick(flat[0]); }
  }

  function onBoxKey(e: KeyboardEvent<HTMLDivElement>) {
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation(); // the quick row's own Escape, and anything under it, stay out of it
      if (toneOpen) { setToneOpen(false); toneBtn.current?.focus(); return; }
      onClose();
      return;
    }
    if (e.key === "Tab" && box.current) {
      const list = [...box.current.querySelectorAll<HTMLElement>("input, button:not([tabindex='-1'])")].filter((x) => x.getClientRects().length);
      if (!list.length) return;
      const first = list[0];
      const last = list[list.length - 1];
      const out = e.shiftKey ? document.activeElement === first || document.activeElement === box.current : document.activeElement === last;
      if (!out) return;
      e.preventDefault();
      // The sheet is modal: Tab goes round inside it. The popover is not: Tab past either end goes back to MORE (in
      // the quick row, which stays), the trigger it came from, never past the portal to the end of the page.
      if (!sheet) leaveRef.current(true);
      else (e.shiftKey ? last : first).focus();
    }
  }

  function chooseTone(t: Tone, close: boolean) {
    setTone(t);
    saveTone(t);
    if (close) { setToneOpen(false); toneBtn.current?.focus(); }
  }

  function onToneKey(e: KeyboardEvent<HTMLDivElement>) {
    const d = e.key === "ArrowRight" || e.key === "ArrowDown" ? 1 : e.key === "ArrowLeft" || e.key === "ArrowUp" ? -1 : 0;
    if (!d) return;
    e.preventDefault();
    const t = ((tone + d + 6) % 6) as Tone;
    chooseTone(t, false);
    box.current?.querySelector<HTMLButtonElement>(`[data-tone="${t}"]`)?.focus();
  }

  function jump(key: string) {
    if (searching) { setQuery(""); requestAnimationFrame(() => jumpNow(key)); return; }
    jumpNow(key);
  }
  function jumpNow(key: string) {
    const el = scroller.current;
    const sec = el?.querySelector<HTMLElement>(`[data-section="${key}"]`);
    if (!el || !sec) return;
    el.scrollTop = sec.offsetTop; // the scroller is the sections' offsetParent (position: relative)
    const list = sectionsRef.current;
    const k = list.findIndex((s) => s.key === key);
    if (k >= 0) setActive(list.slice(0, k).reduce((a, s) => a + s.entries.length, 0)); // Tab into the grid lands on its first emoji
    draw([key]);
    setCurrent(key);
  }

  function onCatKey(e: KeyboardEvent<HTMLDivElement>) {
    const d = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
    if (!d) return;
    e.preventDefault();
    const n = (catAt + d + cats.length) % cats.length;
    setCatAt(n);
    box.current?.querySelector<HTMLButtonElement>(`[data-cat="${cats[n].key}"]`)?.focus();
  }

  // Which group is in view (its button in the bar is marked).
  const raf = useRef(0);
  function onScroll() {
    cancelAnimationFrame(raf.current);
    raf.current = requestAnimationFrame(() => {
      const el = scroller.current;
      if (!el || searching) return;
      let at: string | undefined;
      for (const s of el.querySelectorAll<HTMLElement>("[data-section]")) if (s.offsetTop <= el.scrollTop + 8) at = s.dataset.section;
      setCurrent(at);
    });
  }
  useEffect(() => () => cancelAnimationFrame(raf.current), []);

  const preview = hover ?? flat[active];
  const found = searching ? (flat.length ? `${flat.length} emoji found.` : `No emoji found for "${query.trim()}".`) : "";

  const picker = (
      <div
        ref={box}
        className={`emoji-picker${sheet ? " is-sheet" : ""}`}
        role="dialog"
        aria-modal={sheet ? "true" : undefined}
        aria-label={label}
        tabIndex={-1}
        style={sheet ? undefined : pos}
        onKeyDown={onBoxKey}
      >
        <div className="emoji-head">
          <input
            ref={search}
            className="emoji-search"
            type="search"
            value={query}
            placeholder="Search emoji"
            aria-label="Search emoji"
            aria-describedby={`${id}-found`}
            autoComplete="off"
            enterKeyHint="search"
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={onSearchKey}
          />
          <button
            ref={toneBtn}
            type="button"
            className="emoji-tone-btn"
            aria-label={`Skin tone: ${TONE_NAMES[tone]}`}
            title="Skin tone"
            aria-expanded={toneOpen}
            onClick={() => setToneOpen((o) => !o)}
          >
            {withTone("✋", tone)}
          </button>
        </div>
        {toneOpen && (
          <div className="emoji-tones" role="radiogroup" aria-label="Skin tone" onKeyDown={onToneKey}>
            {TONES.map((t) => (
              <button
                key={t}
                type="button"
                role="radio"
                data-tone={t}
                aria-checked={tone === t}
                aria-label={TONE_NAMES[t]}
                tabIndex={tone === t ? 0 : -1}
                onClick={() => chooseTone(t, true)}
              >
                {withTone("✋", t)}
              </button>
            ))}
          </div>
        )}
        <div className="emoji-cats" role="toolbar" aria-label="Emoji groups" onKeyDown={onCatKey}>
          {cats.map((c, n) => (
            <button
              key={c.key}
              type="button"
              data-cat={c.key}
              aria-label={c.name}
              title={c.name}
              aria-current={!searching && (current ?? cats[0]?.key) === c.key ? "true" : undefined}
              tabIndex={n === catAt ? 0 : -1}
              onClick={() => { setCatAt(n); jump(c.key); }}
            >
              {c.icon}
            </button>
          ))}
        </div>
        <p id={`${id}-found`} className="emoji-found" role="status">{found}</p>
        <div ref={scroller} className="emoji-scroll" onKeyDown={onGridKey} onScroll={onScroll} onMouseLeave={() => setHover(undefined)}>
          {sections.map((s, k) => (
            <EmojiSection
              key={s.key}
              s={s}
              start={starts[k]}
              activeAt={active >= starts[k] && active < starts[k] + sizes[k] ? active - starts[k] : -1}
              mine={mineSet}
              cols={cols}
              cellPx={cellPx}
              drawn={isDrawn(s.key)}
              nameId={`${id}-${s.key}`}
              onPick={pick}
              onHover={setHover}
              onActive={setActive}
            />
          ))}
        </div>
        <div className="emoji-preview" aria-hidden="true">
          {preview ? <><span className="emoji-preview-glyph">{preview.e}</span><span className="emoji-preview-name">{emojiName(preview.item, preview.tone)}</span></> : <span className="muted">Pick an emoji</span>}
        </div>
      </div>
  );
  // The sheet sits on a scrim (a tap on it closes); the popover has none, so the page around it stays usable.
  return createPortal(
    sheet ? <div className="emoji-scrim is-sheet" onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>{picker}</div> : picker,
    document.body,
  );
}
