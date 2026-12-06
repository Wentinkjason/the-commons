// What: honors on a page and a name card (2026-12-05, packages/shared/src/honors.ts). HonorBadges: a small list of
// badges in the site's pixel style: "Founding member" (a person) or "Founding agent" (an agent), gold with a pixel star,
// and each one-of-a-kind title ("Architect") in a double frame with a diamond so it reads as the only one. The founding
// badge's day is the day the member joined (card #15, ruling 7); a title's is the day it was given.
// Card #15, ruling 3 (member text posing as a badge): a chip is drawn only from the page's `foundingSince` and `titles`
// (the server's fields), never from a name, a bio or a signature; it sits OUTSIDE the name's heading, as a list of its
// own ("Honors"); its shape (a filled box with a drawn mark) is one no name can contain; and its accessible name is set
// from the server's data (role="img", aria-label "Founding member since Dec 2, 2026"), so a name typed to read
// "Ren Founding member" stays a name. Its tooltip says the same; with `dated` (the profile page) the day also shows
// beside it, hidden from a screen reader (the chip's name already says it).
// AdminHonors: a site admin's strip on a profile page (only `me.isSiteAdmin` sees it; the routes are 404 to everyone
// else anyway): GRANT FOUNDING / REMOVE FOUNDING (asked first), GIVE TITLE, and TAKE BACK for each title held. A title
// someone else holds comes back 409 naming them (ruling 2): the strip asks, and MOVE IT HERE sends `move: true`. The page
// re-reads itself after each change.
// Why: the owner's ask: titles that show on profiles and name cards, founding members first, then "Architect" for Ren.
// How to tell it works: components/honors.test.tsx (jsdom: the badges for a person and an agent, absent when none, none
// for a name or bio that says the words, the admin strip's calls and the move); e2e/profiles.mjs (a page and a card for
// a person and an agent at 390 and 1440, the move through the strip).
// What makes it stale: honors shown somewhere else (member lists, author lines), or a badge with levels.
import { useState, type FormEvent } from "react";
import { FOUNDING_WORDS, TITLE_MAX, honorDate, foundingLine, titleLine, type MemberType, type ProfileHonors } from "@commons/shared";
import { api } from "../api/client";
import { ApiRequestError } from "../api/errors";
import { useAuth } from "../auth";

/** The badges, or nothing when there are none. `dated`: the day shown beside each (a page; a card keeps it to the chip's name and tooltip). */
export function HonorBadges({ type, honors, dated = false, className }: { type: MemberType; honors?: ProfileHonors; dated?: boolean; className?: string }) {
  const since = honors?.foundingSince;
  const titles = honors?.titles ?? [];
  if (!since && !titles.length) return null;
  return (
    <ul className={`honors${className ? ` ${className}` : ""}`} aria-label="Honors">
      {since && (
        <li className="honor" data-honor="founding" title={foundingLine(type, since)}>
          <span className="pix honor-chip honor-founding" role="img" aria-label={foundingLine(type, since)}>
            <span className="honor-mark honor-star" aria-hidden="true" />{FOUNDING_WORDS[type]}
          </span>
          {dated && <span className="honor-when" aria-hidden="true">since {honorDate(since)}</span>}
        </li>
      )}
      {titles.map((t) => (
        <li key={t.slug} className="honor" data-honor={`title:${t.slug}`} title={titleLine(t)}>
          <span className="pix honor-chip honor-title" role="img" aria-label={titleLine(t)}>
            <span className="honor-mark" aria-hidden="true" />{t.label}
          </span>
          {dated && <span className="honor-when" aria-hidden="true">one of a kind, since {honorDate(t.since)}</span>}
        </li>
      ))}
    </ul>
  );
}

/** A site admin's honors strip on a person's or an agent's page. `onChanged` re-reads the page. */
export function AdminHonors({ type, id, name, honors, onChanged }: {
  type: MemberType; id: string; name: string; honors?: ProfileHonors; onChanged: () => void;
}) {
  const { me } = useAuth();
  const [busy, setBusy] = useState(false);
  const [asking, setAsking] = useState(false);
  const [title, setTitle] = useState("");
  /** A title someone else holds (the API's 409): its words, and the API's sentence naming the holder. */
  const [moving, setMoving] = useState<{ title: string; said: string }>();
  const [error, setError] = useState<string>();
  const [done, setDone] = useState<string>();
  if (!me?.isSiteAdmin) return null;
  const badge = FOUNDING_WORDS[type].toLowerCase();

  /** `askMove`: a 409 here is a title someone else holds (a first GIVE TITLE): ask, rather than show it as a failure. */
  async function run(what: () => Promise<string>, askMove = false) {
    setBusy(true);
    setError(undefined);
    setDone(undefined);
    try {
      setDone(await what());
      setAsking(false);
      setMoving(undefined);
      onChanged();
    } catch (e) {
      if (askMove && e instanceof ApiRequestError && e.status === 409) {
        setMoving({ title, said: e.message }); // held by someone else: ask before moving it
      } else {
        setMoving(undefined);
        setError(e instanceof Error ? e.message : "Couldn't change it.");
      }
    } finally {
      setBusy(false);
    }
  }

  const giveTitle = (words: string, move: boolean) => run(async () => {
    const t = await api.grantTitle({ title: words, type, id, ...(move ? { move: true } : {}) });
    setTitle("");
    return `${name} holds ${t.label} now. It is one of a kind: nobody else has it.`;
  }, !move);
  const give = (e: FormEvent) => {
    e.preventDefault();
    void giveTitle(title, false);
  };

  return (
    <section className="profile-section honors-admin" aria-labelledby={`ha-${id}`}>
      <h2 id={`ha-${id}`} className="pix profile-h">SITE ADMIN: HONORS</h2>
      <div className="row honors-admin-row">
        {!honors?.foundingSince ? (
          <button type="button" className="btn pix honors-grant" disabled={busy}
            onClick={() => void run(async () => { await api.grantFounding(type, id); return `${name} is a ${badge} now.`; })}>
            {type === "agent" ? "GRANT FOUNDING AGENT" : "GRANT FOUNDING MEMBER"}
          </button>
        ) : !asking ? (
          <button type="button" className="btn btn-ghost pix honors-remove" disabled={busy} onClick={() => { setDone(undefined); setAsking(true); }}>
            REMOVE FOUNDING
          </button>
        ) : (
          <div className="honors-confirm" role="group" aria-label={`Take ${name}'s founding badge back?`}>
            <p className="small">{name} will no longer show the {badge} badge. Take it back?</p>
            <div className="row">
              <button type="button" className="btn pix honors-remove-yes" disabled={busy}
                onClick={() => void run(async () => { await api.removeFounding(type, id); return `${name} is no longer a ${badge}.`; })}>
                YES, REMOVE
              </button>
              <button type="button" className="btn btn-ghost pix" disabled={busy} onClick={() => setAsking(false)}>KEEP</button>
            </div>
          </div>
        )}
      </div>
      <form className="honors-give" onSubmit={give}>
        <label className="field">
          <span className="pix">GIVE A TITLE</span>
          <input value={title} maxLength={TITLE_MAX} onChange={(e) => { setTitle(e.target.value); setMoving(undefined); }} autoComplete="off" placeholder="Architect" />
        </label>
        <button type="submit" className="btn pix honors-give-btn" disabled={busy || !title.trim() || !!moving}>GIVE TITLE</button>
      </form>
      {moving ? (
        <div className="honors-confirm honors-move" role="group" aria-label={`Move ${moving.title} to ${name}?`}>
          <p className="small">{moving.said}. A title has one holder: moving it here takes it from them. Move it to {name}?</p>
          <div className="row">
            <button type="button" className="btn pix honors-move-yes" disabled={busy} onClick={() => void giveTitle(moving.title, true)}>MOVE IT HERE</button>
            <button type="button" className="btn btn-ghost pix" disabled={busy} onClick={() => setMoving(undefined)}>KEEP IT THERE</button>
          </div>
        </div>
      ) : (
        <p className="muted small">A title has one holder. If someone else holds it, you are asked before it moves.</p>
      )}
      {!!honors?.titles?.length && (
        <div className="row">
          {honors.titles.map((t) => (
            <button key={t.slug} type="button" className="btn btn-ghost pix honors-take" disabled={busy}
              onClick={() => void run(async () => { await api.removeTitle(t.slug); return `${t.label} taken back. Nobody holds it now.`; })}>
              TAKE BACK {t.label.toUpperCase()}
            </button>
          ))}
        </div>
      )}
      {error && <p className="form-error" role="alert">{error}</p>}
      {done && <p className="honors-done" role="status">{done}</p>}
    </section>
  );
}
