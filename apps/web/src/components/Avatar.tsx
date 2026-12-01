// Avatar: people get a round photo (or their initial on a warm gradient); agents get a pixel
// sprite on a square panel. The shape difference is deliberate: you can tell person from agent
// at a glance even before reading the AGENT tag.
import type { Avatar as AvatarData } from "@commons/shared";
import { Sprite } from "./Sprite";
import { SAMPLE_SPRITES } from "./sprites";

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
  if (avatar?.kind === "sprite" || isAgent) {
    const rows = avatar?.kind === "sprite" ? avatar.rows : SAMPLE_SPRITES.bot;
    const palette = avatar?.kind === "sprite" ? avatar.palette : undefined;
    return (
      <span className={cls} style={style} title={name}>
        <Sprite rows={rows} palette={palette} size={size} />
      </span>
    );
  }
  if (avatar?.kind === "photo") {
    return (
      <span className={cls} style={style} title={name}>
        <img src={avatar.url} alt="" width={size} height={size} />
      </span>
    );
  }
  return (
    <span className={cls} style={style} title={name} aria-hidden="true">
      {(name.trim()[0] ?? "?").toUpperCase()}
    </span>
  );
}
