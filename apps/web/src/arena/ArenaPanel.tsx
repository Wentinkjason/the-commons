// What: HEX-ARENA-SPEC on the web, the ARENA on a table's page: before an arena, the four hero cards (pick one as you
// sit, or change yours), who sits with which hero, and START THE ARENA; while it plays, the turn strip, the hex map
// (arena/HexMap.tsx), on my turn the lit hexes and the action buttons (ATTACK <name>, HEAL <name>, WAIT), the GM's WAIT
// for a player who walked away, the units with their HP, the last rolls, and END THE ARENA (asked first); after it, the
// summary (victory or defeat, each hero's tally) and PLAY AGAIN. Every refusal shows the API's sentence.
// Why: Arthur's hex arenas (PLAN, TG 37180): one arena played start to finish at a table, the server checking every
// move and rolling every die; everyone at the table sees each move live (arena/use-table.ts, `game.state`).
// Art (2026-12-05, the art sheet's "Do these first" 3): before an arena, THE FLOODED HALL carries the owner's ogre fight
// as its cover from 1024 px (the registry's "arena-cover"; under 1024 it is not in the page, so a phone never fetches it).
// How to tell it works: e2e/arena.mjs (real API and mock, 344 to 1440 px, 44 px controls on a phone, keyboard alone);
// e2e/art.mjs (the cover at 1440, none at 390).
// What makes it stale: a second map or a level shelf, campaigns, T2b's table panel (seats and the GM seat), T5.
import { useState } from "react";
import {
  ARENA_COLOURS, ARENA_SPRITES, PALETTE, UNIT_STATS, isActive, type HeroKind, type Room, type RoomMember, type SeatMember,
  type TableView,
} from "@commons/shared";
import { api } from "../api/client";
import { ApiRequestError } from "../api/errors";
import { HexMap } from "./HexMap";
import { Scene } from "../art/Scene"; // the Flooded Hall's cover (2026-12-05)
import {
  HERO_CARDS, canEnd, canStart, lastWords, myOptions, myUnit, summaryOf, turnStrip, unitLabel, type PlayerName,
} from "./arena-model";
import "./Arena.css";

/** A sprite as a small inline SVG (the cards, the unit list). */
export function SpriteIcon({ rows, size = 32, label }: { rows: readonly string[]; size?: number; label?: string }) {
  const rects: JSX.Element[] = [];
  rows.forEach((row, y) => {
    for (let x = 0; x < 16;) {
      const ch = row[x];
      const col = ch && ch !== "." ? PALETTE[ch] : undefined;
      if (!col) { x++; continue; }
      let end = x + 1;
      while (end < 16 && row[end] === ch) end++;
      rects.push(<rect key={`${x},${y}`} x={x} y={y} width={end - x} height={1} fill={col.hex} />);
      x = end;
    }
  });
  return (
    <svg className="sprite-icon" width={size} height={size} viewBox="0 0 16 16" shapeRendering="crispEdges"
      {...(label ? { role: "img", "aria-label": label } : { "aria-hidden": true })}>{rects}</svg>
  );
}

export function playerNames(members: readonly RoomMember[]): PlayerName {
  return (m: SeatMember) => members.find((x) => x.type === m.type && x.id === m.id)?.name;
}

const said = (e: unknown) => (e instanceof Error ? e.message : "Something went wrong. Try again.");

export interface ArenaPanelProps {
  room: Room;
  table: TableView | undefined;
  /** A write's answer (the whole TableView). */
  take: (v: TableView) => void;
  reload: () => Promise<void>;
  meId: string;
  members: RoomMember[];
  /** GET /tables/:tid failed: its sentence (with TRY AGAIN). */
  loadError?: string;
}

export function ArenaPanel({ room, table, take, reload, meId, members, loadError }: ArenaPanelProps) {
  const [busy, setBusy] = useState<string>();
  const [error, setError] = useState<string>();
  const [name, setName] = useState("");
  const [pick, setPick] = useState<HeroKind>();
  const [healing, setHealing] = useState(false);
  const [askEnd, setAskEnd] = useState(false);
  const player = playerNames(members);

  if (!table) {
    return (
      <div className="arena-pane-body">
        {loadError ? <><p className="form-error" role="alert">{loadError}</p><button type="button" className="btn btn-ghost pix" onClick={() => void reload()}>TRY AGAIN</button></> : <p className="pix muted">LOADING THE ARENA…</p>}
      </div>
    );
  }
  const tid = table.id;
  const arena = table.arena;
  const playing = arena?.status === "playing";
  const mySeat = table.seats.find((s) => s.member.type === "user" && s.member.id === meId);

  async function run(what: string, call: () => Promise<TableView>) {
    if (busy) return;
    setBusy(what);
    setError(undefined);
    try {
      take(await call());
      setHealing(false);
    } catch (e) {
      setError(said(e));
      if (e instanceof ApiRequestError && (e.status === 409 || e.status === 403)) void reload();
    } finally {
      setBusy(undefined);
    }
  }

  // ---------------------------------------------------------------- playing
  if (arena && playing) {
    const legal = myOptions(arena, meId);
    const mine = myUnit(arena, meId);
    const turn = arena.turn!;
    const holder = arena.units[turn.unit];
    const runsTurns = !legal && holder?.side === "hero" && (table.gm ? table.gm.type === "user" && table.gm.id === meId : room.myRole === "owner" || room.myRole === "mod");
    const act = (action: "attack" | "heal" | "wait", target?: number) =>
      run(action, () => api.arenaAct(tid, { action, ...(target !== undefined ? { target } : {}), expectTurn: turn.number }));
    const cleric = mine !== undefined && !!UNIT_STATS[arena.units[mine].kind].heal;
    return (
      <div className="arena-pane-body" data-arena="playing">
        <p className={`arena-strip pix${legal ? " mine" : ""}`} aria-live="polite" data-strip="arena">
          <span className="strip-wide">{turnStrip(arena, player)}</span>
          <span className="strip-narrow" aria-hidden="true">{turnStrip(arena, player, true)}</span>
          {legal && <b className="your-turn">YOUR TURN</b>}
        </p>
        <HexMap
          arena={arena} legal={legal} player={player} busy={!!busy} healing={healing}
          onMove={(q, r) => run("move", () => api.arenaMove(tid, { to: { q, r }, expectTurn: turn.number }))}
          onTarget={(u) => act(healing ? "heal" : "attack", u)}
        />
        {error && <p className="form-error arena-error" role="alert">{error}</p>}
        {legal ? (
          <div className="arena-actions" role="group" aria-label="Your action">
            <p className="muted small arena-hint">
              {turn.moved || !legal.moves.length ? "Now act: attack, heal or wait. That ends your turn." : "Move: tap a lit hex (or skip it), then act. The action ends your turn."}
            </p>
            {legal.attack.map((t) => (
              <button key={`a${t}`} type="button" className="btn pix arena-act" disabled={!!busy} onClick={() => void act("attack", t)} data-act="attack" data-target={t}>
                ATTACK {unitLabel(arena, t, player, false).toUpperCase()}
              </button>
            ))}
            {cleric && legal.heal.map((t) => (
              <button key={`h${t}`} type="button" className="btn pix arena-act heal" disabled={!!busy} onClick={() => void act("heal", t)} data-act="heal" data-target={t}>
                HEAL {t === mine ? "YOURSELF" : unitLabel(arena, t, player, false).toUpperCase()}
              </button>
            ))}
            {cleric && legal.heal.length > 0 && (
              <button type="button" className={`btn btn-ghost pix arena-act${healing ? " on" : ""}`} aria-pressed={healing} onClick={() => setHealing((x) => !x)}>
                {healing ? "TAP A HERO TO HEAL" : "HEAL ON THE MAP"}
              </button>
            )}
            <button type="button" className="btn btn-ghost pix arena-act" disabled={!!busy} onClick={() => void act("wait")} data-act="wait">WAIT</button>
          </div>
        ) : (
          <div className="arena-actions" role="group" aria-label="The turn">
            <p className="muted small arena-hint">
              {mine === undefined ? "You're watching: your hero isn't in this arena." : !isActive(arena.units[mine]) ? "Your hero is out of this arena." : `Waiting for ${unitLabel(arena, turn.unit, player)}.`}
            </p>
            {runsTurns && (
              <button type="button" className="btn btn-ghost pix arena-act" disabled={!!busy} onClick={() => void act("wait")} data-act="gm-wait">
                WAIT FOR {unitLabel(arena, turn.unit, player, false).toUpperCase()}
              </button>
            )}
          </div>
        )}
        <UnitList table={table} player={player} />
        <LastRolls table={table} />
        {canEnd(table, meId, room.myRole) && (
          <div className="arena-end">
            {askEnd ? (
              <div role="group" aria-label="End the arena?" className="arena-end-ask">
                <span className="small">End the arena now? Nobody wins; the story keeps every roll.</span>
                <button type="button" className="btn pix" disabled={!!busy} onClick={() => { setAskEnd(false); void run("end", () => api.endArena(tid)); }}>YES, END IT</button>
                <button type="button" className="btn btn-ghost pix" onClick={() => setAskEnd(false)}>KEEP PLAYING</button>
              </div>
            ) : (
              <button type="button" className="btn btn-ghost pix" onClick={() => setAskEnd(true)}>END THE ARENA</button>
            )}
          </div>
        )}
      </div>
    );
  }

  // ---------------------------------------------------------------- before (or after) an arena
  const heroes = table.seats.filter((s) => s.hero);
  const startable = canStart(table, meId, room.myRole);
  const chosen = mySeat?.hero ?? pick;
  async function choose(k: HeroKind) {
    if (!mySeat) { setPick(k); return; }
    if (mySeat.hero === k) return;
    await run("hero", () => api.updateMySeat(tid, { hero: k }));
  }
  const summary = arena ? summaryOf(arena, player) : undefined;
  return (
    <div className="arena-pane-body" data-arena={arena ? arena.status : "none"}>
      {summary && (
        <section className={`arena-summary ${arena!.status}`} aria-label="The last arena" data-summary={arena!.status}>
          <h3 className="pix">{summary.title}</h3>
          <p>{summary.why} Monsters felled: {summary.felled} of {summary.monsters}.</p>
          <ul>
            {summary.heroes.map((x) => (
              <li key={x.i}>
                <SpriteIcon rows={ARENA_SPRITES[x.kind]} size={24} />
                <span><b>{x.label}</b> {x.stood ? "stood" : x.out ? "left" : "fell"}: dealt {x.dealt}, felled {x.felled}{x.healed ? `, healed ${x.healed}` : ""}</span>
              </li>
            ))}
          </ul>
        </section>
      )}
      {/* The art sheet (2026-12-05, "Do these first" 3): the Flooded Hall's cover, the owner's ogre fight, floated right
          of the heading and its words like a module's cover from 1024 px; not drawn under (Arena.css). Decoration. */}
      <div className="arena-intro">
        <Scene place="arena-cover" className="arena-cover" media="(min-width: 1024px)" />
        <h3 className="pix arena-h">THE FLOODED HALL</h3>
        <p className="small muted arena-blurb">1 to 4 heroes against goblins, an ogre and archers in a flooded hall. A turn: move, then attack, heal or wait. The server rolls every die. About twenty minutes.</p>
      </div>
      <h4 className="pix arena-h4">{mySeat ? "YOUR HERO" : "PICK A HERO"}</h4>
      <div className="hero-cards" role="group" aria-label="Heroes">
        {HERO_CARDS.map((c) => (
          <button
            key={c.kind} type="button" className={`hero-card${chosen === c.kind ? " on" : ""}`} aria-pressed={chosen === c.kind}
            style={{ borderColor: chosen === c.kind ? PALETTE[ARENA_COLOURS[c.kind]].hex : undefined }}
            disabled={!!busy} onClick={() => void choose(c.kind)} data-hero={c.kind}
          >
            <SpriteIcon rows={ARENA_SPRITES[c.kind]} size={40} />
            <span className="hero-name pix">{c.name.toUpperCase()}</span>
            <span className="hero-role small">{c.role}</span>
            <span className="hero-nums small muted">HP {c.hp} · move {c.speed} · reach {c.reach}</span>
          </button>
        ))}
      </div>
      {!mySeat && (
        <form className="arena-seat" onSubmit={(e) => {
          e.preventDefault();
          void run("seat", () => api.takeSeat(tid, { characterName: name, ...(pick ? { hero: pick } : {}) }));
        }}>
          <label className="small" htmlFor="arena-name">Your character's name</label>
          <div className="row">
            <input id="arena-name" value={name} maxLength={40} onChange={(e) => setName(e.target.value)} placeholder="Mara" autoComplete="off" />
            <button type="submit" className="btn pix" disabled={!!busy || !name.trim()}>TAKE A SEAT</button>
          </div>
        </form>
      )}
      {error && <p className="form-error arena-error" role="alert">{error}</p>}
      <h4 className="pix arena-h4">AT THE TABLE</h4>
      {table.seats.length === 0 ? <p className="small muted">Nobody has a seat yet.</p> : (
        <ul className="arena-seats">
          {table.seats.map((s) => (
            <li key={`${s.member.type}:${s.member.id}`}>
              {s.hero ? <SpriteIcon rows={ARENA_SPRITES[s.hero]} size={24} /> : <span className="no-hero" aria-hidden="true" />}
              <span><b>{s.characterName}</b>{player(s.member) && player(s.member) !== s.characterName ? <span className="muted"> ({player(s.member)})</span> : null}: {s.hero ? UNIT_STATS[s.hero].name : "no hero yet"}</span>
            </li>
          ))}
        </ul>
      )}
      {startable && (
        <div className="arena-start">
          <button type="button" className="btn pix" disabled={!!busy || !heroes.length} onClick={() => void run("start", () => api.startArena(tid))} data-start>
            {arena ? "PLAY AGAIN" : "START THE ARENA"}
          </button>
          {!heroes.length && <span className="small muted">Someone seated needs a hero first.</span>}
          {heroes.length > 4 && <span className="small muted">The first four seats with a hero play.</span>}
        </div>
      )}
    </div>
  );
}

function UnitList({ table, player }: { table: TableView; player: PlayerName }) {
  const a = table.arena!;
  return (
    <ul className="arena-units" aria-label="Units">
      {a.order.map((i) => {
        const u = a.units[i];
        const max = UNIT_STATS[u.kind].hp;
        return (
          <li key={i} className={`${u.side}${isActive(u) ? "" : " gone"}${a.turn?.unit === i ? " now" : ""}`}>
            <SpriteIcon rows={ARENA_SPRITES[u.kind]} size={20} />
            <span className="unit-name">{unitLabel(a, i, player)}</span>
            <span className="unit-hp small">{u.down ? "down" : u.out ? "left" : `${u.hp}/${max} HP`}</span>
          </li>
        );
      })}
    </ul>
  );
}

function LastRolls({ table }: { table: TableView }) {
  const words = lastWords(table.arena!, 5);
  if (!words.length) return null;
  return (
    <section className="arena-last" aria-label="Last moves and rolls">
      <h4 className="pix arena-h4">LAST MOVES</h4>
      <ol>{words.map((w) => <li key={w.key} className={`log-${w.t} small`}>{w.text}</li>)}</ol>
    </section>
  );
}
