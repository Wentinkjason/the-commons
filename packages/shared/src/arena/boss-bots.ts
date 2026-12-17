// What: the bots in a boss fight (2026-12-17, card #8): one wrapper in front of every class's bot. Before the class plays,
// a hero standing in a pending mark or on burning ground steps out (onto a hex that keeps a target in reach when there is
// one), and a prop worth an action is used; then the class bot plays through an ArenaApi whose lit moves leave out the
// marked and burning hexes, so its own walk, dash, blink or kiting never ends in one.
// Why one wrapper: eight class bots, each with its own moves; the danger is the board's, not a class's. NPC teammates play
// these bots, so without it they would stand in every lane.
// How to tell it works: test/arena-boss.test.ts ("the bots"); test/arena-boss-balance.test.ts (the win rates).
// What makes it stale: a prop that needs more than one turn's walk to be worth it; a boss a bot must bait on purpose.
import type { ArenaApi } from "../arena-classes.js";
import { hexDistance } from "./hex.js";
import { currentUnit, isActive, type ArenaState } from "./state.js";
import { burningAt, isMarked, usableProp } from "./boss-state.js";
import { BOSS_RULES } from "./bosses/index.js";
import { legalFor, type ArenaLegal, type ArenaMoveOption } from "./legal.js";
import { simpleMove } from "./engine-api.js";

const safe = (m: ArenaMoveOption): boolean => !m.marked && !m.burns;

/** The lit moves without the marked and burning ones. */
function carefulLegal(s: ArenaState): ArenaLegal | undefined {
  const l = legalFor(s);
  return l && { ...l, moves: l.moves.filter(safe) };
}

/** One bot turn while a boss is coming or up: `play` is the class's own bot, given the careful api. */
export function bossBotTurn(api: ArenaApi, s: ArenaState, me: number, play: (api: ArenaApi) => void): void {
  const u = s.units[me];
  const mine = () => s.status === "playing" && currentUnit(s) === me && isActive(u);
  const danger = () => isMarked(s, u) || burningAt(s, u);
  const boss = s.boss?.unit !== undefined ? s.units[s.boss.unit] : undefined;

  // Step out: a hex with a target in reach first (the farther from the boss the better for one that shoots), else the
  // one nearest the boss, then the cheaper. No safe hex: a Dash or a Blink, when it has one, opens more.
  const stepOut = () => {
    const l = legalFor(s);
    let opts = (l?.moves ?? []).filter(safe);
    // Fire all round: staying burns it as much as walking out does, so it walks out, onto a hex that is neither.
    if (!opts.length && burningAt(s, u)) opts = (l?.moves ?? []).filter((m) => !m.marked && !burningAt(s, m));
    if (!opts.length) return false;
    const shoots = api.stats(u).reach > 1;
    const away = (m: ArenaMoveOption) => (boss ? hexDistance(m, boss) : 0);
    const rank = (m: ArenaMoveOption) => (m.targets.length && shoots ? -away(m) : away(m));
    opts.sort((a, b) => Number(!a.targets.length) - Number(!b.targets.length) || rank(a) - rank(b) || a.cost - b.cost);
    api.move(s, me, opts[0]);
    return true;
  };
  if (danger() && !stepOut()) {
    const jump = legalFor(s)?.abilities.find((a) => a.key === "blink" || a.key === "dash");
    if (jump) { api.act(s, me, jump.key); stepOut(); }
  }
  if (!mine()) return;

  // A prop: used when its rule says it is worth an action now, or when the hero can reach nobody anyway.
  const worth = (h: { q: number; r: number }, idle: boolean) => {
    const p = usableProp(s, h);
    return !!p && ((BOSS_RULES[s.boss!.kind].use?.worth?.(s, s.boss!, p.prop) ?? false) || idle);
  };
  const now = legalFor(s)!;
  const idle = !now.attack.length && !now.moves.some((m) => m.targets.length);
  if (worth(u, idle)) return api.act(s, me, "use");
  const to = now.moves.filter((m) => safe(m) && worth(m, idle)).sort((a, b) => a.cost - b.cost)[0];
  if (to) { api.move(s, me, to); return api.act(s, me, "use"); }

  play({
    ...api,
    legal: (x) => carefulLegal(x)!,
    simpleMove: (x, i) => simpleMove(x, i, carefulLegal(x), api.draw),
  });
}
