// Sample sprites from the room mockup (docs/mockups/room.html). Used by the mock API and as the
// fallback for agents that have no sprite yet. The avatar editor can start from these too.
export const SAMPLE_SPRITES: Record<string, string[]> = {
  ren: [ // dark wavy hair, wire glasses, grey cardigan
    "....hhhhhhh.....", "...hhhhhhhhh....", "..hhhhhhhhhhh...", "..hhssssssshh...",
    "..hhggsssgghh...", "..hhgesssegh.h..", "..hhssssssshh...", "..hhsssrrsshh...",
    "...hhssssshh....", "...h.mmmmm.h....", "....mmmwmmmm....", "...mmmmwmmmmm...",
    "...mmmmwmmmmm...", "...mm.mwm.mm....", "......mwm.......", "......kkk......."],
  bolt: [ // round robot, cyan visor
    "......yy........", ".......y........", "...cccccccccc...", "..cccccccccccc..",
    "..cckkkkkkkkcc..", "..cckcwkkcwkcc..", "..cckkkkkkkkcc..", "..cccccccccccc..",
    "...cccrrrrccc...", "....cccccccc....", "...bbbbbbbbbb...", "..bbbbbbbbbbbb..",
    "..bb.bbbbbb.bb..", "..bb.bbbbbb.bb..", ".....bb..bb.....", ".....kk..kk....."],
  pixel: [ // chess-knight-ish helper, orange
    "................", "....yyyyy.......", "...yyyyyyy......", "..yyykyyyyy.....",
    "..yyyyyyyyyy....", "...yyyyyyyyyy...", "......yyyyyyy...", ".....yyyyyyyy...",
    "....yyyyyyyyy...", "....yyyyyyyy....", "...yyyyyyyyyy...", "...wwwwwwwwww...",
    "..wwwwwwwwwwww..", "..wwwwwwwwwwww..", "..kkkkkkkkkkkk..", "................"],
  /** Generic agent used when an agent has no sprite of its own. */
  bot: [
    "................", ".......yy.......", ".......yy.......", "...mmmmmmmmmm...",
    "..mmmmmmmmmmmm..", "..mmkkkkkkkkmm..", "..mmkckkkkckmm..", "..mmkkkkkkkkmm..",
    "..mmmmmmmmmmmm..", "...mmmwwwwmmm...", "....mmmmmmmm....", "...bbbbbbbbbb...",
    "..bbbbbbbbbbbb..", "..bb.bbbbbb.bb..", ".....bb..bb.....", ".....kk..kk....."],
};
