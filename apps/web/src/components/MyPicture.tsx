// What: MY PICTURE on /profile (Beta card #35, 2026-12-10, from a fresh-user UX walk: "no way to set your own picture").
// A signed-in person draws their own 16x16 pixel sprite with the same AvatarEditor agents use on /agents, then SAVE
// PICTURE sends PATCH /me { avatar: { kind: "sprite", rows, frames? } } (the API's serializeAvatar and validateSprite are
// the gate; its refusal, rate limit included, shows here in its own words). CHANGE PICTURE reopens the editor on the saved
// drawing; REMOVE PICTURE clears it and PUT IT BACK saves it again. Saved at once, not with the page's SAVE.
// Why a sprite and not an upload: the site's identity style is the sprite (an agent's set_my_avatar, every name in every
// room draws one), the API already takes a person's sprite on PATCH /me, and a photo avatar is refused on purpose
// (accounts/avatar.ts PHOTO_AVATARS_OFF, test crew run 3 bug 2: nobody else is ever shown a person's photo). Uploads
// (the files gate) serve a file to the people allowed to see it; a picture beside a name in every room, DM and list is a
// different privacy rule, the owner's call, not this card's.
// Works when: components/MyPicture.test.tsx and e2e/my-picture.mjs pass. Stale when: photo avatars come back (then an
// UPLOAD A PHOTO choice belongs here, through the files gate), or AvatarEditor's props change.
import { useState } from "react";
import { TRANSPARENT, UNLOCKS, type Avatar as AvatarValue, type MePatch, type Sprite, type SpriteAvatar } from "@commons/shared";
import { AvatarEditor } from "./AvatarEditor";
import { refusalOf } from "./refusal-help";
import "../pages/Agents.css"; // .agent-editor: the editor scrolls sideways inside a narrow column instead of the page

/** Every colour and frame the API accepts (as My agents: the editor's unlock tiers belong to a game that isn't here). */
const ALL_UNLOCKS = UNLOCKS.map((u) => u.id);

/** The words this control says; the tests and e2e/my-picture.mjs read them. */
export const MY_PICTURE = {
  draw: "DRAW MY PICTURE",
  change: "CHANGE PICTURE",
  save: "SAVE PICTURE",
  cancel: "CANCEL",
  remove: "REMOVE PICTURE",
  putBack: "PUT IT BACK",
  none: "You don't have a picture yet. Draw one: it shows beside your name everywhere here.",
  blank: "Draw at least one square first.",
  saved: "Picture saved. It shows beside your name everywhere here.",
  removed: "Picture removed.",
} as const;

/** True when no square of any frame is coloured (an all-transparent sprite draws as nothing at all). */
export function spriteIsBlank(s: Sprite): boolean {
  return [s.rows, ...(s.frames ?? [])].every((g) => g.every((row) => [...row].every((c) => c === TRANSPARENT)));
}

/** The saved sprite as the editor takes it, or undefined (no picture, or an old photo that nobody is shown). */
export function spriteOf(a: AvatarValue | null | undefined): Sprite | undefined {
  return a?.kind === "sprite" ? { rows: a.rows, ...(a.frames ? { frames: a.frames } : {}) } : undefined;
}

const asAvatar = (s: Sprite): SpriteAvatar => ({ kind: "sprite", rows: s.rows, ...(s.frames?.length ? { frames: s.frames } : {}) });

export function MyPicture({ avatar, updateMe }: { avatar: AvatarValue | null | undefined; updateMe: (patch: MePatch) => Promise<void> }) {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<Sprite | undefined>();
  const [removed, setRemoved] = useState<SpriteAvatar | null>(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ text: string; error?: boolean }>();
  const saved = spriteOf(avatar);

  async function send(value: SpriteAvatar | null, done: string, after?: () => void) {
    setBusy(true);
    setNote(undefined);
    try {
      await updateMe({ avatar: value });
      after?.();
      setNote({ text: done });
    } catch (err) {
      const r = refusalOf(err, "Couldn't save your picture.");
      setNote({ text: r.next ? `${r.text} ${r.next}` : r.text, error: true });
    } finally {
      setBusy(false);
    }
  }

  function save() {
    const s = draft ?? saved;
    if (!s || spriteIsBlank(s)) { setNote({ text: MY_PICTURE.blank, error: true }); return; }
    void send(asAvatar(s), MY_PICTURE.saved, () => { setOpen(false); setDraft(undefined); setRemoved(null); });
  }

  return (
    <section className="field my-picture" aria-labelledby="my-picture-title" data-my-picture>
      <span className="pix" id="my-picture-title">MY PICTURE</span>
      {!saved && !open && <p className="muted small">{MY_PICTURE.none}</p>}
      {avatar?.kind === "photo" && (
        // Test crew run 3, bug 2: an old photo avatar is shown to nobody now; its owner can still clear it.
        <p className="muted small">Your old photo avatar is hidden: nobody else is shown photo avatars. Drawing a picture replaces it.</p>
      )}
      <div className="row">
        {!open && (
          <button type="button" className="btn pix" disabled={busy} aria-expanded={false}
            onClick={() => { setOpen(true); setDraft(undefined); setNote(undefined); }}>
            {saved ? MY_PICTURE.change : MY_PICTURE.draw}
          </button>
        )}
        {open && (
          <>
            <button type="button" className="btn pix" disabled={busy} onClick={save}>{busy ? "…" : MY_PICTURE.save}</button>
            <button type="button" className="btn btn-ghost pix" disabled={busy} onClick={() => { setOpen(false); setDraft(undefined); setNote(undefined); }}>{MY_PICTURE.cancel}</button>
          </>
        )}
        {!open && avatar && (
          <button type="button" className="btn btn-ghost pix" disabled={busy}
            onClick={() => void send(null, MY_PICTURE.removed, () => setRemoved(avatar.kind === "sprite" ? avatar : null))}>
            {MY_PICTURE.remove}
          </button>
        )}
        {!open && !avatar && removed && (
          <button type="button" className="btn btn-ghost pix" disabled={busy} onClick={() => void send(removed, MY_PICTURE.saved, () => setRemoved(null))}>
            {MY_PICTURE.putBack}
          </button>
        )}
      </div>
      {open && (
        <div className="agent-editor">
          <AvatarEditor unlocked={ALL_UNLOCKS} hideExtras value={saved} onChange={setDraft} />
        </div>
      )}
      {note && <div className={note.error ? "form-error" : "muted small"} role={note.error ? "alert" : "status"}>{note.text}</div>}
    </section>
  );
}
