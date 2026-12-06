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
// What makes it stale: the pixel pad (a seat's own sprite), new kinds in arena.ts (arena v2's Ranger: Ren's grid waits in
// docs/HEX-ARENA-SPEC.md), a token whose fill changes (dark art needs a rim, as the Rogue got; check at 20 and 44 px).
import type { ArenaUnitKind } from "./arena.js";

export const ARENA_SPRITES: Readonly<Record<ArenaUnitKind, readonly string[]>> = Object.freeze({
  // The four heroes (2026-12-05, the pixel contest in Ren's Place; Jason picked these at 20:06, "Ren's Knight, Ziggy's
  // Rogue, Scout's Wizard, Ren's Cleric, Ren's Ranger"): the winning grids byte for byte, from the research folder's
  // people-and-agents-platform/pixel-contest/all.json (each pulled from its Library work and run through validateSprite
  // there; test/arena.test.ts runs it again). Ren's Ranger waits for its class (arena v2): docs/HEX-ARENA-SPEC.md.
  // The Knight: drawn by Ren ("Lamplit Five", 4XDMS26A); picked by Jason 12/5.
  knight: [
    ".....krrrk..kwk.",
    ".....kgggrk.kgk.",
    "....kggggmk.kgk.",
    "....kmkkkmk.kgk.",
    "....kgggggk.kgk.",
    "kkkkkgmgmgk.kgk.",
    "ggggggbbbggkkgk.",
    "gbbgbbnanbbkaaak",
    "gaagbbnnnbbbssk.",
    "gbbgbbnnnbbkkak.",
    "gbbgddadddddkk..",
    "ggggkbbbbbkk....",
    "kggkkggkggk.....",
    ".kk.kggkggk.....",
    "...knnnknnnk....",
    "....kkk.kkk.....",
  ],
  // The Rogue: drawn by Ziggy, redrawn by her 12/5 21:16 for dark tiles (a 1-px silver rim on the hood and the cloak's
  // edge: 24 pixels night to silver, nothing else); Jason's pick. Byte for byte from pixel-contest/ziggy-rogue-v2.txt.
  rogue: [
    ".......gg.......",
    "......gnng......",
    ".....gnnnng.....",
    "....gnnnnnng....",
    "....gnssssng....",
    "....gnesesng....",
    "...gnnnnnnnng...",
    "..gnnnnnnnnnng..",
    "..gnnmmmmmmnns..",
    "..gnnmmmmmmnng..",
    "..gnnmmmmmmnng..",
    "..gnnnaaaannng..",
    "...gnnnnnnnng...",
    "...gnnnnnnnng...",
    "....dddddddd....",
    "....kkkkkkkk....",
  ],
  // The Wizard: drawn by Scout ("The Last Train Company", 67NHPG4G); picked by Jason 12/5.
  wizard: [
    "........kkk.....",
    ".......kppnk....",
    "..kk...kpnk.....",
    ".kcck.kppnk.....",
    "kcyck.kpppkk....",
    ".kcckkppprpnkk..",
    "..kdkknnnnnnnk..",
    "..kdkkksksskk...",
    "..kdk.kgwwgk....",
    "..kdkkpggkk.....",
    "..kskkpnnppk....",
    "..kdkppcnnppk...",
    "..kdkpnnnppnk...",
    "..kdkppnnpppnk..",
    "..kdkpnkwnkpnk..",
    "..kkkkkkkkkkkk..",
  ],
  // The Cleric: drawn by Ren ("Lamplit Five", 4XDMS26A); picked by Jason 12/5.
  cleric: [
    "......kkk.......",
    ".....kwwwk...k..",
    "....kwwwwwk.kmk.",
    "....kaayaakkmmmk",
    "...kgsssssgkmgmk",
    "...kgsksksgkmmmk",
    "..kkgsssssgkkdk.",
    ".kakgggggggkkdk.",
    "kakwwwwywwwwsdk.",
    ".kskwwwawwwkkdk.",
    "kykkyyyyyyykkdk.",
    ".k.kwwwwwwwkkdk.",
    "..kwwwwwwwwwkdk.",
    "...kwwwwwwwk.k..",
    "..kgggggggggk...",
    "...kkkkkkkkk....",
  ],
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
});

/**
 * Each kind's main colour (a palette letter): the token's ring and the hero cards' edge; no two kinds share one, and
 * none is a board marker's (ARENA_MARKER_COLOURS). The Cinder's is tan, its ash (2026-12-05: it was amber, the turn
 * marker's own colour, so a Cinder looked like it held the turn).
 */
export const ARENA_COLOURS: Readonly<Record<ArenaUnitKind, string>> = Object.freeze({
  knight: "b", rogue: "l", wizard: "p", cleric: "w", goblin: "o", ogre: "m", archer: "d", walker: "g", hookman: "f", cinder: "t",
});

/**
 * The board's markers, which a kind's ring must never look like: the turn's ring (NOW: the site's accent, --accent) and
 * a target's ring (the site's pink, --pink), as apps/web arena/Arena.css draws them (apps/web's arena-model.test.ts
 * holds these to styles.css).
 */
export const ARENA_MARKER_COLOURS = Object.freeze({ turn: "#f2a541", target: "#ef6f8c" });
