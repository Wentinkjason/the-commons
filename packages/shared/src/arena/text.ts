// What: the arena as plain text for an agent (moved verbatim from arena.ts in the 2026-12-07 split): arenaText (the
// board, the units, the order, the legal options, the recent log), and the turn strip's next unit.
import { ARENA_EFFECTS, HERO_CLASSES } from "../arena-classes.js";
import { hexDistance, hexKey } from "./hex.js";
import { offsetToAxial } from "./maps.js";
import { ARENA_LIMITS, UNIT_STATS, isHeroKind } from "./units.js";
import { FACING_WORDS, backHex, currentUnit, isActive, mapOf, statsIn, statsOf, unitHex, type ArenaState } from "./state.js";
import { speedOf } from "./pathing.js";
import { legalFor, type ArenaAbilityOption } from "./legal.js";
import { unitKit } from "./hero-turn.js";
import { BOSS_LETTER, hexText, logWords, markWords, unitLetter, unitText } from "./words.js";
import { ARENA_GROUND, BOSS_CLOCK, BOSS_HP_PER_HERO, isBossKind } from "./boss.js";
import { BOSS_RULES } from "./bosses/index.js";
import { BURN_DAMAGE } from "./boss-state.js";

/** What each kind of ground does, for the text board. */
const GROUND_WORDS = Object.freeze({
  burning: `burning (${BURN_DAMAGE} damage to enter or to end your turn on, once a round)`, ash: "ash (costs 2 to enter)",
  flooded: "flooded (costs 2 to enter)", drained: "drained (dry now: costs 1 to enter)",
});

/**
 * 2026-12-17: the boss for an agent: who it is and how it stands, each mark with its hexes, when it lands, who stands in
 * it and how to dodge it, the ground it laid, and the props a hero may use. [] without a boss.
 */
function bossText(s: ArenaState): string[] {
  const b = s.boss;
  if (!b || (s.status !== "playing" && (b.status === "waiting" || b.status === "coming"))) return []; // over before it came
  const rule = BOSS_RULES[b.kind];
  const name = UNIT_STATS[b.kind].name;
  const L: string[] = [];
  if (b.status === "waiting") return ["Boss: this map has one. When the last monster falls the arena isn't won yet: the boss comes when that round ends."];
  if (b.status === "down") return [`Boss: ${name} is down.`];
  if (b.status === "coming") {
    const heroes = s.units.filter((u) => u.side === "hero" && !u.summon).length;
    L.push(`Boss: ${name} is coming: it rises at ${hexText(b.anchor!)} when this round ends, with ${rule.hp + BOSS_HP_PER_HERO * (heroes - 1)} HP, and shoves whoever stands next to it one hex out (no damage). The clock then gains ${BOSS_CLOCK} rounds. ${rule.brief}`);
    L.push(`Marked: ${hexText(b.anchor!)} and the hexes round it: ${b.marks.flatMap((m) => m.hexes.slice(1)).map(hexText).join(" ")}.`);
    return L;
  }
  const u = s.units[b.unit!];
  const phase = b.next ?? b.phase;
  const dazed = (u.effects ?? []).some((e) => ARENA_EFFECTS[e.kind]?.skipsTurn);
  L.push(`Boss: ${name} (${BOSS_LETTER}), phase ${phase} of 3, HP ${u.hp}/${statsOf(u).hp}${dazed ? ", DAZED (loses its next turn; armour down)" : ""}. It acts last each round. ${rule.brief}`);
  for (const m of b.marks) {
    const sp = rule.specials[m.kind];
    const inIt = s.units.flatMap((x, i) => (x.side === "hero" && isActive(x) && m.hexes.some((h) => hexKey(h) === hexKey(x)) ? [unitText(s, i)] : []));
    const does = sp?.damage === undefined ? "" : sp.toHit === undefined ? ` It does ${sp.damage} without a roll.` : ` It rolls +${sp.toHit} against defence for ${sp.damage}.`;
    L.push(`${markWords(m, name)}.${does} Standing in it now: ${inIt.length ? inIt.join(", ") : "nobody"}.${sp ? ` To dodge: ${sp.dodge}.` : ""}`);
  }
  if (!b.marks.length) L.push("Nothing is marked now.");
  for (const k of ARENA_GROUND) {
    const on = (b.ground ?? []).filter((g) => g.kind === k);
    if (on.length) L.push(`Ground, ${GROUND_WORDS[k]}: ${on.map((g) => hexText(g.hex)).join(" ")}.`);
  }
  if (b.props?.length) {
    L.push(`To use (stand on it, then arena_act use; that is your action): ${b.props.map((p) => {
      const label = p.spent ? undefined : rule.use?.label(s, b, p);
      return `${p.key} ${hexText(p.hex)} (${p.spent ? "spent" : label ?? "nothing to do with it now"})`;
    }).join("; ")}.`);
  }
  return L;
}

/**
 * The arena as plain text for an agent (as chess's board.text): the rules in one paragraph, the grid row by row with
 * each row's first q, every unit with its letter, hex, HP and whose it is, the order with NOW, and while it is a hero's
 * turn the legal moves (each with the targets it would put in reach) and the actions open now; then the recent log.
 * Made from the state alone, in fixed orders: the same arena always gives the same text. `you`: the reader's hero.
 */
export function arenaText(s: ArenaState, turnNumber: number, you?: number): string {
  const map = mapOf(s);
  const L: string[] = [];
  const st = s.status === "playing" ? "Playing." : s.status === "won" ? "Won." : s.status === "lost" ? "Lost." : "Ended.";
  L.push(`${map.name}. Round ${s.round} of ${s.roundLimit ?? ARENA_LIMITS.roundLimit}. ${st}`);
  L.push("Hexes are pointy-top, in axial coordinates (q,r). The neighbours of (q,r) are (q+1,r) (q-1,r) (q,r-1) (q+1,r-1) (q-1,r+1) (q,r+1). Each row below starts at the q given; odd rows sit half a hex to the right.");
  // 2026-12-09: the summons' letters join the legend only in an arena that has had one (older text stays byte for byte).
  L.push(`Legend: # wall (can't enter, blocks sight), . floor, + door, ~ water (costs 2 to enter), o pit (can't enter), A-E heroes, 1-9 monsters${s.units.some((u) => u.summon) ? ", S-Z skeletons (raised mid-fight, on the heroes' side; never a survivor)" : ""}${s.boss?.unit !== undefined ? `, ${BOSS_LETTER} the boss` : ""}.`);
  L.push("A turn: move up to your speed (once, optional), a bonus action (once, optional, before your action; it does not end your turn), then one action: attack (reach 1 is next to you; more needs sight), heal (cleric), one of your hero's abilities, or wait. The action ends your turn. You pass through your own side, never the other; you can't end on anyone. Every target is a unit number.");
  L.push("");
  const occ = new Map<string, number>();
  s.units.forEach((u, i) => { if (isActive(u)) occ.set(hexKey(u), i); });
  map.rows.forEach((line, row) => {
    const cells: string[] = [];
    for (let col = 0; col < line.length; col++) {
      const h = offsetToAxial(col, row);
      const who = occ.get(hexKey(h));
      cells.push(who !== undefined ? unitLetter(s, who) : line[col]);
    }
    const first = offsetToAxial(0, row).q;
    L.push(`${`r=${row} q=${first}:`.padEnd(10)}${row % 2 ? " " : ""}${cells.join(" ")}`);
  });
  L.push("");
  L.push("Units:");
  s.units.forEach((u, i) => {
    const stt = statsIn(s, i);
    const m = u.summon;
    // 2026-12-10: an NPC is the server's to play, never a member's.
    const npc = u.npc ? ", an NPC the server plays" : "";
    const whose = m
      ? `${stt.name.toLowerCase()} (${stt.role}) raised by ${unitText(s, m.by)} from ${unitText(s, m.of)}${u.member ? `, played by ${u.member.type} ${u.member.id}` : ""}${npc}${m.control === "caster" && isActive(u) ? `, ${m.acts ?? 0} claw left (at the end of ${unitLetter(s, m.by)}'s next turn; then it crumbles)` : ""}${you === i ? ", YOU" : ""}`
      : u.side === "hero" ? `hero (${stt.name.toLowerCase()})${u.member ? ` of ${u.member.type} ${u.member.id}` : ""}${npc}${you === i ? ", YOU" : ""}` : isBossKind(u.kind) ? stt.role : `monster (${stt.name.toLowerCase()}: ${stt.role})`;
    const back = isActive(u) ? backHex(u) : undefined; // arena v2: which way it faces, and the hex behind it (Backstab)
    const where = u.down ? "down" : u.out ? "left the arena" : `at ${hexText(u)}, HP ${u.hp}/${stt.hp}${back && u.facing !== undefined ? `, facing ${FACING_WORDS[u.facing]} (behind it: ${hexText(back)})` : ""}`;
    // Arena v2: a hero's kit (each ability with its cooldown or uses) and every unit's effects.
    const kit = unitKit(u).map((k) => `${k.name} (${k.key}, ${k.kind}${k.usesLeft !== undefined ? `, ${k.usesLeft} ${k.usesLeft === 1 ? "use" : "uses"} left` : ""}${k.cooldown ? `, ready in ${k.cooldown} ${k.cooldown === 1 ? "turn" : "turns"}` : k.ready ? ", ready" : ""})`);
    const passive = isHeroKind(u.kind) ? HERO_CLASSES[u.kind].passive : undefined;
    const fx = (u.effects ?? []).map((e) => `${ARENA_EFFECTS[e.kind]?.name ?? e.kind} by ${unitLetter(s, e.by)}${e.pool !== undefined ? `, ${e.pool} damage left in it` : ""}${ARENA_EFFECTS[e.kind]?.lasts === "own" ? " (its next turn)" : ` (until ${unitLetter(s, e.by)}'s turn)`}`);
    // 2026-12-10: a hero the Warden brought back this round says so (only then: older text stays byte for byte).
    const woke = u.waking && isActive(u) ? `, resurrected by ${unitLetter(s, u.resurrected ?? i)}: its turns come back next round` : "";
    L.push(`${unitText(s, i)}: ${whose}; ${where}${woke}; speed ${stt.speed}, defence ${stt.defense}, attack +${stt.attack}, damage ${stt.damage}, reach ${stt.reach}.`
      + `${passive ? ` ${passive}.` : ""}${kit.length ? ` Abilities: ${kit.join("; ")}.` : ""}${fx.length && isActive(u) ? ` Effects: ${fx.join("; ")}.` : ""}`);
  });
  L.push(...bossText(s)); // 2026-12-17: nothing in an arena without a boss
  const now = currentUnit(s);
  L.push(`Order (every round): ${s.order.map((i) => `${unitText(s, i)}${i === now ? " (NOW)" : ""}${isActive(s.units[i]) ? "" : " (gone)"}`).join(", ")}.`);
  if (now !== undefined) {
    L.push(`Turn number ${turnNumber} (what arena_move and arena_act take as expectTurn): ${unitText(s, now)}${s.moved ? ", already moved" : ""}.`);
    const legal = legalFor(s);
    if (legal) {
      const sp = speedOf(s, now);
      const stt0 = statsOf(s.units[now]);
      const kind = legal.moveKind === "dash" ? " (Dash: one more move)" : legal.moveKind === "blink" ? ` (Blink: a jump within ${s.extraMove?.reach ?? 3} in sight)`
        : stt0.moveName ? ` (${stt0.moveName})` : "";
      if (legal.moves.length) {
        L.push(`Legal moves for ${unitLetter(s, now)}${kind} (speed ${sp}): ${legal.moves.map((m) => `(${m.q},${m.r}) cost ${m.cost}${m.targets.length ? ` [then in reach: ${m.targets.map((t) => unitLetter(s, t)).join(" ")}]` : ""}${m.behind?.length ? ` [behind: ${m.behind.map((t) => unitLetter(s, t)).join(" ")}]` : ""}${m.marked ? " [MARKED: something lands there]" : ""}${m.burns ? ` [through fire: ${BURN_DAMAGE} damage]` : ""}`).join("; ")}.`);
      } else {
        L.push(s.moved ? "No more moving this turn." : "No hex to move to this turn.");
      }
      const away = (t: number) => hexDistance(unitHex(s.units[now]), unitHex(s.units[t]));
      // A kind with its own attack's name (a risen skeleton's Claw) says it; arena_act's word is still `attack`.
      const named = stt0.attackName && !isHeroKind(s.units[now].kind) ? `, ${stt0.attackName}` : "";
      const acts: string[] = legal.attack.map((t) => `attack ${t} (${unitText(s, t)}, ${away(t)} hexes away${named})`);
      for (const t of legal.heal) acts.push(`heal ${t} (${unitText(s, t)}, HP ${s.units[t].hp}/${statsOf(s.units[t]).hp})`);
      // Card #24: an area ability names, for each centre, who it would catch (heroes marked: Fire Flask hits them too).
      const caughtText = (a: ArenaAbilityOption, t: number) => {
        const hit = a.preview?.[t];
        if (!hit) return "";
        const who = hit.map((i) => `${unitText(s, i)}${s.units[i].side === "hero" ? " (a hero)" : ""}`);
        return `; radius ${a.radius}, would catch ${who.length ? who.join(", ") : "nobody"}`;
      };
      const abilityText = (a: ArenaAbilityOption): string[] => (a.targets.length
        ? a.targets.map((t) => `${a.key} ${t} (${a.name} ${a.preview ? "centred on" : "on"} ${t === now ? "yourself" : unitText(s, t)}${t === now ? "" : `, ${away(t)} hexes away`}${caughtText(a, t)})`)
        : [`${a.key} (${a.name})`]);
      for (const a of legal.abilities) if (a.kind === "action") acts.push(...abilityText(a));
      if (legal.use) acts.push(`use (the ${legal.use.key} you stand on: ${legal.use.label})`);
      acts.push("wait");
      L.push(`Actions now (the number is the unit number arena_act takes as target): ${acts.join("; ")}.`);
      const bonus = legal.abilities.filter((a) => a.kind === "bonus").flatMap(abilityText);
      L.push(bonus.length ? `Bonus now (arena_act with one of these does not end your turn): ${bonus.join("; ")}.`
        : s.bonus ? "Bonus action used this turn." : "No bonus action open now.");
    }
  } else {
    L.push(logWords(s, s.log.filter((e) => e.t === "end").at(-1) ?? { n: 0, t: "start", round: s.round }));
  }
  const recent = s.log.slice(-12);
  if (recent.length) {
    L.push("");
    L.push("Recent:");
    for (const e of recent) L.push(`- round ${e.round}: ${logWords(s, e)}`);
  }
  return L.join("\n");
}

/** The next active unit after position `afterAt` in the order (the turn strip's NEXT), or undefined. */
export function nextActive(s: Pick<ArenaState, "order" | "units" | "status">, afterAt: number): number | undefined {
  for (let k = 1; k <= s.order.length; k++) {
    const i = s.order[(afterAt + k) % s.order.length];
    if (isActive(s.units[i]) && !s.units[i].waking) return i; // 2026-12-10: a hero resurrected this round waits a round
  }
  return undefined;
}
