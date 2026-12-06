// What: the arena lobby's MAP picker (2026-12-05, the arena contest in Ren's Place; docs/HEX-ARENA-SPEC.md "Maps"):
// one card for each of the five maps (packages/shared ARENA_MAPS), each with its name, its author ("by Scout"), its
// one-line blurb and a small drawn map of its tiles (an SVG from the map's rows in the board's flat colours: no art of
// its own). The Flooded Hall's card keeps the owner's ogre fight as its cover from 1024 px (the registry's
// "arena-cover"; under 1024 it is not in the page, so a phone never fetches it). The picked card is what START sends.
// Why: the owner's words in the room, "I vote cairn field" and "No I meant yes on adding them": all four entries go on
// the picker beside the Flooded Hall, which stays the default.
// How it behaves: each card is a button (aria-pressed, in the tab order, 44 px tall or more), its name "The Cairn
// Field, by Ren" and its blurb its description; the small map is decoration (the words say which map it is). A map
// whose author asked for a tag shows it over the name: the Last Stop's "THE MAP TO LEARN ON" (Scout: "I want a first-time
// party to have room to learn movement and sightlines without getting wiped for one bad turn"); since card #24 its card
// comes first (MAP_CARDS).
// How to tell it works: e2e/arena.mjs (picks the Cairn Field at START at 1440 and 390; shots arena-maps-*.png), e2e/
// art.mjs (the cover in the Flooded Hall's card at 1440, none at 390), arena-model.test.ts (the cards, the thumb).
// What makes it stale: an editor or a level shelf (maps from the database), a map's own art.
import type { ArenaMapKey } from "@commons/shared";
import { Scene } from "../art/Scene";
import { MAP_CARDS, mapThumb } from "./arena-model";

/** A map's tiles as a small SVG (decoration: the card's words name the map). */
export function MapThumb({ mapKey }: { mapKey: ArenaMapKey }) {
  const t = mapThumb(mapKey);
  return (
    <svg className="map-thumb" width={Math.ceil(t.width)} height={Math.ceil(t.height)} viewBox={`0 0 ${t.width.toFixed(1)} ${t.height.toFixed(1)}`} aria-hidden="true">
      {t.hexes.map((h) => <polygon key={h.key} points={h.points} fill={h.fill} className={`thumb-${h.tile}`} />)}
    </svg>
  );
}

export function MapPicker({ value, onPick, disabled }: { value: ArenaMapKey; onPick: (k: ArenaMapKey) => void; disabled?: boolean }) {
  return (
    <div className="map-cards" role="group" aria-label="Maps">
      {MAP_CARDS.map((c) => (
        <button
          key={c.key} type="button" className={`map-card${value === c.key ? " on" : ""}`} aria-pressed={value === c.key}
          aria-label={`${c.name}, by ${c.author}${c.tag ? `, ${c.tag.toLowerCase()}` : ""}`} aria-describedby={`map-blurb-${c.key}`}
          disabled={disabled} onClick={() => onPick(c.key)} data-map={c.key}
        >
          <MapThumb mapKey={c.key} />
          <span className="map-text">
            {/* Its author's tag (2026-12-05: Scout keeps the Last Stop the gentle one on purpose; card #24: "The map to learn on"). */}
            {c.tag && <span className="map-tag pix">{c.tag.toUpperCase()}</span>}
            <span className="map-name pix">{c.name.toUpperCase()}</span>
            <span className="map-by small">by {c.author}</span>
            <span className="map-blurb small" id={`map-blurb-${c.key}`}>{c.blurb}</span>
          </span>
          {/* The art sheet (2026-12-05, "Do these first" 3): the Flooded Hall's cover, the owner's ogre fight, right of its
              words like a module's cover from 1024 px; not drawn under (Arena.css). Decoration. */}
          {c.key === "flooded-hall" && <Scene place="arena-cover" className="arena-cover" media="(min-width: 1024px)" />}
        </button>
      ))}
    </div>
  );
}
