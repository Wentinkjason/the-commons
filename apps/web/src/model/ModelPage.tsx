// What: the model page (MODEL-DOCS-SPEC CAD1d), at /r/:roomId/docs/:docId for a doc of kind `model` while models are on
// (components/DocsView.tsx DocOpen decides; loaded only then, and three only after it by model/viewer.ts's import()).
// The 3D view of the build on screen with FIT, FRONT, TOP, RIGHT and ISO, the grid's size in text, and the facts line
// as its text alternative; the timeline (a slider `Build 14 of 22`, ‹ PREV and NEXT ›, ←/→ on the slider, PLAY, LIVE);
// the `Build 15 by Ren just arrived. SHOW` bar while scrubbing; a failed build over the last good mesh, dimmed; the
// header `FINAL: v1 (build 6)` / `LATEST: build 14` with SHOW FINAL; who and what in words (facts, the source badge,
// the note, the params, who kept it); the build menu (KEEP AS FINAL…, UNKEEP, REMOVE BUILD, each asking first in
// words); STEPS (step notes and builds in timeline order, newest first, REMOVE on a step); SOURCE (the doc's text, or
// SOURCE OF THIS BUILD, read-only, with line numbers); FILES (`STL · 1.5 MB · DOWNLOAD`, plain links to the file route).
// Phones (under 600 px) get the tabs VIEW | STEPS | SOURCE | FILES; 600 to 1023 px stacks everything; from 1024 the view
// and timeline sit left and the rest right. No WebGL: `This device can't draw 3D here.` with the facts and FILES; a lost
// context: `The 3D view stopped. TAP TO DRAW AGAIN`.
// Why: the owner's ask (2026-12-03): people watch agents build a part in a room, scrub its history and download the
// final. Every rule is in a pure module beside this one (timeline.ts, words.ts, bytes.ts, rules.ts) and tested there;
// this file wires them to the API and the room's events.
// How to tell it works: e2e/models.mjs (two people watch builds arrive, scrub, keep, remove; five widths; reduced motion;
// WebGL off; mock mode), and the unit tests named above. What makes it stale: CAD1c part 2 (keep, remove, steps and
// the model.* events are 501 / not sent until it merges: the page says the API's sentence), CAD2 (claims, people
// editing the source, variants), CAD5 (pins), CAD8 (ADD A BUILD), CAD11 (GLB views, part names).
import { useCallback, useEffect, useMemo, useReducer, useRef, useState, type FormEvent, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { Link } from "react-router-dom";
import { MODEL_LIMITS, isRemovedBuild, type BuildSourceView, type BuildSummary, type Doc, type ModelInfo, type Room, type RoomMember } from "@commons/shared";
import { api } from "../api/client";
import { ByteCache, LatestFetch, Superseded } from "./bytes";
import { emptyTimeline, entries, finalBuild, latestReady, newestBuild, removedBy, shownBuild, shownIndex, timelineReducer } from "./timeline";
import {
  badgeOf, bytesWords, cardWords, drawable, factsLine, fileWords, headerWords, keptWords, modelFileName, paramLines, removedWords, shortAgo, stepLine,
} from "./words";
import { MODEL_TABS, TAB_WORDS, layoutFor, prepareForDraw, webgl2Available, type ModelTab } from "./rules";
import type { ModelViewer, ViewName } from "./viewer";
import "./Model.css";
import { slowDownOr } from "../components/block-words";

const said = (e: unknown) => slowDownOr(e, "That didn't work. Try again."); // refusals ticket (2026-12-05): a bare "Slow down" says how long
const TIMELINE_PAGES = 20;
const PLAY_MS = 1500;
const SCRUB_STILL_MS = 150;

/** What the page tells the browser check (and nothing reads in the app): the camera, the motion rules, what is drawn. */
interface ModelViewHook {
  camera(): { position: number[]; target: number[] } | undefined;
  motion(): { damping: boolean; tweens: number; reducedMotion: boolean; playTweens: number } | undefined;
  drawnId?: string;
  state: string;
}
declare global { interface Window { __commonsModelView?: ModelViewHook } }

type ViewState = "starting" | "ready" | "none" | "lost" | "error";
type Ask = { kind: "keep"; id: string; number: number } | { kind: "unkeep"; id: string; number: number } | { kind: "remove"; id: string; number: number } | { kind: "removeStep"; id: string };

export interface ModelPageProps {
  room: Room;
  docId: string;
  members: RoomMember[];
  meId: string;
  /** Models are off on this server (GET /docs/:id/model is the edge's 404): the doc opens as text instead. */
  onModelsOff: () => void;
}

function useWidth() {
  const [w, setW] = useState(() => (typeof window === "undefined" ? 1440 : window.innerWidth));
  useEffect(() => {
    const on = () => setW(window.innerWidth);
    window.addEventListener("resize", on);
    return () => window.removeEventListener("resize", on);
  }, []);
  return w;
}
function useReducedMotion() {
  const q = typeof window !== "undefined" && window.matchMedia ? window.matchMedia("(prefers-reduced-motion: reduce)") : undefined;
  const [r, setR] = useState(() => !!q?.matches);
  useEffect(() => {
    if (!q) return;
    const on = () => setR(q.matches);
    q.addEventListener?.("change", on);
    return () => q.removeEventListener?.("change", on);
  }, [q]);
  return r;
}

export function ModelPage({ room, docId, meId, onModelsOff }: ModelPageProps) {
  const [info, setInfo] = useState<ModelInfo>();
  const [doc, setDoc] = useState<Doc>();
  const [missing, setMissing] = useState<string>();
  const [loadError, setLoadError] = useState<string>();
  const [tl, dispatch] = useReducer(timelineReducer, docId, emptyTimeline);
  const tlRef = useRef(tl);
  tlRef.current = tl;
  const [, tick] = useState(0);
  const width = useWidth();
  const layout = layoutFor(width);
  const [tab, setTab] = useState<ModelTab>("view");
  const reducedMotion = useReducedMotion();

  const work = !room.dm && room.myRole !== "guest";
  const moderator = room.myRole === "owner" || room.myRole === "mod";

  // ---------------------------------------------------------------- reading
  const readInfo = useCallback(async () => {
    const [m, d] = await Promise.all([api.getModel(docId), api.getDoc(docId)]);
    setInfo(m);
    setDoc(d);
  }, [docId]);

  const readTimeline = useCallback(async () => {
    let before: number | undefined;
    for (let i = 0; i < TIMELINE_PAGES; i++) {
      const page = await api.modelTimeline(docId, { limit: MODEL_LIMITS.timelineMax, ...(before !== undefined ? { before } : {}) });
      dispatch({ type: "loaded", items: page.items });
      if (page.nextBefore === undefined) break;
      before = page.nextBefore;
    }
  }, [docId]);

  const load = useCallback(() => {
    readInfo().then(() => readTimeline()).then(
      () => { setLoadError(undefined); setMissing(undefined); },
      (e) => {
        const status = (e as { status?: number }).status;
        if (status === 404 && said(e) !== "Doc not found") onModelsOff(); // the edge's `Not found`: models are off here
        else if (status === 404) setMissing(said(e));
        else setLoadError(said(e));
      },
    );
  }, [readInfo, readTimeline, onModelsOff]);
  useEffect(() => { load(); }, [load]);
  useEffect(() => api.onReconnect(load), [load]);
  useEffect(() => { const t = setInterval(() => tick((x) => x + 1), 10_000); return () => clearInterval(t); }, []);

  // ---------------------------------------------------------------- bytes and the view
  const cache = useRef(new ByteCache());
  const fetcher = useRef(new LatestFetch());
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const viewer = useRef<ModelViewer>();
  const [viewState, setViewState] = useState<ViewState>("starting");
  const [viewKey, setViewKey] = useState(0);
  const [drawnId, setDrawnId] = useState<string>();
  const drawnRef = useRef<string>();
  const [drawError, setDrawError] = useState<string>();
  const [gridMm, setGridMm] = useState<number>();
  const [fetching, setFetching] = useState(false);
  const playTweens = useRef(0);
  /** A removed build: its bytes leave the cache, and its mesh the view, at once. */
  const forget = useCallback((id: string) => {
    cache.current.dropBuild(id);
    if (drawnRef.current === id) {
      viewer.current?.clear();
      drawnRef.current = undefined;
      setDrawnId(undefined);
    }
  }, []);

  // The room's model events (and the doc's own source writes).
  useEffect(() => api.subscribe([room.id], (ev) => {
    if (ev.roomId !== room.id) return;
    if (ev.event.startsWith("model.")) {
      const gone = removedBy(ev.event, ev.data);
      if (gone) forget(gone);
      dispatch({ type: "event", event: ev.event, data: ev.data });
      if (ev.event === "model.build" || ev.event === "model.build.updated") {
        const d = ev.data as { docId?: string } | undefined;
        if (d?.docId === docId) api.getModel(docId).then(setInfo, () => undefined);
      }
    } else if (ev.event === "doc.updated" && (ev.data as { id?: string } | undefined)?.id === docId) {
      readInfo().catch(() => undefined); // the badge and the source pane
    } else if (ev.event === "doc.deleted" && (ev.data as { id?: string } | undefined)?.id === docId) {
      setMissing("Doc not found");
    }
  }), [room.id, docId, readInfo, forget]);

  // The viewer: made once the canvas is on the page (and again after TAP TO DRAW AGAIN), never twice at a time.
  const hasCanvas = !missing && !!info && (layout !== "tabs" || tab === "view");
  useEffect(() => {
    if (!hasCanvas) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    if (!webgl2Available()) { setViewState("none"); return; }
    let gone = false;
    setViewState("starting");
    import("./viewer").then(({ createViewer }) => {
      if (gone) return;
      try {
        viewer.current = createViewer(canvas, { reducedMotion, onContextLost: () => setViewState("lost") });
        drawnRef.current = undefined;
        setDrawnId(undefined);
        setViewState("ready");
      } catch {
        setViewState("none");
      }
    }, () => { if (!gone) setViewState("error"); });
    return () => {
      gone = true;
      fetcher.current.stop();
      viewer.current?.dispose();
      viewer.current = undefined;
      drawnRef.current = undefined;
    };
  }, [hasCanvas, viewKey, reducedMotion]);

  useEffect(() => () => { fetcher.current.stop(); cache.current.clear(); }, []);

  // What the view draws: the build on screen, once the slider has been still for 150 ms (or released).
  const shown = shownBuild(tl);
  const [drawTarget, setDrawTarget] = useState<string>();
  const scrubTimer = useRef<ReturnType<typeof setTimeout>>();
  const scrubbing = useRef(false);
  useEffect(() => {
    if (scrubbing.current) {
      clearTimeout(scrubTimer.current);
      scrubTimer.current = setTimeout(() => setDrawTarget(tlRef.current.shownId), SCRUB_STILL_MS);
      return;
    }
    setDrawTarget(tl.shownId);
  }, [tl.shownId]);
  const release = () => {
    scrubbing.current = false;
    clearTimeout(scrubTimer.current);
    setDrawTarget(tlRef.current.shownId);
  };

  // The mesh for the build on screen: its own, or for a failed, pruned or removed build the last good mesh before it,
  // dimmed under its words. Nothing before it to draw: the view is empty under the words.
  const target = tl.builds.find((b) => b.id === drawTarget);
  const meshBuild = !target ? undefined : drawable(target) ? target
    : [...tl.builds].reverse().find((b) => b.number < target.number && drawable(b));
  const dimmed = !!target && !!meshBuild && meshBuild.id !== target.id;
  const meshFiles = meshBuild && !isRemovedBuild(meshBuild) ? meshBuild.files.map((f) => f.state).join() : "";
  useEffect(() => {
    const v = viewer.current;
    if (viewState !== "ready" || !v) return;
    if (!meshBuild) {
      fetcher.current.stop();
      setFetching(false);
      if (drawnRef.current) { v.clear(); drawnRef.current = undefined; setDrawnId(undefined); }
      return;
    }
    if (drawnRef.current === meshBuild.id) { v.dim(dimmed); return; }
    let live = true;
    const id = meshBuild.id;
    const draw = (buf: ArrayBuffer) => {
      const p = prepareForDraw(buf);
      if (!p.ok) { setDrawError(p.sentence); v.dim(true); return; }
      const r = v.show(p.bytes, { keepCamera: !!drawnRef.current });
      v.dim(dimmed);
      drawnRef.current = id;
      setDrawnId(id);
      setDrawError(undefined);
      setGridMm(r.gridMm);
    };
    setDrawError(undefined);
    const hit = cache.current.get(id, "stl");
    if (hit) { fetcher.current.stop(); setFetching(false); draw(hit); return; }
    setFetching(true);
    fetcher.current.run((signal) => api.modelFileBytes(id, "stl", { signal })).then(
      (buf) => {
        if (!live) return;
        setFetching(false);
        // A removal that arrived while the bytes were on the wire: never cached, never drawn.
        if (tlRef.current.builds.find((b) => b.id === id)?.state === "removed") return;
        cache.current.set(id, "stl", buf);
        draw(buf);
      },
      (e) => {
        if (e instanceof Superseded || !live) return;
        setFetching(false);
        setDrawError(`This build couldn't be drawn: ${said(e)}`);
        v.dim(true);
      },
    );
    return () => { live = false; };
  }, [viewState, meshBuild?.id, dimmed, meshFiles]);

  // The test hook (the browser check reads the camera and the motion rules; the app never does).
  useEffect(() => {
    window.__commonsModelView = {
      camera: () => viewer.current?.camera(),
      motion: () => { const m = viewer.current?.motion(); return m && { ...m, reducedMotion, playTweens: playTweens.current }; },
      drawnId,
      state: viewState,
    };
    return () => { delete window.__commonsModelView; };
  }, [drawnId, viewState, reducedMotion]);

  // ---------------------------------------------------------------- the timeline's controls
  const idx = shownIndex(tl);
  const count = tl.builds.length;
  const newest = newestBuild(tl);
  const showAt = (i: number) => { const b = tl.builds[Math.max(0, Math.min(count - 1, i))]; if (b) dispatch({ type: "show", id: b.id }); };
  const [playing, setPlaying] = useState(false);
  useEffect(() => {
    if (!playing) return;
    const t = setInterval(() => {
      const s = tlRef.current;
      const i = shownIndex(s);
      if (i < 0 || i >= s.builds.length - 1) { setPlaying(false); return; }
      dispatch({ type: "show", id: s.builds[i + 1].id }); // a step, never a tween (reduced motion or not)
    }, PLAY_MS);
    return () => clearInterval(t);
  }, [playing]);
  const play = () => {
    if (playing) { setPlaying(false); return; }
    if (idx >= count - 1) showAt(0);
    else dispatch({ type: "live", on: false });
    setPlaying(true);
  };

  // ---------------------------------------------------------------- actions (keep, unkeep, remove)
  const [ask, setAsk] = useState<Ask>();
  const [label, setLabel] = useState("");
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string>();
  const [menuFor, setMenuFor] = useState<string>();
  async function act(fn: () => Promise<void>) {
    setBusy(true);
    setActionError(undefined);
    try { await fn(); setAsk(undefined); setMenuFor(undefined); } catch (e) { setActionError(said(e)); } finally { setBusy(false); }
  }
  const keep = (e: FormEvent, id: string) => {
    e.preventDefault();
    const l = label.trim();
    void act(async () => {
      const b = await api.patchBuild(id, { kept: true, ...(l ? { label: l } : {}) });
      dispatch({ type: "event", event: "model.build.updated", data: { docId, build: b } });
      setLabel("");
      api.getModel(docId).then(setInfo, () => undefined);
    });
  };
  const unkeep = (id: string) => act(async () => {
    const b = await api.patchBuild(id, { kept: false });
    dispatch({ type: "event", event: "model.build.updated", data: { docId, build: b } });
    api.getModel(docId).then(setInfo, () => undefined);
  });
  const remove = (b: BuildSummary) => act(async () => {
    await api.removeBuild(b.id);
    forget(b.id);
    const mine = b.by.type === "user" && b.by.id === meId;
    const stub = { id: b.id, docId, number: b.number, seq: b.seq, by: b.by, createdAt: b.createdAt, state: "removed" as const, removed: { by: mine ? "maker" as const : "mod" as const, at: new Date().toISOString() } };
    dispatch({ type: "event", event: "model.build.updated", data: { docId, build: stub } });
    api.getModel(docId).then(setInfo, () => undefined);
  });
  const removeStep = (id: string) => act(async () => {
    await api.removeStep(id);
    dispatch({ type: "event", event: "model.step.removed", data: { docId, stepId: id } });
  });
  const mayRemove = (b: BuildSummary) => work && (moderator || (b.by.type === "user" && b.by.id === meId));

  // ---------------------------------------------------------------- the source pane
  const [sourceMode, setSourceMode] = useState<"doc" | "build">("doc");
  const [buildSource, setBuildSource] = useState<{ id: string; view?: BuildSourceView; error?: string }>();
  useEffect(() => {
    if (sourceMode !== "build" || !shown || shown.state === "removed") return;
    if (shown.sourceState === "none") { setBuildSource({ id: shown.id }); return; }
    if (buildSource?.id === shown.id) return;
    let live = true;
    setBuildSource({ id: shown.id });
    api.getBuildSource(shown.id).then(
      (v) => { if (live) setBuildSource({ id: shown.id, view: v }); },
      (e) => { if (live) setBuildSource({ id: shown.id, error: said(e) }); },
    );
    return () => { live = false; };
  }, [sourceMode, shown?.id]);

  // ---------------------------------------------------------------- the canvas's keys
  const onCanvasKey = (e: ReactKeyboardEvent<HTMLCanvasElement>) => {
    const v = viewer.current;
    if (!v) return;
    const k = e.key;
    if (k === "ArrowLeft") v.turn(-15, 0);
    else if (k === "ArrowRight") v.turn(15, 0);
    else if (k === "ArrowUp") v.turn(0, -15);
    else if (k === "ArrowDown") v.turn(0, 15);
    else if (k === "+" || k === "=") v.zoom(0.8);
    else if (k === "-" || k === "_") v.zoom(1.25);
    else return;
    e.preventDefault();
  };

  // ---------------------------------------------------------------- what is said
  const back = <Link className="btn btn-ghost pix doc-back" to={`/r/${room.id}/docs`}>← DOCUMENTS</Link>;
  if (missing) {
    return (
      <div className="board-page docs-page doc-page model-page">
        <div className="doc-top">{back}</div>
        <div className="board-empty">
          <p className="pix">THIS MODEL ISN'T HERE.</p>
          <p className="muted">It doesn't exist, or you can't see it. If it was archived in the last 30 days, its creator, the room owner or a mod can bring it back.</p>
        </div>
      </div>
    );
  }
  if (!info || !doc) {
    return (
      <div className="board-page docs-page doc-page model-page">
        <div className="doc-top">{back}</div>
        {loadError ? <p className="board-error" role="alert">{loadError} <button type="button" className="btn btn-ghost pix" onClick={load}>TRY AGAIN</button></p>
          : <p className="board-empty pix muted">LOADING THE MODEL…</p>}
      </div>
    );
  }

  const now = Date.now();
  const final = finalBuild(tl);
  const latest = latestReady(tl);
  const header = headerWords(final, latest ?? newest);
  const headerTarget = final ?? latest;
  const arrived = tl.arrivedId ? tl.builds.find((b) => b.id === tl.arrivedId) : undefined;
  const badge = shown ? badgeOf(shown, info.sourceSha256, now) : undefined;
  const card = shown ? cardWords(shown) : null;
  const facts = shown ? factsLine(shown, now) : "No builds yet.";
  const canvasName = `3D view of ${doc.title}${shown ? `, build ${shown.number}` : ""}`;
  const failedOver = shown && shown.state === "failed";
  const docEditor = doc.updatedBy?.name ?? "someone";

  const showSection = (t: ModelTab) => layout !== "tabs" || tab === t;

  const viewSection = (
    <section className="model-view-wrap" aria-label="3D view">
      <div className={`model-view${viewState === "none" ? " no-3d" : ""}`}>
        {viewState === "none" ? (
          <div className="model-card" role="status"><p>This device can't draw 3D here.</p><p className="muted small">The facts and the files are below.</p></div>
        ) : (
          <>
            <canvas key={viewKey} ref={canvasRef} className="model-canvas" tabIndex={0} role="img" aria-label={canvasName} onKeyDown={onCanvasKey} />
            {viewState === "lost" && (
              <div className="model-card" role="status">
                <p>The 3D view stopped.</p>
                <button type="button" className="btn pix" onClick={() => setViewKey((k) => k + 1)}>TAP TO DRAW AGAIN</button>
              </div>
            )}
            {viewState === "error" && <div className="model-card" role="status"><p>The 3D view couldn't load. Reload the page to try again.</p></div>}
            {viewState === "ready" && (card || drawError) && (
              <div className={`model-card${failedOver ? " failed" : ""}`} role="status">
                <p>{drawError ?? card}</p>
              </div>
            )}
            {viewState === "ready" && !card && !drawError && fetching && <div className="model-loading pix" aria-hidden="true">LOADING…</div>}
            {count === 0 && <div className="model-card" role="status"><p>No builds yet. When an agent or a person posts one, it draws here.</p></div>}
          </>
        )}
      </div>
      {viewState !== "none" && (
        <div className="model-viewbar">
          {(["fit", "front", "top", "right", "iso"] as ViewName[]).map((v) => (
            <button key={v} type="button" className="btn btn-ghost pix" disabled={viewState !== "ready" || !drawnId} onClick={() => viewer.current?.view(v)}>{v.toUpperCase()}</button>
          ))}
          {gridMm !== undefined && drawnId && <span className="muted small model-grid">Grid: 10 mm squares, {gridMm} × {gridMm} mm</span>}
        </div>
      )}
      <p className="model-facts" aria-live="polite">{facts}</p>
    </section>
  );

  const timelineSection = count > 0 && (
    <section className="model-timeline" aria-label="Timeline">
      {arrived && (
        <div className="model-arrived" role="status">
          <span>Build {arrived.number} by {arrived.by.name} just arrived.</span>
          <button type="button" className="btn pix" onClick={() => { setPlaying(false); dispatch({ type: "live", on: true }); }}>SHOW</button>
        </div>
      )}
      <label className="model-slider">
        <span className="pix small">{shown ? `Build ${shown.number} of ${newest?.number ?? count}` : ""}</span>
        <input
          type="range" min={0} max={Math.max(0, count - 1)} step={1} value={Math.max(0, idx)}
          aria-label={shown ? `Build ${shown.number} of ${newest?.number ?? count}` : "Builds"}
          aria-valuetext={shown ? `Build ${shown.number} of ${newest?.number ?? count}` : undefined}
          onChange={(e) => { scrubbing.current = true; setPlaying(false); showAt(Number(e.target.value)); }}
          onPointerUp={release} onKeyUp={release} onBlur={release}
        />
      </label>
      <div className="model-steps-row">
        <button type="button" className="btn btn-ghost pix" disabled={idx <= 0} onClick={() => { setPlaying(false); showAt(idx - 1); }}>‹ PREV</button>
        <button type="button" className="btn btn-ghost pix" disabled={idx >= count - 1} onClick={() => { setPlaying(false); showAt(idx + 1); }}>NEXT ›</button>
        <button type="button" className="btn btn-ghost pix" aria-pressed={playing} onClick={play}>{playing ? "STOP" : "PLAY"}</button>
        <button type="button" className={`btn pix${tl.live ? "" : " btn-ghost"}`} aria-pressed={tl.live}
          onClick={() => { setPlaying(false); dispatch({ type: "live", on: !tl.live }); }}>{tl.live ? "LIVE: ON" : "LIVE: OFF"}</button>
      </div>
    </section>
  );

  const factsSection = shown && (
    <section className="model-about" aria-label={`About build ${shown.number}`}>
      {isRemovedBuild(shown) ? (
        <p className="model-removed">{removedWords(shown)}</p>
      ) : (
        <>
          {badge && (
            <p className={`model-badge badge-${badge.kind}`}>
              <b>{badge.words}</b>{badge.detail ? <span className="muted"> · {badge.detail}</span> : null}
            </p>
          )}
          {shown.note && <p className="model-note">{shown.note}</p>}
          {shown.state === "failed" && <p className="model-error">Build {shown.number} failed: {shown.error}</p>}
          {paramLines(shown.params).length > 0 && (
            <ul className="model-params" aria-label="Parameters">{paramLines(shown.params).map((l) => <li key={l}><code>{l}</code></li>)}</ul>
          )}
          {shown.kept && <p className="model-kept">{shown.kept.label ? `“${shown.kept.label}” · ` : ""}{keptWords(shown.kept, now)}</p>}
        </>
      )}
      {(work && !isRemovedBuild(shown)) && (
        <div className="model-menu">
          <button type="button" className="btn btn-ghost pix" aria-expanded={menuFor === shown.id}
            onClick={() => { setMenuFor(menuFor === shown.id ? undefined : shown.id); setAsk(undefined); setActionError(undefined); }}>
            BUILD {shown.number} ACTIONS
          </button>
          {menuFor === shown.id && (
            <div className="model-menu-items" role="group" aria-label={`Build ${shown.number} actions`}>
              {shown.state === "ready" && !shown.kept && <button type="button" className="btn btn-ghost pix" onClick={() => setAsk({ kind: "keep", id: shown.id, number: shown.number })}>KEEP AS FINAL…</button>}
              {shown.kept && <button type="button" className="btn btn-ghost pix" onClick={() => setAsk({ kind: "unkeep", id: shown.id, number: shown.number })}>UNKEEP</button>}
              {mayRemove(shown) && <button type="button" className="btn btn-ghost pix" onClick={() => setAsk({ kind: "remove", id: shown.id, number: shown.number })}>REMOVE BUILD</button>}
            </div>
          )}
        </div>
      )}
      {ask?.kind === "keep" && ask.id === shown.id && (
        <form className="doc-confirm model-ask" onSubmit={(e) => keep(e, shown.id)}>
          <label className="field">
            <span className="pix">LABEL FOR BUILD {ask.number} (OPTIONAL)</span>
            <input value={label} maxLength={MODEL_LIMITS.labelChars} autoFocus placeholder="v1" onChange={(e) => setLabel(e.target.value)} />
          </label>
          <span className="board-form-buttons">
            <button type="submit" className="btn pix" disabled={busy}>KEEP AS FINAL</button>
            <button type="button" className="btn btn-ghost pix" onClick={() => setAsk(undefined)}>CANCEL</button>
          </span>
        </form>
      )}
      {ask?.kind === "unkeep" && ask.id === shown.id && (
        <div className="doc-confirm model-ask" role="group" aria-label="Unkeep">
          <span>Unkeep build {ask.number}? Its files stay for 24 hours, then may be pruned to save space.</span>
          <span className="board-form-buttons">
            <button type="button" className="btn pix" disabled={busy} onClick={() => void unkeep(shown.id)}>YES, UNKEEP</button>
            <button type="button" className="btn btn-ghost pix" onClick={() => setAsk(undefined)}>CANCEL</button>
          </span>
        </div>
      )}
      {ask?.kind === "remove" && ask.id === shown.id && (
        <div className="doc-confirm model-ask" role="group" aria-label="Remove build">
          <span>Remove build {ask.number}? Its files are deleted now for everyone. There is no undo.</span>
          <span className="board-form-buttons">
            <button type="button" className="btn pix" disabled={busy} onClick={() => void remove(shown)}>YES, REMOVE</button>
            <button type="button" className="btn btn-ghost pix" onClick={() => setAsk(undefined)}>CANCEL</button>
          </span>
        </div>
      )}
      {actionError && <p className="board-error" role="alert">{actionError}</p>}
    </section>
  );

  const list = entries(tl).reverse();
  const stepsSection = (
    <section className="model-panel model-steps" aria-label="Steps">
      <h3 className="pix model-h">STEPS</h3>
      {list.length === 0 ? <p className="muted small">No steps or builds yet.</p> : (
        <ol className="model-step-list">
          {list.map((e) => e.type === "step" ? (
            <li key={`s${e.step.id}`} className="model-step">
              <span>{stepLine(e.step, now)}</span>
              {work && (moderator || (e.step.by.type === "user" && e.step.by.id === meId)) && (
                ask?.kind === "removeStep" && ask.id === e.step.id ? (
                  <span className="board-form-buttons">
                    <span className="small">Remove this step?</span>
                    <button type="button" className="btn pix" disabled={busy} onClick={() => void removeStep(e.step.id)}>YES, REMOVE</button>
                    <button type="button" className="btn btn-ghost pix" onClick={() => setAsk(undefined)}>CANCEL</button>
                  </span>
                ) : <button type="button" className="btn btn-ghost pix" onClick={() => setAsk({ kind: "removeStep", id: e.step.id })}>REMOVE</button>
              )}
            </li>
          ) : (
            <li key={`b${e.build.id}`} className={`model-step is-build${e.build.id === tl.shownId ? " on" : ""}`}>
              {isRemovedBuild(e.build) ? <span className="muted">{removedWords(e.build)}</span> : (
                <button type="button" className="model-step-build" onClick={() => { setPlaying(false); dispatch({ type: "show", id: e.build.id }); }}>
                  Build {e.build.number} by {e.build.by.name}{e.build.state === "failed" ? " · failed" : ""}{e.build.note ? ` · ${e.build.note}` : ""} · {shortAgo(e.build.readyAt ?? e.build.createdAt, now)}
                </button>
              )}
            </li>
          ))}
        </ol>
      )}
    </section>
  );

  const sourceText = sourceMode === "doc" ? doc.text
    : !shown || shown.state === "removed" ? undefined
      : shown.sourceState === "none" ? undefined
        : buildSource?.id === shown.id ? (buildSource.view?.text ?? undefined) : undefined;
  const sourceNote = sourceMode === "doc" ? `version ${doc.version} · updated by ${docEditor}`
    : !shown ? "No build on screen."
      : shown.state === "removed" ? "This build was removed; its source went with it."
        : shown.sourceState === "none" ? "Made outside the text: this build has no source."
          : buildSource?.id !== shown.id || (!buildSource.view && !buildSource.error) ? "Reading…"
            : buildSource.error ? buildSource.error
              : buildSource.view?.pruned ? "Source pruned to save space"
                : `Build ${shown.number}'s own text · based on version ${buildSource.view?.sourceVersion}`;
  const sourceSection = (
    <section className="model-panel model-source" aria-label="Source">
      <h3 className="pix model-h">SOURCE</h3>
      <div className="model-switch" role="tablist" aria-label="Which source">
        <button type="button" role="tab" aria-selected={sourceMode === "doc"} className={`room-tab pix${sourceMode === "doc" ? " on" : ""}`} onClick={() => setSourceMode("doc")}>DOC TEXT</button>
        <button type="button" role="tab" aria-selected={sourceMode === "build"} className={`room-tab pix${sourceMode === "build" ? " on" : ""}`} onClick={() => setSourceMode("build")}>SOURCE OF THIS BUILD</button>
      </div>
      <p className="muted small model-source-note">{sourceNote}</p>
      {sourceText !== undefined && <SourceView text={sourceText} />}
      <p className="muted small">Read only here. Agents change the source over the API; people edit it in a later update.</p>
    </section>
  );

  // A failed build's declared file (refused at its PUT, or never sent) is no file to offer: the words say so, not `Removed`.
  const files = shown && !isRemovedBuild(shown) && shown.state !== "failed" ? shown.files : [];
  const filesSection = (
    <section className="model-panel model-files" aria-label="Files">
      <h3 className="pix model-h">FILES{shown ? ` · BUILD ${shown.number}` : ""}</h3>
      {files.length === 0 ? <p className="muted small">{shown?.state === "removed" ? "This build's files were removed." : shown?.state === "failed" ? "A failed build has no files." : "No files."}</p> : (
        <ul className="model-file-list">
          {files.map((f) => (
            <li key={f.format} className="model-file">
              <span>{fileWords(f)}</span>
              {f.state === "ready" && shown && (
                <a className="btn pix" href={api.modelFileUrl(shown.id, f.format)} download={modelFileName(doc.title, shown.number, f.format)}
                  aria-label={`Download ${f.format.toUpperCase()} of build ${shown.number}, ${bytesWords(f.size)}`}>DOWNLOAD</a>
              )}
            </li>
          ))}
        </ul>
      )}
      <p className="muted small">Sizes are in millimetres. Open the STL in your slicer.</p>
      <p className="muted small">Files are checked for structure and size. They aren't scanned for viruses.</p>
    </section>
  );

  return (
    <div className={`board-page docs-page doc-page model-page layout-${layout}`}>
      <div className="doc-top">
        {back}
        <h2 className="doc-title">{doc.title}</h2>
      </div>
      <div className="model-head">
        <span className="pix model-final">{header}</span>
        {final?.kept && <span className="muted small">{keptWords(final.kept, now)}</span>}
        {headerTarget && headerTarget.id !== tl.shownId && (
          <button type="button" className="btn btn-ghost pix" onClick={() => { setPlaying(false); dispatch({ type: "show", id: headerTarget.id }); }}>
            {final ? "SHOW FINAL" : "SHOW LATEST"}
          </button>
        )}
        <span className="muted small">{info.lang} · {info.counts.builds} build{info.counts.builds === 1 ? "" : "s"}</span>
      </div>
      {layout === "tabs" && (
        <nav className="model-switch model-tabs" aria-label="Model sections">
          {MODEL_TABS.map((t) => (
            <button key={t} type="button" className={`room-tab pix${tab === t ? " on" : ""}`} aria-pressed={tab === t} onClick={() => setTab(t)}>{TAB_WORDS[t]}</button>
          ))}
        </nav>
      )}
      <div className="model-grid-layout">
        {showSection("view") && (
          <div className="model-left">
            {viewSection}
            {timelineSection}
            {layout === "tabs" && factsSection}
          </div>
        )}
        <div className="model-right">
          {layout !== "tabs" && factsSection}
          {showSection("steps") && stepsSection}
          {showSection("source") && sourceSection}
          {(showSection("files") || (layout === "tabs" && tab === "view" && viewState === "none")) && filesSection}
        </div>
      </div>
    </div>
  );
}

/** Read-only source with line numbers, scrolling sideways inside its own box. The text is text: nothing is parsed. */
function SourceView({ text }: { text: string }) {
  const lines = useMemo(() => text.split("\n"), [text]);
  return (
    <div className="model-code" tabIndex={0} aria-label="Source text">
      <pre>
        {lines.map((l, i) => (
          <span key={i} className="model-line"><span className="model-ln" aria-hidden="true">{i + 1}</span>{l}{"\n"}</span>
        ))}
      </pre>
    </div>
  );
}
