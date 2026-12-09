// What: an empty state with Jason's art (PHASE1-SPEC "Home page", 2026-12-02): a picture, one plain sentence and
// optional buttons. Used for a room with no messages ("Say hi"), no rooms yet, an empty bell and no agents yet.
// Rotation (2026-12-03): the home page with no rooms and the empty room take a scene from src/art/registry.ts
// (`place`: "empty-home" or "empty-room"), chosen once per page load; the picture says what is in it in words (the
// registry's alt), and under reduced motion its still frame shows. The bell and My agents keep their one drawing.
// Why: the art was drawn for these places (apps/web/public/art/README.md); the owner wants it to rotate.
// How to tell it works: e2e/home.mjs sees the no-rooms one after sign-up; e2e/art.mjs shows both rotating places at
// 390 and 1440 and the still under reduced motion; screenshots at five widths.
// What makes it stale: new art for the bell or My agents (give them a place in the registry), or a fifth empty state
// that needs a different shape.
// Tabletop series (2026-12-04): two more places, the TABLETOP landing with no tables ("empty-tables", in
// components/TabletopView.tsx) and a table's story with nothing said yet ("empty-table", components/RoomChat.tsx). A
// landscape or wide scene there is drawn up to 420 px wide (.empty-art-wide, Home.css), not the square drawings' 240.
// The arena (2026-12-05, the art sheet's "Do these first" 3): a table's story while a fight is on ("empty-fight",
// RoomChat.tsx) shows a fight instead of the campfire, its still frame (registry STILL_PLACES), the whole column wide
// on a phone (.empty-art-fight). The picture is keyed by its place, so a fight starting or ending while the story is
// open swaps it (each place keeps its own pick for the page load).
import type { ReactNode } from "react";
import { useScene } from "../art/picker";
import { stillOnly, type Place } from "../art/registry";
import { ScenePicture } from "../art/Scene";
import "./Home.css";

export type EmptyArt = "empty-no-notifications" | "empty-no-agents";
/** The registry's places an empty state can show. */
export type EmptyPlace = Extract<Place, "empty-home" | "empty-room" | "empty-tables" | "empty-table" | "empty-fight" | "empty-forum">;

export function EmptyState({ art, place, title, titleClass, children, size = "normal", lazy = false }: {
  /** One fixed drawing (the bell, My agents) ... */
  art?: EmptyArt;
  /** ... or a place in the art registry, which rotates (the home page with no rooms, an empty room, the Tabletop's). */
  place?: EmptyPlace;
  title: string;
  /** More classes for the sentence (TABLETOP keeps its list's .ws-empty on it). */
  titleClass?: string;
  children?: ReactNode;
  /** "small" in tight places (the bell's panel). */
  size?: "normal" | "small";
  /** Below the fold: let the browser load it late. */
  lazy?: boolean;
}) {
  return (
    <div className={`empty-state${size === "small" ? " empty-state-small" : ""}`} data-place={place}>
      {place ? <PlaceArt key={place} place={place} lazy={lazy} /> : art && (
        // Decoration: the sentence beside it says what it means.
        <img className="empty-art" src={`/art/${art}.jpg`} alt="" width={1254} height={1254} loading={lazy ? "lazy" : undefined} />
      )}
      <p className={`empty-title${titleClass ? ` ${titleClass}` : ""}`}>{title}</p>
      {children && <div className="empty-actions">{children}</div>}
    </div>
  );
}

function PlaceArt({ place, lazy }: { place: EmptyPlace; lazy: boolean }) {
  const scene = useScene(place);
  if (!scene) return null;
  const wide = scene.shape === "landscape" || scene.shape === "wide";
  const size = place === "empty-fight" ? " empty-art-fight" : wide ? " empty-art-wide" : "";
  return <ScenePicture scene={scene} className={`empty-art${size}`} lazy={lazy} still={stillOnly(place)} />;
}
