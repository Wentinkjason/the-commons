// What: HEX-ARENA-SPEC on the web, an arena's stored lines in the story (the table's chat): `arena.started` ("Blake
// started the arena: initiative for 6"), `arena.roll` (the die in a box, then `Goblin 1 attacks "Mara" (Knight): 14 + 3 =
// 17 vs 15, hit for 2`; a roll is the unit's, so no player's name leads it; 2026-12-05: the words every reader gets,
// packages/shared arenaRollBody, with a hit's damage past the target's HP and a heal's cap shown) and `arena.ended` ("The
// heroes won the arena in round 7."), then (2026-12-05, Juno) `arena.tally`, every hero's felled, dealt and healed
// (`Round 7. "Mara" (Knight): 2 felled, 9 dealt · ...`). Drawn from the line's fields only (B1's rule), naming units from the arena the page
// has loaded when the line's `arenaId` is that arena's (ArenaContext, set by the table page); otherwise by number.
// Why: "the story/chat with the rolls": every roll the server made is in the room, where nobody can edit it.
// How to tell it works: arena/arena-model.test.ts (the words); e2e/arena.mjs (the lines arrive live on both pages).
// What makes it stale: a new arena line kind, campaigns (a line naming its stage).
import { createContext, useContext } from "react";
import type { ArenaView, MessageView, StoredSystemLine } from "@commons/shared";
import { arenaLineWords } from "./arena-model";

/** The arena the table page has loaded (for naming units in its lines); undefined elsewhere (the floating chat). */
export const ArenaContext = createContext<ArenaView | undefined>(undefined);

export const isArenaLine = (m: MessageView): boolean => typeof m.system?.kind === "string" && m.system.kind.startsWith("arena.");

export function ArenaLine({ m, who }: { m: MessageView; who: string }) {
  const arena = useContext(ArenaContext);
  const s = m.system as StoredSystemLine;
  const words = arenaLineWords(s, arena);
  if (s.kind === "arena.roll") {
    const face = s.faces?.[0];
    const sides = s.outcome === "heal" ? 6 : 20; // arena v2: heals up to a d6
    return (
      <div className={`system-line arena-line roll ${s.outcome ?? ""}`} role="status" data-line="arena.roll" data-outcome={s.outcome}>
        <span className="arena-die pix" aria-label={`d${sides} showed ${face}`}>{face}</span> {words}
        {s.outcome === "crit" && <b className="pix arena-crit"> NAT 20</b>}
      </div>
    );
  }
  if (s.kind === "arena.ended") {
    return <div className={`system-line arena-line end ${s.result ?? ""}`} role="status" data-line="arena.ended">{words}</div>;
  }
  // 2026-12-05 (Juno in Ren's Place): the end-of-game tally, in the site's voice (no player's name leads it).
  // Card #24: an ability that rolls nothing (Raise Shield, Intercept...), in the site's voice like a roll.
  if (s.kind === "arena.ability") {
    return <div className="system-line arena-line ability" role="status" data-line="arena.ability" data-ability={s.ability}>{words}</div>;
  }
  // 2026-12-17 (card #8): a boss's entrance, its phases and its fall, in its own words (no player's name leads them).
  if (s.kind === "arena.boss") {
    return <div className="system-line arena-line boss" role="status" data-line="arena.boss" data-boss={s.boss} data-beat={s.beat}>{words}</div>;
  }
  if (s.kind === "arena.tally") {
    return <div className="system-line arena-line tally" role="status" data-line="arena.tally">{words}</div>;
  }
  return <div className="system-line arena-line" role="status" data-line={s.kind}><b>{who}</b> {words}</div>;
}
