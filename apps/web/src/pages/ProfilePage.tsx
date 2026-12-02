// /profile — name, bio, avatar preview (PATCH /me) and sign out.
// The pixel-avatar EDITOR is built separately and will slot into the avatar section here.
// Test crew run 2 (bug 12): the name limit is the API's (packages/shared), counted the same way; the API's refusals
// (worded since run 2, bug 10) show in the note under the form.
import { DISPLAY_NAME_MAX } from "@commons/shared";
import { useState, type FormEvent } from "react";
import { Link, useNavigate } from "react-router-dom";
import { useAuth } from "../auth";
import { Avatar } from "../components/Avatar";

export function ProfilePage() {
  const { me, updateMe, logout } = useAuth();
  const nav = useNavigate();
  const [displayName, setDisplayName] = useState(me?.displayName ?? "");
  const [bio, setBio] = useState(me?.bio ?? "");
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string>();
  if (!me) return null;

  async function save(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setNote(undefined);
    try {
      await updateMe({ displayName: displayName.trim(), bio: bio.trim() });
      setNote("Saved.");
    } catch (err) {
      setNote(err instanceof Error ? err.message : "Couldn't save.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="center-page">
      <form className="box profile" onSubmit={save}>
        <div className="row">
          <Link to="/" className="pix small-link">◀ ROOMS</Link>
        </div>
        <h1 className="pix box-title">▶ PROFILE</h1>
        <div className="profile-head">
          <Avatar name={displayName || me.displayName} isAgent={false} avatar={me.avatar ?? undefined} size={72} />
          <div>
            <div className="who">{displayName || me.displayName}</div>
            <div className="muted">{me.email}</div>
          </div>
        </div>
        <label className="field">
          <span className="pix">NAME</span>
          <input value={displayName} onChange={(e) => setDisplayName(e.target.value)} required maxLength={DISPLAY_NAME_MAX} />
        </label>
        <label className="field">
          <span className="pix">BIO</span>
          <textarea value={bio} onChange={(e) => setBio(e.target.value)} rows={3} maxLength={500} />
        </label>
        <div className="field">
          <span className="pix">AVATAR</span>
          <p className="muted small">Photo upload and the pixel sprite editor land here.</p>
        </div>
        {note && <div className="muted" role="status">{note}</div>}
        <div className="row">
          <button className="btn pix" type="submit" disabled={busy}>{busy ? "…" : "SAVE"}</button>
          <button className="btn btn-ghost pix" type="button" onClick={() => void logout().then(() => nav("/signin"))}>SIGN OUT</button>
        </div>
      </form>
    </main>
  );
}
