// What: the boss bar over the arena's board: the boss's picture and name, its HP with the phase pips at 66% and 33%
// (the HP each phase begins at, passed or not), its phase, the round of the clock it brought (view.roundLimit), what is on
// it in words (dazed, rattled, cracked, ringing, exposed), its pending marks (each a 44 px row: the special's name, its
// damage, when it lands; open it for how to dodge), and, when my own hero stands in a mark, the red MOVE cue (what lands,
// when, how hard, how to dodge, and how many of my lit moves leave it). Before it stands: its name and when it comes.
// Why: the owner (2026-12-11): "I want the boss fights to feel like boss fights": a boss gets its own bar, and a mark
// a player can't read in time isn't fair. Words, not colour alone; 44 px touch targets; nothing overflows from 344 to
// 1440 px.
// How to tell it works: BossBar.test.tsx (the numbers and words from a fixture, the MOVE cue only for my own hero in a
// mark); e2e/arena-boss.mjs (every fixture at 390 and 1440, the bar's box inside the pane at 344 to 1440).
// What makes it stale: the boss lane's 32x32 looks (the bar draws ARENA_SPRITES at whatever size they are), a boss with
// two bodies, boss-model.ts's words changing.
import { ARENA_SPRITES, BOSS_RULES, PALETTE, type ArenaLegal, type ArenaView } from "@commons/shared";
import { bossBar, myDanger } from "./boss-model";
import "./Boss.css";

/** A sprite of any square size (16 or 32 rows) as a small inline SVG. */
function PixelIcon({ rows, size }: { rows: readonly string[]; size: number }) {
  const n = Math.max(rows.length, ...rows.map((r) => r.length));
  const rects: JSX.Element[] = [];
  rows.forEach((row, y) => {
    for (let x = 0; x < row.length;) {
      const ch = row[x];
      const col = ch && ch !== "." ? PALETTE[ch] : undefined;
      if (!col) { x++; continue; }
      let end = x + 1;
      while (end < row.length && row[end] === ch) end++;
      rects.push(<rect key={`${x},${y}`} x={x} y={y} width={end - x} height={1} fill={col.hex} />);
      x = end;
    }
  });
  return <svg className="boss-icon" width={size} height={size} viewBox={`0 0 ${n} ${n}`} shapeRendering="crispEdges" aria-hidden="true">{rects}</svg>;
}

export function BossBar({ view, me, legal }: { view: ArenaView; me?: number; legal?: Pick<ArenaLegal, "moves"> }) {
  const bar = bossBar(view);
  if (!bar) return null;
  const cue = view.status === "playing" ? myDanger(view, me, legal) : undefined;
  const hpWords = bar.hp !== undefined ? `${bar.hp} of ${bar.max} HP` : bar.line;
  // The marks my MOVE cue already spells out aren't listed again (a phone's first screen is the board's).
  const listed = bar.marks.filter((m) => !cue?.marks.some((c) => c.id === m.id));
  return (
    <section className={`boss-bar status-${bar.status}${bar.low ? " low" : ""}`} aria-label={`${bar.name}: ${hpWords}`} data-boss-bar={bar.kind} data-boss-status={bar.status}>
      <div className="boss-head">
        <PixelIcon rows={ARENA_SPRITES[bar.kind]} size={36} />
        <div className="boss-title">
          <b className="pix boss-name">{bar.name.toUpperCase()}</b>
          <span className="boss-line small">{bar.line}<span className="boss-by" data-boss-by={BOSS_RULES[bar.kind].author}>{` · by ${BOSS_RULES[bar.kind].author}`}</span></span>
        </div>
        <span className={`pix boss-round${bar.late ? " late" : ""}`} data-round={`${bar.round}/${bar.roundLimit}`} title={`Round ${bar.round} of ${bar.roundLimit}: the boss added rounds to the clock`}>
          ROUND {bar.round}/{bar.roundLimit}
        </span>
      </div>
      {bar.hp !== undefined && bar.max !== undefined && (
        <div className="boss-hp">
          <div className="boss-hp-track" role="meter" aria-valuemin={0} aria-valuemax={bar.max} aria-valuenow={bar.hp} aria-label={`HP ${bar.hp} of ${bar.max}`}>
            <span className={`boss-hp-fill phase-${bar.phase}`} style={{ width: `${(bar.frac ?? 0) * 100}%` }} />
            {bar.pips.map((p) => (
              <span key={p.phase} className={`boss-pip${p.passed ? " passed" : ""}`} style={{ left: `${p.frac * 100}%` }} data-pip={p.phase}
                title={`Phase ${p.phase} begins at ${p.hp} HP`} />
            ))}
          </div>
          <span className="boss-hp-num"><b>{bar.hp}</b>/{bar.max} HP</span>
        </div>
      )}
      {bar.pips.length > 0 && (
        <p className="boss-phases small">
          {bar.pips.map((p) => <span key={p.phase} className={p.passed ? "passed" : ""}>{`Phase ${p.phase} at ${p.hp} HP`}</span>)}
        </p>
      )}
      {bar.effects.length > 0 && (
        <ul className="boss-effects" aria-label="On it now">
          {bar.effects.map((e) => (
            <li key={e.kind} className={`boss-fx fx-${e.kind}`} data-effect={e.kind}>
              <b className="pix">{e.word}</b> <span>{e.long.replace(/^[^:]+: /, "")}{e.turns !== undefined ? ` (${e.turns} ${e.turns === 1 ? "turn" : "turns"})` : ""}</span>
            </li>
          ))}
        </ul>
      )}
      {listed.length > 0 && (
        <ul className="boss-marks" aria-label="Marked: lands on its next turn">
          {listed.map((m) => (
            <li key={m.id} data-boss-mark={m.kind}>
              <details>
                <summary>
                  <span className="mark-glyph" aria-hidden="true">!</span>
                  <b className="pix">{m.name.toUpperCase()}</b>
                  <span className="small">{m.kind === "entrance" ? "rises when the round turns" : `${m.hurt.replace(/ \(\+\d+ to hit\)/, "")}, lands on its next turn`}</span>
                </summary>
                <p className="small">{m.hurt}, {m.when}. Dodge: {m.dodge}.</p>
              </details>
            </li>
          ))}
        </ul>
      )}
      {cue && (
        <div className="boss-cue" role="alert" data-move-cue={cue.unit}>
          <b className="pix">{cue.head.toUpperCase()}</b>
          {cue.lines.map((l) => <p key={l}>{l}</p>)}
          {cue.safe !== undefined && (
            <p className="small boss-cue-safe">{cue.safe > 0 ? `${cue.safe} of your lit hexes ${cue.safe === 1 ? "gets" : "get"} you out: the green checks.` : "No lit hex gets you out: a shield, a heal or a blink can still save you."}</p>
          )}
        </div>
      )}
    </section>
  );
}
