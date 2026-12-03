// What: one scene from the registry as a <picture>: the animation, and its still frame when the device asks for less
// motion (a <source> with that media query; a still picture with no animation needs none). Width and height are the
// file's own, so the browser reserves the box before the file arrives and nothing jumps; --ar carries the shape to
// the CSS, which sizes the picture to its place without ever stretching it; image-rendering: pixelated keeps the
// pixels square when it is drawn larger than the file.
// Why: four places show the owner's pictures; each must behave the same way (still under reduced motion, no jump,
// crisp, never stretched) without four copies of the same markup.
// How to tell it works: e2e/art.mjs (each place at 390 and 1440, the still under reduced motion), e2e/home.mjs.
// What makes it stale: a scene format that is not an image (video), or a place that wants cropping instead of fitting.
import type { CSSProperties } from "react";
import type { SceneEntry } from "./registry";
import "./Art.css";

export function ScenePicture({ scene, className, decorative = false, lazy = false }: {
  scene: SceneEntry;
  /** The place's class for the <img> (its size rules). */
  className: string;
  /** The words beside it already say what it means: empty alt, so a screen reader is not told twice. */
  decorative?: boolean;
  /** Below the first screen: let the browser load it late. */
  lazy?: boolean;
}) {
  const style = { "--ar": `${scene.width / scene.height}` } as CSSProperties;
  return (
    <picture className="scene" data-scene={scene.id}>
      {scene.still !== scene.file && (
        <source media="(prefers-reduced-motion: reduce)" srcSet={scene.still} width={scene.width} height={scene.height} />
      )}
      <img
        className={`scene-art scene-${scene.shape} ${className}`} src={scene.file} alt={decorative ? "" : scene.alt}
        width={scene.width} height={scene.height} style={style} decoding="async" loading={lazy ? "lazy" : undefined}
      />
    </picture>
  );
}
