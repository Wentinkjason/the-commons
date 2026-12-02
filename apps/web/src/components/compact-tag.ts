// What: when the room header's PUBLIC / PRIVATE tag shrinks to an icon (PHASE1-SPEC S2 "Public rooms", repair
// 2026-12-02): when the tag sits beside the room's name and the name would show fewer than NAME_MIN_CHARS characters
// with the full tag, the tag becomes an icon (its words stay in the tooltip and the accessible name). Stacked under the
// name (narrow phones) the tag costs the name nothing, so it stays in words.
// Why: a verifier saw the header cut a room's name to a few characters at 344 and 768 with the tag beside it.
// How to tell it works: components/compact-tag.test.ts (the rule); e2e/public-rooms.mjs measures the name's visible
// characters at the five widths with 14-, 40- and 80-character names.
// What makes it stale: the header font stops being monospace (the character count is width / average glyph width), or
// the tag moves out of the header.
import { useLayoutEffect, useRef, useState, type RefObject } from "react";

/** The fewest characters of a room's name the header should show (an ellipsis counts as one). */
export const NAME_MIN_CHARS = 12;

export interface TagFit {
  /** Characters in the name as written ("#" included). */
  nameChars: number;
  /** How many of them the name's box shows now. */
  visibleChars: number;
  /** The tag is an icon now. */
  compact: boolean;
  /** The tag sits on the name's line (not stacked under it). */
  sameRow: boolean;
  /** How many more characters the full tag would take than the icon does (known once it has been measured). */
  fullTagExtraChars: number;
}

/** Should the tag be an icon? Hysteresis-free: in icon form it returns to words only when the words would fit. */
export function tagShouldBeCompact(f: TagFit): boolean {
  if (!f.sameRow || f.nameChars <= 0) return false;
  const want = Math.min(NAME_MIN_CHARS, f.nameChars);
  const slack = 0.25; // sub-pixel rounding
  if (!f.compact) return f.visibleChars + slack < want;
  return f.visibleChars - f.fullTagExtraChars + slack < want;
}

/**
 * Watch the header (`head`: its `.name` and `.vis-tag`) and say whether the tag should be an icon. Re-measured when the
 * header resizes and when the name or the visibility changes.
 */
export function useCompactTag(head: RefObject<HTMLElement>, name: string, visibility: string): boolean {
  const [compact, setCompact] = useState(false);
  const fullTagWidth = useRef(0);
  const compactRef = useRef(compact);
  compactRef.current = compact;
  useLayoutEffect(() => {
    const el = head.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const measure = () => {
      const nameEl = el.querySelector<HTMLElement>(".name");
      const tagEl = el.querySelector<HTMLElement>(".vis-tag");
      if (!nameEl || !tagEl) return;
      const chars = (nameEl.textContent ?? "").length;
      if (!chars || !nameEl.scrollWidth) return;
      const charW = nameEl.scrollWidth / chars;
      const nb = nameEl.getBoundingClientRect();
      const tb = tagEl.getBoundingClientRect();
      if (!compactRef.current) fullTagWidth.current = tb.width;
      const next = tagShouldBeCompact({
        nameChars: chars,
        visibleChars: nameEl.clientWidth / charW,
        compact: compactRef.current,
        sameRow: tb.top < nb.bottom && tb.bottom > nb.top,
        fullTagExtraChars: Math.max(0, fullTagWidth.current - tb.width) / charW,
      });
      if (next !== compactRef.current) setCompact(next);
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [head, name, visibility, compact]);
  return compact;
}
