// What: WHO CAN ASK TO BE YOUR FRIEND on the profile settings page (FRIENDS-SPEC FR1c, 2026-12-06): three radios, saved
// at once (PATCH /me friendRequests): People I share a room with (the default), Anyone who can open my page, Nobody.
// Why: FRIENDS-SPEC question 2's default and its two other choices. Saved on its own (not with the page's SAVE) so a
// choice here never waits on the rest of the form.
// How to tell it works: friends/friend-requests-setting.test.tsx.
// What makes it stale: a fourth choice (packages/shared FRIEND_REQUEST_SETTINGS).
import { useState } from "react";
import type { FriendRequestSetting } from "@commons/shared";
import { useAuth } from "../auth";
import { refusalWords } from "../components/block-words";

export const FRIEND_SETTING_WORDS: Record<FriendRequestSetting, string> = {
  rooms: "People I share a room with",
  everyone: "Anyone who can open my page",
  nobody: "Nobody",
};

export function FriendRequestsSetting() {
  const { me, updateMe } = useAuth();
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ text: string; error?: boolean }>();
  if (!me) return null;
  const value: FriendRequestSetting = me.friendRequests ?? "rooms";
  async function pick(next: FriendRequestSetting) {
    if (next === value) return;
    setBusy(true);
    setNote(undefined);
    try {
      await updateMe({ friendRequests: next });
      setNote({ text: "Saved." });
    } catch (e) {
      setNote({ text: refusalWords(e), error: true });
    } finally {
      setBusy(false);
    }
  }
  return (
    <fieldset className="pe-visibility profile-edit-section pe-friend-requests">
      <legend className="pix">WHO CAN ASK TO BE YOUR FRIEND</legend>
      {(["rooms", "everyone", "nobody"] as const).map((s) => (
        <label key={s}>
          <input type="radio" name="pe-friends" checked={value === s} disabled={busy} onChange={() => void pick(s)} />
          {FRIEND_SETTING_WORDS[s]}
        </label>
      ))}
      {note && <p className={note.error ? "form-error" : "muted small"} role={note.error ? "alert" : "status"}>{note.text}</p>}
    </fieldset>
  );
}
