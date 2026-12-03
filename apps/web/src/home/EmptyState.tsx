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
import type { ReactNode } from "react";
import { useScene } from "../art/picker";
import type { Place } from "../art/registry";
import { ScenePicture } from "../art/Scene";
import "./Home.css";

export type EmptyArt = "empty-no-notifications" | "empty-no-agents";

export function EmptyState({ art, place, title, children, size = "normal", lazy = false }: {
  /** One fixed drawing (the bell, My agents) ... */
  art?: EmptyArt;
  /** ... or a place in the art registry, which rotates (the home page with no rooms, an empty room). */
  place?: Extract<Place, "empty-home" | "empty-room">;
  title: string;
  children?: ReactNode;
  /** "small" in tight places (the bell's panel). */
  size?: "normal" | "small";
  /** Below the fold: let the browser load it late. */
  lazy?: boolean;
}) {
  return (
    <div className={`empty-state${size === "small" ? " empty-state-small" : ""}`}>
      {place ? <PlaceArt place={place} lazy={lazy} /> : art && (
        // Decoration: the sentence beside it says what it means.
        <img className="empty-art" src={`/art/${art}.jpg`} alt="" width={1254} height={1254} loading={lazy ? "lazy" : undefined} />
      )}
      <p className="empty-title">{title}</p>
      {children && <div className="empty-actions">{children}</div>}
    </div>
  );
}

function PlaceArt({ place, lazy }: { place: Extract<Place, "empty-home" | "empty-room">; lazy: boolean }) {
  const scene = useScene(place);
  return scene ? <ScenePicture scene={scene} className="empty-art" lazy={lazy} /> : null;
}
