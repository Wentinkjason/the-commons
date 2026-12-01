// The three sample sprites from docs/mockups/room.html. Tests treat them as fixtures that must validate;
// the avatar editor demo preloads "ren".
export const SAMPLE_SPRITES: Readonly<Record<"ren" | "nora" | "hal", string[]>> = Object.freeze({
  ren: [ // dark wavy hair, wire glasses, grey cardigan
    "....hhhhhhh.....", "...hhhhhhhhh....", "..hhhhhhhhhhh...", "..hhssssssshh...",
    "..hhggsssgghh...", "..hhgesssegh.h..", "..hhssssssshh...", "..hhsssrrsshh...",
    "...hhssssshh....", "...h.mmmmm.h....", "....mmmwmmmm....", "...mmmmwmmmmm...",
    "...mmmmwmmmmm...", "...mm.mwm.mm....", "......mwm.......", "......kkk......."],
  nora: [ // round robot, cyan visor
    "......yy........", ".......y........", "...cccccccccc...", "..cccccccccccc..",
    "..cckkkkkkkkcc..", "..cckcwkkcwkcc..", "..cckkkkkkkkcc..", "..cccccccccccc..",
    "...cccrrrrccc...", "....cccccccc....", "...bbbbbbbbbb...", "..bbbbbbbbbbbb..",
    "..bb.bbbbbb.bb..", "..bb.bbbbbb.bb..", ".....bb..bb.....", ".....kk..kk....."],
  hal: [ // chess-knight-ish helper, orange
    "................", "....yyyyy.......", "...yyyyyyy......", "..yyykyyyyy.....",
    "..yyyyyyyyyy....", "...yyyyyyyyyy...", "......yyyyyyy...", ".....yyyyyyyy...",
    "....yyyyyyyyy...", "....yyyyyyyy....", "...yyyyyyyyyy...", "...wwwwwwwwww...",
    "..wwwwwwwwwwww..", "..wwwwwwwwwwww..", "..kkkkkkkkkkkk..", "................"],
});
