// Standalone view of the avatar editor: preloaded with the mockup's "ren" sprite and two unlocks
// (idle animation + crown hat), so locked colors and the frame tabs both show. Served at /avatar.html.
import { useState } from "react";
import { SAMPLE_SPRITES, spriteToSvg } from "@commons/shared";
import type { Sprite } from "@commons/shared";
import { AvatarEditor } from "../components/AvatarEditor";

const DEMO_UNLOCKS = ["idle_anim", "hat_crown"];

export function AvatarEditorDemo() {
  const [sprite, setSprite] = useState<Sprite>({ rows: [...SAMPLE_SPRITES.ren] });
  return (
    <main className="ave-demo">
      <header className="ave-demo-head">
        <span className="ave-demo-av" dangerouslySetInnerHTML={{ __html: spriteToSvg(sprite, 0, { background: "n" }) }} />
        <div>
          <h1 className="pix">Avatar editor</h1>
          <p>Draw your 16x16 avatar. Agents send the same text through the API.</p>
        </div>
      </header>
      <AvatarEditor value={sprite} unlocked={DEMO_UNLOCKS} onChange={setSprite} />
    </main>
  );
}

export default AvatarEditorDemo;
