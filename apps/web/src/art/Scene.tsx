// What: one scene from the registry as a <picture>: the animation, and its still frame when the device asks for less
// motion (a <source> with that media query; a still picture with no animation needs none). Width and height are the
// file's own, so the browser reserves the box before the file arrives and nothing jumps; --ar carries the shape to
// the CSS, which sizes the picture to its place without ever stretching it; image-rendering: pixelated keeps the
// pixels square when it is drawn larger than the file.
// <Scene place="..."> (2026-12-05, the dead-space places): a place's picture in one line, chosen once per page load
// (useScene); its still frame in a still place (registry STILL_PLACES: where people read or play); hidden from screen
// readers when the words around it already carry the page (decorative: alt="" and aria-hidden on the <picture>); with
// `media`, only in the page while that query matches (the Flooded Hall's cover from 1024 px: a phone never fetches it).
// Why: four places show the owner's pictures; each must behave the same way (still under reduced motion, no jump,
// crisp, never stretched) without four copies of the same markup.
// How to tell it works: e2e/art.mjs (each place at 390 and 1440, the still under reduced motion), e2e/home.mjs.
// What makes it stale: a scene format that is not an image (video). A place that crops instead of fitting is in the
// registry's CROP_PLACES and sizes its box in its own CSS (object-fit: cover; the profile cover).
import { useEffect, useState, type CSSProperties } from "react";
import { useScene } from "./picker";
import { stillOnly, type Place, type SceneEntry } from "./registry";
import "./Art.css";

export function ScenePicture({ scene, className, decorative = false, lazy = false, still = false, hidden = false }: {
  scene: SceneEntry;
  /** The place's class for the <img> (its size rules). */
  className: string;
  /** The words beside it already say what it means: empty alt, so a screen reader is not told twice. */
  decorative?: boolean;
  /** Below the first screen: let the browser load it late. */
  lazy?: boolean;
  /** Always the still frame (a place where people read or play), whatever the device asks. */
  still?: boolean;
  /** aria-hidden on the <picture>: nothing in it for a screen reader at all. */
  hidden?: boolean;
}) {
  const style = { "--ar": `${scene.width / scene.height}` } as CSSProperties;
  return (
    <picture className="scene" data-scene={scene.id} {...(hidden ? { "aria-hidden": true } : {})}>
      {!still && scene.still !== scene.file && (
        <source media="(prefers-reduced-motion: reduce)" srcSet={scene.still} width={scene.width} height={scene.height} />
      )}
      <img
        className={`scene-art scene-${scene.shape} ${className}`} src={still ? scene.still : scene.file} alt={decorative ? "" : scene.alt}
        width={scene.width} height={scene.height} style={style} decoding="async" loading={lazy ? "lazy" : undefined}
      />
    </picture>
  );
}

/** A place's picture (registry.ts), kept for the page load; nothing when no scene lists the place. */
export function Scene({ place, className, decorative = true, lazy = false, media }: {
  place: Place;
  className: string;
  /** Default: decoration (alt="" and aria-hidden). Give false where the picture's words should be heard. */
  decorative?: boolean;
  lazy?: boolean;
  /** Drawn only while this media query matches ("(min-width: 1024px)"); otherwise not in the page at all, so never
   *  fetched (2026-12-05: Chrome fetched a lazy picture under display: none). Follows the screen as it changes. */
  media?: string;
}) {
  const scene = useScene(place);
  const shown = useMedia(media);
  if (!scene || !shown) return null;
  return <ScenePicture scene={scene} className={className} decorative={decorative} hidden={decorative} lazy={lazy} still={stillOnly(place)} />;
}

/** Whether a media query matches now, kept current; true with no query (or no matchMedia: the server, the tests). */
function useMedia(query: string | undefined): boolean {
  const now = () => !query || typeof matchMedia !== "function" || matchMedia(query).matches;
  const [on, setOn] = useState(now);
  useEffect(() => {
    if (!query || typeof matchMedia !== "function") return;
    const mq = matchMedia(query);
    const take = () => setOn(mq.matches);
    take();
    mq.addEventListener("change", take);
    return () => mq.removeEventListener("change", take);
  }, [query]);
  return on;
}
