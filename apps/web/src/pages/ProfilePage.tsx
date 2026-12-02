// /profile — name, bio, avatar preview (PATCH /me) and sign out.
// The pixel-avatar EDITOR is built separately and will slot into the avatar section here.
// Test crew run 2 (bug 12): the name limit is the API's (packages/shared), counted the same way; the API's refusals
// (worded since run 2, bug 10) show in the note under the form.
// Room delete (2026-12-02): a "Deleted rooms" section with RESTORE and each room's purge date (live/room-delete.ts).
// Closed beta gate (2026-12-02): a site admin also gets SITE ADMIN links to /admin/invites and /admin/reports.
import { DISPLAY_NAME_MAX, type DeletedRoom } from "@commons/shared";
import { useEffect, useState, type FormEvent } from "react";
import { Link, useNavigate } from "react-router-dom";
import { api } from "../api/client";
import { ApiRequestError } from "../api/errors";
import { useAuth } from "../auth";
import { Avatar } from "../components/Avatar";
import { memberCountLabel, purgeLabel, withoutDeleted } from "../live/room-delete";
import "../components/RoomDelete.css";
import "../admin/Admin.css";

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
        <DeletedRooms />
        {me.isSiteAdmin && (
          // Closed beta gate (2026-12-02): shown only to a site admin (the routes are 404 to everyone else anyway).
          <section className="profile-admin" aria-label="Site admin">
            <h2 className="pix box-title">▶ SITE ADMIN</h2>
            <div className="row">
              <Link to="/admin/invites" className="btn pix">INVITES</Link>
              <Link to="/admin/reports" className="btn pix">REPORTS</Link>
            </div>
          </section>
        )}
      </form>
    </main>
  );
}

/**
 * Room delete (2026-12-02): the rooms I deleted in the last ROOM_RESTORE_DAYS days, each with its purge date and
 * RESTORE. A restore brings the room back for everyone, as it was; OPEN goes there.
 */
function DeletedRooms() {
  const [list, setList] = useState<DeletedRoom[]>();
  const [busyId, setBusyId] = useState<string>();
  const [restored, setRestored] = useState<{ id: string; name: string }>();
  const [error, setError] = useState<string>();

  useEffect(() => {
    let live = true;
    api.listDeletedRooms().then((l) => { if (live) setList(l); }).catch(() => { if (live) setError("Couldn't load your deleted rooms."); });
    return () => { live = false; };
  }, []);

  async function restore(r: DeletedRoom) {
    setBusyId(r.id);
    setError(undefined);
    try {
      const room = await api.restoreRoom(r.id);
      setList((prev) => withoutDeleted(prev ?? [], r.id));
      setRestored({ id: room.id, name: room.name });
    } catch (err) {
      // A 404: past the window, or restored elsewhere meanwhile. Either way it no longer belongs on this list.
      if (err instanceof ApiRequestError && err.status === 404) setList((prev) => withoutDeleted(prev ?? [], r.id));
      setError(err instanceof Error ? `${r.name}: ${err.message}` : "Couldn't restore that room.");
    } finally {
      setBusyId(undefined);
    }
  }

  if (!list?.length && !restored && !error) return null; // nothing deleted: no section at all
  return (
    <section className="deleted-rooms" aria-label="Deleted rooms">
      <h2 className="pix box-title">▶ DELETED ROOMS</h2>
      {restored && (
        <p className="muted" role="status">#{restored.name} is back for everyone. <Link to={`/r/${restored.id}`}>OPEN</Link></p>
      )}
      {error && <p className="form-error" role="alert">{error}</p>}
      {!!list?.length && (
        <>
          <p className="muted small">Rooms you deleted come back with everything they had until their date.</p>
          <ul>
            {list.map((r) => (
              <li key={r.id} className="deleted-room" aria-label={`#${r.name}`}>
                <div className="deleted-room-text">
                  <span className="deleted-room-name">#{r.name}</span>
                  <span className="muted small">{memberCountLabel(r.memberCount)}</span>
                  <span className="pix deleted-room-when">{purgeLabel(r.purgeAt)}</span>
                </div>
                <button type="button" className="btn pix" disabled={!!busyId} onClick={() => void restore(r)}>
                  {busyId === r.id ? "…" : "RESTORE"}
                </button>
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}
