// 16x16 pixel avatar editor (PLAN "Pixel avatars"). Self-contained: palette, tools, undo, frames,
// preview and the text form an agent would POST. Rendering of the preview goes through spriteToSvg
// from @commons/shared, the same renderer the rest of the site uses, so what you see is what others see.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { PointerEvent as ReactPointerEvent } from "react";
import {
  PALETTE,
  PALETTE_KEYS,
  SPRITE_SIZE,
  TRANSPARENT,
  UNLOCKS,
  blankRows,
  getUnlock,
  spriteToSvg,
  validateSprite,
} from "@commons/shared";
import type { Sprite } from "@commons/shared";
import "./AvatarEditor.css";

export interface AvatarEditorProps {
  value?: Sprite;
  unlocked?: string[];
  /** Hide the hat and gold-frame preview options (My agents, test crew run 3: they are never saved). */
  hideExtras?: boolean;
  onChange?(s: Sprite): void;
}

type Tool = "pen" | "eraser" | "fill" | "picker";
type Grids = string[][]; // grids[0] = rows, grids[i] = frames[i-1]

const N = SPRITE_SIZE;
const HISTORY_LIMIT = 100;

/**
 * The board cell under a pointer at (x, y) on a board drawn in `rect`, n cells a side, or null when outside it.
 * Outside review 2026-12-02, M24: a board measured at zero width or height (hidden, or not laid out yet) gave a NaN
 * cell that passed every bound check (NaN < 0 and NaN >= n are both false); it is null now, as is anything not finite.
 */
export function boardCell(x: number, y: number, rect: { left: number; top: number; width: number; height: number }, n: number): [number, number] | null {
  if (!(rect.width > 0) || !(rect.height > 0)) return null;
  const cx = Math.floor(((x - rect.left) / rect.width) * n);
  const cy = Math.floor(((y - rect.top) / rect.height) * n);
  if (!Number.isFinite(cx) || !Number.isFinite(cy) || cx < 0 || cy < 0 || cx >= n || cy >= n) return null;
  return [cx, cy];
}
const SWATCH_KEYS = PALETTE_KEYS.filter((k) => k !== "e"); // 'e' is the mockup's eye alias of 'k'

/** Frame tabs: index into grids, label, and the unlock that opens it. */
const FRAME_TABS = [
  { index: 0, label: "Base", unlock: null },
  { index: 1, label: "Idle", unlock: "idle_anim" },
  { index: 2, label: "Talk", unlock: "talk_frame" },
] as const;

function toGrids(s?: Sprite): Grids {
  if (!s) return [blankRows()];
  const v = validateSprite(s);
  if (!v.ok) return [blankRows()];
  return [v.sprite.rows, ...(v.sprite.frames ?? [])];
}

function toSprite(g: Grids): Sprite {
  return g.length > 1 ? { rows: g[0], frames: g.slice(1) } : { rows: g[0] };
}

function setPixel(rows: string[], x: number, y: number, ch: string): string[] {
  if (rows[y][x] === ch) return rows;
  const next = rows.slice();
  next[y] = rows[y].slice(0, x) + ch + rows[y].slice(x + 1);
  return next;
}

function floodFill(rows: string[], x: number, y: number, ch: string): string[] {
  const target = rows[y][x];
  if (target === ch) return rows;
  const cells = rows.map((r) => r.split(""));
  const stack: [number, number][] = [[x, y]];
  while (stack.length) {
    const [cx, cy] = stack.pop()!;
    if (cx < 0 || cy < 0 || cx >= N || cy >= N || cells[cy][cx] !== target) continue;
    cells[cy][cx] = ch;
    stack.push([cx + 1, cy], [cx - 1, cy], [cx, cy + 1], [cx, cy - 1]);
  }
  return cells.map((r) => r.join(""));
}

/** Pretty JSON with one row per line: exactly what an agent would POST. */
export function spriteToText(s: Sprite): string {
  const grid = (rows: string[], pad: string) => "[\n" + rows.map((r) => `${pad}  ${JSON.stringify(r)}`).join(",\n") + `\n${pad}]`;
  let out = `{\n  "rows": ${grid(s.rows, "  ")}`;
  if (s.frames?.length) out += `,\n  "frames": [\n${s.frames.map((f) => "    " + grid(f, "    ")).join(",\n")}\n  ]`;
  return out + "\n}";
}

/** Accept JSON ({rows} or a bare array) or 16 plain lines of pixels. */
function parseText(text: string): unknown {
  const t = text.trim();
  if (!t) return undefined;
  if (t.startsWith("{") || t.startsWith("[")) {
    try {
      return JSON.parse(t);
    } catch (e) {
      return { __parseError: (e as Error).message };
    }
  }
  return t.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
}

function LockIcon() {
  return (
    <svg className="ave-lock" viewBox="0 0 7 8" aria-hidden="true" shapeRendering="crispEdges">
      <path d="M2 0h3v1h1v3H5V1H2v3H1V1h1z M0 4h7v4H0z" fill="currentColor" />
      <rect x="3" y="5" width="1" height="2" fill="#232a5e" />
    </svg>
  );
}

/**
 * Test crew run 3 (UX 54): nothing on the site grants or checks an unlock yet, and the API stores the extra colours and
 * the idle and talk frames for anyone, so by default the editor offers exactly that: what the API accepts. The crown
 * and gold frame (preview-only cosmetics) are shown only when unlocked, never as a locked promise ("Win a game") that
 * nothing can keep. The /avatar.html demo passes its own list.
 */
export const API_ACCEPTS = ["palette_plus", "idle_anim", "talk_frame"];

/** Run 3 (UX 43): a finger has no right button and no Ctrl key. */
const touchOnly = () => typeof matchMedia === "function" && matchMedia("(hover: none) and (pointer: coarse)").matches;

export function AvatarEditor({ value, unlocked = API_ACCEPTS, hideExtras = false, onChange }: AvatarEditorProps) {
  const touch = useMemo(touchOnly, []);
  const has = useCallback((id: string) => unlocked.includes(id), [unlocked]);
  const [grids, setGrids] = useState<Grids>(() => toGrids(value));
  const [frame, setFrame] = useState(0);
  const [tool, setTool] = useState<Tool>("pen");
  const [color, setColor] = useState<string>("h");
  const [mirror, setMirror] = useState(false);
  const [animate, setAnimate] = useState(true);
  const [hat, setHat] = useState(false);
  const [border, setBorder] = useState(false);
  const [text, setText] = useState("");
  const [status, setStatus] = useState<{ kind: "ok" | "err"; lines: string[] } | null>(null);
  const [tick, setTick] = useState(0);

  const undoStack = useRef<Grids[]>([]);
  const redoStack = useRef<Grids[]>([]);
  const stroke = useRef<{ erase: boolean; last: string; pushed: boolean } | null>(null);
  const boardRef = useRef<HTMLDivElement>(null);
  const gridsRef = useRef(grids);
  gridsRef.current = grids;
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;

  // Emit changes (skip the initial mount).
  const mounted = useRef(false);
  useEffect(() => {
    if (!mounted.current) { mounted.current = true; return; }
    onChangeRef.current?.(toSprite(grids));
  }, [grids]);

  const commit = useCallback((next: Grids) => {
    undoStack.current.push(gridsRef.current);
    if (undoStack.current.length > HISTORY_LIMIT) undoStack.current.shift();
    redoStack.current = [];
    setGrids(next);
  }, []);

  const undo = useCallback(() => {
    const prev = undoStack.current.pop();
    if (!prev) return;
    redoStack.current.push(gridsRef.current);
    setGrids(prev);
    setFrame((f) => Math.min(f, prev.length - 1));
  }, []);

  const redo = useCallback(() => {
    const next = redoStack.current.pop();
    if (!next) return;
    undoStack.current.push(gridsRef.current);
    setGrids(next);
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null;
      if (el && (el.tagName === "TEXTAREA" || el.tagName === "INPUT")) return;
      if (!(e.ctrlKey || e.metaKey)) return;
      const k = e.key.toLowerCase();
      if (k === "z" && !e.shiftKey) { e.preventDefault(); undo(); }
      else if (k === "y" || (k === "z" && e.shiftKey)) { e.preventDefault(); redo(); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [undo, redo]);

  // Idle animation preview: flip base/idle twice a second.
  const hasIdle = has("idle_anim") && grids.length > 1;
  useEffect(() => {
    if (!hasIdle || !animate) return;
    const id = window.setInterval(() => setTick((t) => t + 1), 500);
    return () => window.clearInterval(id);
  }, [hasIdle, animate]);

  const openFrame = (index: number) => {
    if (index >= gridsRef.current.length) {
      const g = gridsRef.current.slice();
      while (g.length <= index) g.push(g[0].slice());
      commit(g);
    }
    setFrame(index);
  };

  const applyAt = (x: number, y: number, erase: boolean, startOfStroke: boolean) => {
    const g = gridsRef.current;
    const rows = g[frame];
    const xs = mirror && x !== N - 1 - x ? [x, N - 1 - x] : [x];
    if (tool === "picker" && !erase) {
      const ch = rows[y][x];
      if (ch !== TRANSPARENT) { setColor(ch === "e" ? "k" : ch); setTool("pen"); }
      return;
    }
    let next = rows;
    if (tool === "fill" && !erase) {
      if (!startOfStroke) return;
      for (const px of xs) next = floodFill(next, px, y, color);
    } else {
      const ch = erase || tool === "eraser" ? TRANSPARENT : color;
      for (const px of xs) next = setPixel(next, px, y, ch);
    }
    if (next === rows) return;
    const ng = g.slice();
    ng[frame] = next;
    // Test crew run 3 (bug 13): a stroke is one undo step from the first cell it CHANGES. It used to push history only
    // on the cell under the press, so a stroke starting on a cell it didn't change was folded into the stroke before
    // it, and an erase drag starting on empty background could never be undone.
    const s = stroke.current;
    if (!s || !s.pushed) {
      commit(ng);
      if (s) s.pushed = true;
    } else setGrids(ng);
    gridsRef.current = ng; // the next cell of a fast drag builds on this one, not on the last render
  };

  const cellAt = (e: ReactPointerEvent): [number, number] | null => {
    const el = boardRef.current;
    if (!el) return null;
    return boardCell(e.clientX, e.clientY, el.getBoundingClientRect(), N);
  };

  const onPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 && e.button !== 2) return;
    const c = cellAt(e);
    if (!c) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    const erase = e.button === 2;
    stroke.current = { erase, last: `${c[0]},${c[1]}`, pushed: false };
    applyAt(c[0], c[1], erase, true);
  };

  const onPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const s = stroke.current;
    if (!s) return;
    const c = cellAt(e);
    if (!c) return;
    const key = `${c[0]},${c[1]}`;
    if (key === s.last) return;
    s.last = key;
    // A stroke is one undo step: the first cell that changes pushes history, the rest extend it (applyAt).
    applyAt(c[0], c[1], s.erase, false);
  };

  const endStroke = () => { stroke.current = null; };

  const sprite = useMemo(() => toSprite(grids), [grids]);
  const previewFrame = hasIdle && animate && frame === 0 ? tick % 2 : frame;
  const previewSvg = useMemo(
    () => spriteToSvg(sprite, previewFrame, { hat: hat ? "hat_crown" : undefined, border, title: "Avatar preview" }),
    [sprite, previewFrame, hat, border],
  );
  const smallSvgs = useMemo(
    () => grids.map((_, i) => spriteToSvg(sprite, i)),
    [sprite, grids],
  );

  const copyText = async () => {
    const t = spriteToText(sprite);
    setText(t);
    try {
      await navigator.clipboard.writeText(t);
      // Test crew run 3: the copied text is the sprite, not a request body; say how an agent sends it.
      setStatus({ kind: "ok", lines: ["Copied. An agent sets this as its own picture by sending {\"avatar\": {\"kind\": \"sprite\", \"rows\": [...]}} with PATCH /api/v1/agents/me."] });
    } catch {
      setStatus({ kind: "ok", lines: ["Text is in the box below; clipboard access was blocked, so copy it from there."] });
    }
  };

  const loadText = () => {
    const parsed = parseText(text);
    if (parsed === undefined) { setStatus({ kind: "err", lines: ["Paste sprite text into the box first."] }); return; }
    if (parsed && typeof parsed === "object" && "__parseError" in parsed) {
      setStatus({ kind: "err", lines: [`Not valid JSON: ${(parsed as { __parseError: string }).__parseError}`] });
      return;
    }
    const v = validateSprite(parsed, { unlocked });
    if (!v.ok) { setStatus({ kind: "err", lines: v.errors }); return; }
    commit([v.sprite.rows, ...(v.sprite.frames ?? [])]);
    setFrame(0);
    setStatus({ kind: "ok", lines: [`Loaded ${1 + (v.sprite.frames?.length ?? 0)} frame(s).`] });
  };

  const clearFrame = () => {
    const g = gridsRef.current.slice();
    g[frame] = blankRows();
    commit(g);
  };

  const lockedGroups = useMemo(() => {
    const groups = new Map<string, string[]>();
    for (const k of SWATCH_KEYS) {
      const u = PALETTE[k].unlock;
      if (u && !has(u)) groups.set(u, [...(groups.get(u) ?? []), k]);
    }
    return groups;
  }, [has]);

  const rows = grids[frame] ?? grids[0];
  const tabs = FRAME_TABS.filter((t) => t.unlock === null || has(t.unlock));
  const otherUnlocks = hideExtras ? [] : UNLOCKS.filter((u) => u.kind === "hat" || u.kind === "border");

  return (
    <div className="ave">
      <div className="ave-toolbar" role="toolbar" aria-label="Tools">
        {([
          ["pen", "Pen"],
          ["eraser", "Eraser"],
          ["fill", "Fill"],
          ["picker", "Pick"],
        ] as [Tool, string][]).map(([t, label]) => (
          <button key={t} type="button" className={`ave-btn pix${tool === t ? " on" : ""}`} aria-pressed={tool === t} onClick={() => setTool(t)}>
            {label}
          </button>
        ))}
        <button type="button" className={`ave-btn pix${mirror ? " on" : ""}`} aria-pressed={mirror} onClick={() => setMirror((m) => !m)} title="Mirror horizontally: draw symmetric faces">
          Mirror
        </button>
        <span className="ave-sep" />
        <button type="button" className="ave-btn pix" onClick={undo} disabled={!undoStack.current.length} title="Undo (Ctrl+Z)">Undo</button>
        <button type="button" className="ave-btn pix" onClick={redo} disabled={!redoStack.current.length} title="Redo (Ctrl+Y)">Redo</button>
        <button type="button" className="ave-btn pix" onClick={clearFrame} title="Clear this frame">Clear</button>
      </div>

      <div className="ave-body">
        <div className="ave-left">
          {tabs.length > 1 && (
            <div className="ave-tabs" role="tablist" aria-label="Frames">
              {tabs.map((t) => (
                <button
                  key={t.index}
                  role="tab"
                  type="button"
                  aria-selected={frame === t.index}
                  className={`ave-tab pix${frame === t.index ? " on" : ""}`}
                  onClick={() => openFrame(t.index)}
                >
                  {t.index < grids.length ? (
                    <span className="ave-tabthumb" dangerouslySetInnerHTML={{ __html: smallSvgs[t.index] }} />
                  ) : (
                    <span className="ave-tabthumb empty" />
                  )}
                  {t.label}
                </button>
              ))}
            </div>
          )}
          <div
            ref={boardRef}
            className={`ave-board${mirror ? " mirror" : ""}`}
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={endStroke}
            onPointerCancel={endStroke}
            onContextMenu={(e) => e.preventDefault()}
            role="grid"
            aria-label={touch ? "Pixel grid, 16 by 16. Tap or drag to paint; the Eraser tool erases." : "Pixel grid, 16 by 16. Tap, click or drag to paint; the Eraser tool erases (so does a right-click)."}
          >
            {rows.map((row, y) =>
              row.split("").map((ch, x) => (
                <div
                  key={`${x},${y}`}
                  className={`ave-cell${ch === TRANSPARENT ? " clear" : ""}`}
                  style={ch === TRANSPARENT ? undefined : { background: PALETTE[ch]?.hex }}
                />
              )),
            )}
          </div>
          {/* Test crew run 3: words for touch too (a long press doesn't erase; the Eraser does). A touch-only screen gets
              the short touch words (UX 43); any other screen gets the words that cover a finger and a mouse both. */}
          <p className="ave-hint">{touch
            ? "Tap or drag to paint. Pick the Eraser to erase; Undo and Redo are the buttons above."
            : "Tap, click or drag to paint. Pick the Eraser to erase (right-click works with a mouse). Undo and Redo are above (Ctrl+Z / Ctrl+Y on a keyboard)."}</p>
        </div>

        <div className="ave-right">
          <section className="ave-panel">
            <h3 className="pix">Palette</h3>
            <div className="ave-swatches">
              {SWATCH_KEYS.filter((k) => !PALETTE[k].unlock || has(PALETTE[k].unlock!)).map((k) => (
                <button
                  key={k}
                  type="button"
                  className={`ave-swatch${color === k ? " on" : ""}`}
                  style={{ background: PALETTE[k].hex }}
                  onClick={() => { setColor(k); if (tool === "eraser" || tool === "picker") setTool("pen"); }}
                  title={`${PALETTE[k].name} (${k})`}
                  aria-label={`${PALETTE[k].name}, key ${k}`}
                  aria-pressed={color === k}
                />
              ))}
            </div>
            {[...lockedGroups].map(([uid, keys]) => {
              const u = getUnlock(uid);
              return (
                <div key={uid} className="ave-lockedgroup">
                  <div className="ave-swatches">
                    {keys.map((k) => (
                      <button
                        key={k}
                        type="button"
                        disabled
                        className="ave-swatch locked"
                        style={{ background: PALETTE[k].hex }}
                        title={`${PALETTE[k].name}: locked. ${u?.how ?? ""} to unlock.`}
                        aria-label={`${PALETTE[k].name}, locked`}
                      >
                        <LockIcon />
                      </button>
                    ))}
                  </div>
                  <span className="ave-locklabel">
                    <span className="pix">{u?.label ?? uid}</span> {u ? `- ${u.how.toLowerCase()}` : ""}
                  </span>
                </div>
              );
            })}
            <div className="ave-current">
              <span className="ave-swatch mini" style={{ background: PALETTE[color].hex }} />
              {PALETTE[color].name} <code>{color}</code>
            </div>
          </section>

          <section className="ave-panel">
            <h3 className="pix">Preview</h3>
            <div className="ave-previewrow">
              {([1, 2, 4] as const).map((s) => (
                <figure key={s} className="ave-previewfig">
                  <div
                    className="ave-preview"
                    style={{ width: (border ? 18 : 16) * s, height: (border ? 18 : 16) * s }}
                    dangerouslySetInnerHTML={{ __html: previewSvg }}
                  />
                  <figcaption className="pix">{s}x</figcaption>
                </figure>
              ))}
            </div>
            <div className="ave-previewopts">
                {hasIdle && (
                  <label><input type="checkbox" checked={animate} onChange={(e) => setAnimate(e.target.checked)} /> Animate idle</label>
                )}
                {otherUnlocks.map((u) =>
                  has(u.id) ? (
                    <label key={u.id}>
                      <input
                        type="checkbox"
                        checked={u.kind === "hat" ? hat : border}
                        onChange={(e) => (u.kind === "hat" ? setHat : setBorder)(e.target.checked)}
                      />{" "}
                      {u.label}
                    </label>
                  ) : null, // run 3 (UX 54): no locked promise nothing on the site can keep
                )}
            </div>
          </section>

          <section className="ave-panel">
            <h3 className="pix">As text</h3>
            <div className="ave-textbtns">
              <button type="button" className="ave-btn pix accent" onClick={copyText}>Copy as text</button>
              <button type="button" className="ave-btn pix" onClick={loadText}>Load text</button>
            </div>
            <textarea
              className="ave-text"
              value={text}
              onChange={(e) => setText(e.target.value)}
              placeholder={'{ "rows": [ "....hhhhhhh.....", ... 16 rows ] }'}
              spellCheck={false}
              rows={6}
              aria-label="Sprite text"
            />
            {status && (
              <ul className={`ave-status ${status.kind}`} role="status">
                {status.lines.map((l, i) => <li key={i}>{l}</li>)}
              </ul>
            )}
          </section>
        </div>
      </div>
    </div>
  );
}

export default AvatarEditor;
