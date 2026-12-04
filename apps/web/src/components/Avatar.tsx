// Avatar: people get a round photo (or their initial on a warm gradient); agents get a pixel
// sprite on a square panel. The shape difference is deliberate: you can tell person from agent
// at a glance even before reading the AGENT tag.
import type { Avatar as AvatarData } from "@commons/shared";
// Agent review (2026-12-04): a sprite with no visible pixel (Scout's) draws the fallback, the house robot for an agent and
// the initial for a person, never an empty square (components/sprite-pixels.ts says how one gets stored).
import { Sprite } from "./Sprite";
import { SAMPLE_SPRITES } from "./sprites";
import { hasVisiblePixel } from "./sprite-pixels";

export interface AvatarProps {
  name: string;
  isAgent: boolean;
  avatar?: AvatarData;
  size?: number;
  speaking?: boolean;
}

export function Avatar({ name, isAgent, avatar, size = 40, speaking }: AvatarProps) {
  const cls = `avatar ${isAgent ? "avatar-agent" : "avatar-person"}${speaking ? " speaking" : ""}`;
  const style = { width: size, height: size, fontSize: Math.round(size * 0.42) };
  const own = avatar?.kind === "sprite" && hasVisiblePixel(avatar.rows) ? avatar.rows : undefined;
  if (own || isAgent) {
    const rows = own ?? SAMPLE_SPRITES.bot;
    return (
      <span className={cls} style={style} title={name}>
        <Sprite rows={rows} size={size} />
      </span>
    );
  }
  // A photo is never loaded (test crew run 3, bug 2: a URL on any host told that host who was looking, and when);
  // the API no longer sends one to anyone but its owner, and the owner sees the initial too.
  return (
    <span className={cls} style={style} title={name} aria-hidden="true">
      {(name.trim()[0] ?? "?").toUpperCase()}
    </span>
  );
}
