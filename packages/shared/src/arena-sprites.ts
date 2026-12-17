// What: the hex arena's tokens (docs/HEX-ARENA-SPEC.md): one 16x16 sprite for each hero and monster kind, in the site's
// sprite format (sprite.ts: 16 rows of 16 palette letters, '.' transparent). The four heroes since 2026-12-05 are the
// pixel contest's picks (Ren's Knight, Ziggy's Rogue, Scout's Wizard, Ren's Cleric: credited one by one below); the
// monsters were drawn by hand for their slices. Each has a main colour, its token's ring and its hero card's edge
// (knight blue, rogue leaf, wizard plum, cleric cream; goblin rust, ogre slate, archer umber; lost walker silver,
// hookman forest, cinder tan: never the turn marker's amber or a target's pink), with no letters, logos or marks. The
// Rogue's ring stays leaf though Ziggy's art is night-blue with a silver rim (her 21:16 redraw, so it reads on the
// dark token): silver is the Lost Walker's ring, and leaf keeps the two hoods apart.
// Why: the board needs tokens a player can tell apart at 44 px on a phone, and the pixel pad (PIXEL-PAD-SPEC) that will
// let players draw their own is not built; these are in the same format, so a drawn sprite can replace one later.
// How to tell it works: test/arena.test.ts runs validateSprite over every one; the web draws them with the same rects.
// What makes it stale: the pixel pad (a seat's own sprite), new kinds (a hero's token is its class entry's, arena-classes.ts), a token whose fill changes (dark art needs a rim, as the Rogue got; check at 20 and 44 px).
// necromancer-32.json (beside this file): Scout's 32x32 Grim Reaper with the mint outline, the owner's pick (Ren's Place,
// 2026-12-09 08:53), byte for byte as given, kept for the 32x32 slice (d-20261205-231636); the 16x16 token is its reduction.
import type { ArenaUnitKind } from "./arena.js";
import { ARENA_HEROES, HERO_CLASSES, type HeroKind } from "./arena-classes.js";
// 2026-12-17, the bosses (card #8): each boss's 16x16 token is arena-boss-sprites.ts BOSS_TOKENS, hand-reduced from its
// 32x32 base look (the board draws a boss from its 32x32 looks; the token is for the small places).
import { BOSS_TOKENS } from "./arena-boss-sprites.js";

export const ARENA_SPRITES: Readonly<Record<ArenaUnitKind, readonly string[]>> = Object.freeze({
  // The heroes: each class's own token (arena-classes.ts HERO_CLASSES, arena v2: one entry a class; the pixel contest's
  // picks byte for byte, each credited there, and the Alchemist drawn for Ren since the contest had none).
  ...(Object.fromEntries(ARENA_HEROES.map((k) => [k, HERO_CLASSES[k].sprite])) as Record<HeroKind, readonly string[]>),
  goblin: [
    "................",
    "................",
    "................",
    "..o..oooo..o....",
    "..oooooooooo....",
    "....orooro......",
    "....oooooo......",
    ".....okko.......",
    "....dddddd..g...",
    "...oddddddo.g...",
    "...o.dddd..o....",
    ".....dddd.......",
    ".....o..o.......",
    ".....o..o.......",
    "....kk..kk......",
    "................",
  ],
  ogre: [
    "....mmmmmm......",
    "...mmmmmmmm.....",
    "...mkmmmmkm.....",
    "...mmmmmmmm..dd.",
    "...mmwmmwmm..dd.",
    "....mmmmmm...dd.",
    ".mmmnnnnnnmmm.d.",
    "mmmmnnnnnnmmmmd.",
    "mmm.nnnnnn.mmm..",
    "mm..nnnnnn..mm..",
    "mm..mmmmmm..mm..",
    "....mmmmmm......",
    "....mm..mm......",
    "...mmm..mmm.....",
    "..kkkk..kkkk....",
    "................",
  ],
  archer: [
    "................",
    "......dddd......",
    ".....dddddd..t..",
    ".....ddkkdd..tt.",
    ".....dsssd...gt.",
    "......ddd....g.t",
    "....ddddddd..g.t",
    "...ddddddddssg.t",
    "...dd.dddd...g.t",
    "...dd.dddd...g.t",
    "......dddd...gt.",
    "......dddd...tt.",
    "......d..d...t..",
    "......d..d......",
    ".....kk..kk.....",
    "................",
  ],
  // The arena contest's kinds (2026-12-05). The Lost Walker (the Cairn Field): a hooded traveller, stooped on a staff,
  // its face a shadow under the hood with two pale eyes, a pack on its back, the hem worn ragged; worn grey and umber.
  walker: [
    "................",
    "......ggg.......",
    ".....ggggg...d..",
    "....gggkkkg..d..",
    "...gggkckck..d..",
    "...ggggkkkg..d..",
    "...ddddddddd.d..",
    "..ddmmmmmmmggd..",
    ".dddmmmmmmgg.d..",
    ".dddmmmmmmmg.d..",
    ".dddmmmmmmmg.d..",
    "..ddmmmmmmmg.d..",
    "..mmmmmmmmmg.d..",
    "..m.mmm.mm.m.d..",
    "....hhh..hhh.d..",
    "................",
  ],
  // The Hookman (the Bellfounder's Floor): a stocky scrapper in a work cap and leather apron, holding up a long pole
  // with a crane hook at its top.
  hookman: [
    "..........ggg...",
    ".........g...g..",
    ".........g...d..",
    "....ffff..g..d..",
    "...ffffff....d..",
    "....ssss.....d..",
    "....sksk.....d..",
    "...ffffff...sd..",
    "..fffffffffssd..",
    "..ff.tttt....d..",
    "..ff.tttt....d..",
    "..ss.tttt....d..",
    ".....tttt....d..",
    ".....ff.ff...d..",
    "....kkk.kkk..d..",
    "................",
  ],
  // The Cinder (the Ashen Stacks): a small fire elemental, a flame with a hot gold core and two dark eyes; rust and amber,
  // with two flecks of tan ash rising off it (2026-12-05: its ring is that ash, not the amber of the turn marker).
  cinder: [
    "..........t.....",
    "....t...........",
    ".......o........",
    "......oo...o....",
    "..o...oyo..oo...",
    "..oo.oyyo.oyo...",
    "..oyooyyyooyo...",
    "...oyyyyyyyyo...",
    "...oyyaaaayyo...",
    "..oyyakaakayyo..",
    "..oyyaaaaaayyo..",
    "..oyyyaaaayyyo..",
    "...oyyyyyyyyo...",
    "....ooyyyyoo....",
    ".....oooooo.....",
    "................",
  ],
  // The Necromancer's summons (2026-12-09, drawn by its builder). Bone-white with a slate edge (never a near-black edge on
  // the dark tiles). Borrow Bones' skeleton: dark umber-black sockets (`h`, its ring) and feet. Raise Ally's: the same
  // bones with gold eyes and a gold heart (`a`, its ring), so a player's skeleton is told apart at a glance.
  skeleton: [
    "................",
    "......mmmm......",
    ".....mwwwwm.....",
    "....mwwwwwwm....",
    "....mwhhwhhm....",
    "....mwhhwhhm....",
    "....mwwwmwwm....",
    ".....mwkwkm.....",
    "..mm..mwwm..mm..",
    ".mwwmmwwwwmmwwm.",
    ".mwm.mwmmwm.mwm.",
    ".mwm.mwwwwm.mwm.",
    ".mgm.mwmmwm.mgm.",
    "..m...mwwm...m..",
    ".....mwmmwm.....",
    ".....mhm.mhm....",
  ],
  risen: [
    "................",
    "......mmmm......",
    ".....mwwwwm.....",
    "....mwwwwwwm....",
    "....mwhawham....",
    "....mwhhwhhm....",
    "....mwwwmwwm....",
    ".....mwkwkm.....",
    "..mm..mwwm..mm..",
    ".mwwmmwaawmmwwm.",
    ".mwm.mwmmwm.mwm.",
    ".mwm.mwwwwm.mwm.",
    ".mgm.mwmmwm.mgm.",
    "..m...mwwm...m..",
    ".....mwmmwm.....",
    ".....mdm.mdm....",
  ],
  ...BOSS_TOKENS,
});

/**
 * The 3D board's figure grid where it differs from the token (2026-12-09, Ren's review): an outline drawn to read a flat
 * 16x16 token on a dark tile becomes a shell of voxels in 3D and swamps the figure. The Necromancer's leaf and forest
 * outline (mint in Scout's art) is dropped from its figure, its two green eyes kept: in 3D it is a dark reaper with a
 * pale scythe, never a green figure beside the Hookman. The token (FLAT, the cards, the lists) keeps its outline.
 */
export const ARENA_FIGURES: Readonly<Partial<Record<ArenaUnitKind, readonly string[]>>> = Object.freeze({
  necromancer: Object.freeze(HERO_CLASSES.necromancer.sprite.map((row, y) =>
    [...row].map((ch, x) => ((ch === "l" || ch === "f") && !(y === 7 && (x === 6 || x === 8)) ? "." : ch)).join(""))),
});

/**
 * Each kind's main colour (a palette letter): the token's ring and the hero cards' edge; no two kinds share one, and
 * none is a board marker's (ARENA_MARKER_COLOURS). The Cinder's is tan, its ash (2026-12-05: it was amber, the turn
 * marker's own colour, so a Cinder looked like it held the turn).
 */
export const ARENA_COLOURS: Readonly<Record<ArenaUnitKind, string>> = Object.freeze({
  ...(Object.fromEntries(ARENA_HEROES.map((k) => [k, HERO_CLASSES[k].colour])) as Record<HeroKind, string>),
  goblin: "o", ogre: "m", archer: "d", walker: "g", hookman: "f", cinder: "t",
  // 2026-12-09: the last free letters (the coordinator's pick): Borrow Bones' skeleton hair-dark, Raise Ally's gold.
  skeleton: "h", risen: "a",
  // 2026-12-17, the bosses: no letter is free, and a boss is never mistaken for a regular (its 32x32 look, its bar), so
  // each takes its own main colour (the rule "no two kinds share one" is the regulars' and heroes'). Corvin's is his
  // fire's rust, not his coat's rose: rose is a target's ring (ARENA_MARKER_COLOURS), so a Corvin ringed in it looked
  // targeted on every turn (the art lane, 12/17). The Conductor's is blue, his coat's trim: "s" was his designer's own
  // palette letter for a pale steel blue, which in the site's palette is skin, a colour nowhere in his art.
  cairnking: "m", undertow: "f", conductor: "b", bellfounder: "d", corvin: "o",
});

/**
 * The board's markers, which a kind's ring must never look like: the turn's ring (NOW: the site's accent, --accent) and
 * a target's ring (the site's pink, --pink), as apps/web arena/Arena.css draws them (apps/web's arena-model.test.ts
 * holds these to styles.css).
 */
export const ARENA_MARKER_COLOURS = Object.freeze({ turn: "#f2a541", target: "#ef6f8c" });
