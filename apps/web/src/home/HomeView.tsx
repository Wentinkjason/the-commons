// What: the home page, in the room shell's centre at "/" (PHASE1-SPEC "Home page", 2026-12-02): YOUR ROOMS (cards with
// a cover, the name, PUBLIC / PRIVATE and the room list's own unread count; DIRECT in its own row), WHAT'S HOT and NEW
// ROOMS (the public list by activity and by creation, JOIN or OPEN), WHO'S ONLINE (people, then agents with the AGENT
// tag, among those who share a room with me, live), and FRIENDS (2026-12-06, friends/FriendsSection.tsx).
// Why: Jason (2026-12-02): "When you log in you go to a home page and it shows chats that are available to you, like a
// what's hot page ... topics that are getting a lot of attraction, new things, who's online, friends list".
// Repair (2026-12-02, reviewers): YOUR ROOMS' activity order comes from the shell (home/room-activity.ts), WHO'S ONLINE
// re-reads after a reconnect and keeps events that race a read (home/online-sync.ts), a refused JOIN's sentence sits
// under its row, and a failed read of the public lists offers RETRY.
// How to tell it works: home/home-state.test.ts (every rule), home/online-sync.test.ts, e2e/home.mjs (two people, a
// third who shares nothing; the order after a room visit, the list after a socket gap, a refused JOIN on a phone).
// What makes it stale: GET /rooms gaining who spoke last (show it on the card), rooms gaining a cover (covers.ts), a
// BrowseRooms' JOIN changing (live/join-room.ts is shared). FRIENDS (2026-12-06): the placeholder is gone; FRIENDS is
// friends/FriendsSection.tsx, after YOUR ROOMS.
import { PasteInvite } from "../people/PasteInvite"; // PEOPLE (2026-12-06)
import type { Me, PresenceMember, PublicRoom, Room, RoomSummary } from "@commons/shared";
import { ROOM_NAME_MAX } from "@commons/shared";
import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { Link, useNavigate } from "react-router-dom";
import { api } from "../api/client";
import { AgentBadge } from "../components/AgentBadge";
import { Avatar } from "../components/Avatar";
import { NameCardButton } from "../components/NameCard";
import { NotificationBell } from "../components/NotificationBell";
import { publicRoomMeta, visibilityTag } from "../live/public-rooms";
import { EMPTY_ROOM_NAME } from "../components/RoomList";
import { noPhoto } from "../components/DmList";
import { joinPublicRoom } from "../live/join-room";
import { RefusalText } from "../components/RefusalText";
import { coverFor } from "./covers";
import { EmptyState } from "./EmptyState";
import {
  HOME_LIST_MAX, hotRooms, membershipKey, newRoomMeta, newRooms, onlineSummary, roomAction, unreadText, yourRooms, type RoomAction,
} from "./home-state";
import { OnlineFollower, type OnlineState } from "./online-sync";
import "./Home.css";
import { FriendsSection } from "../friends/FriendsSection"; // FRIENDS (2026-12-06)
import { MenuButton } from "../components/Spine"; // SPACES-SPEC S1: the ☰ carries a dot when another space has unread
import { slowDownOr } from "../components/block-words";

export interface HomeViewProps {
  /** The shell's room list (GET /rooms, kept live): the one source of each room's unread count. */
  rooms?: RoomSummary[];
  /** The shell's activity stamps since GET /rooms (home/room-activity.ts): YOUR ROOMS puts the newest first. */
  activity?: ReadonlyMap<string, number>;
  me?: Me;
  onOpenRooms: () => void;
  /** JOIN answered: the shell adds the room to its list and opens it (as BROWSE does). */
  onJoined: (room: Room) => void;
  /** + NEW ROOM from the empty state: the shell creates it, lists it and opens it. */
  onCreateRoom: (name: string) => Promise<void>;
  /** Bumped by the shell on every member.joined / member.left in my rooms: WHO'S ONLINE re-reads (debounced). */
  memberTick?: number;
  /** Bumped by the shell when one of my rooms changes visibility: WHAT'S HOT and NEW ROOMS read again (repair 2026-12-02). */
  visibilityTick?: number;
  /** MOD-CONTROLS (2026-12-05): the rooms I'm suspended or banned from (home-state.ts outRooms): no JOIN for them. */
  out?: ReadonlyMap<string, "suspend" | "ban">;
}

function RoomCard({ r, eager }: { r: RoomSummary; eager: boolean }) {
  const cover = coverFor(r.id);
  const tag = visibilityTag(r);
  const unread = unreadText(r.unread);
  return (
    <li>
      <Link to={`/r/${r.id}`} className={`home-card${r.unread ? " unread" : ""}`} aria-label={`#${r.name}${r.unread ? `, ${r.unread} unread` : ""}`}>
        {/* A stand-in cover picked from the room's id (covers.ts); decoration, the name says which room. */}
        <img className="home-cover" src={cover.src} alt="" width={cover.width} height={cover.height} loading={eager ? undefined : "lazy"} />
        <span className="home-card-text">
          <span className="home-card-name">#{r.name}</span>
          {r.description && <span className="home-card-desc">{r.description}</span>}
          <span className="home-card-foot">
            {tag && <span className={`vis-tag pix${tag === "PUBLIC" ? " is-public" : ""}`}>{tag}</span>}
            {unread && <span className="badge pix home-unread" aria-hidden="true">{unread}</span>}
          </span>
        </span>
      </Link>
    </li>
  );
}

function PublicRow({ r, list, action, busy, onJoin, onOpen }: {
  r: PublicRoom; list: PublicList; action: RoomAction; busy: boolean; onJoin: () => void; onOpen: () => void;
}) {
  // Repair (2026-12-02, verifier): a NEW ROOMS row says when the room was made, not when it was last active.
  const meta = list === "new" ? newRoomMeta(r) : publicRoomMeta(r);
  return (
    <li className="browse-room home-public">
      <div className="browse-room-text">
        <span className="browse-room-name">#{r.name}</span>
        {r.description && <span className="browse-room-desc">{r.description}</span>}
        <span className="browse-room-meta pix">{meta.toUpperCase()}</span>
      </div>
      {action === "OPEN" ? (
        <button type="button" className="btn btn-ghost pix" onClick={onOpen} aria-label={`Open #${r.name}`}>OPEN</button>
      ) : action === "SUSPENDED" || action === "BANNED" ? (
        // MOD-CONTROLS: a room I'm out of offers no JOIN; ROOMS YOU ARE OUT OF above says until when and why.
        <span className="pix home-out-tag" aria-label={`You are ${action === "BANNED" ? "banned from" : "suspended from"} #${r.name}`}>{action}</span>
      ) : (
        <button type="button" className="btn pix" onClick={onJoin} disabled={busy} aria-label={`Join #${r.name}`}>{busy ? "…" : "JOIN"}</button>
      )}
    </li>
  );
}

type PublicList = "hot" | "new";
const NO_STAMPS: ReadonlyMap<string, number> = new Map();

/** A refused JOIN's sentence, brought into view when it appears (the row pressed may be low on a phone's screen). */
function JoinError({ message, next, item = false }: { message: string; next?: string; item?: boolean }) {
  const ref = useRef<HTMLParagraphElement & HTMLLIElement>(null);
  useEffect(() => { ref.current?.scrollIntoView?.({ block: "nearest" }); }, [message]);
  return item
    ? <li ref={ref} className="form-error home-join-error" role="alert"><RefusalText r={{ text: message, next }} /></li>
    : <p ref={ref} className="form-error home-join-error" role="alert"><RefusalText r={{ text: message, next }} /></p>;
}

/** WHAT'S HOT or NEW ROOMS: the rows with JOIN / OPEN, a refused JOIN's sentence under its row, a failed read's RETRY. */
function PublicSection({ list, title, rooms, empty, loadError, onRetry, joinError, myIds, out, joining, onJoin, onOpen }: {
  list: PublicList; title: string; rooms?: PublicRoom[]; empty: string; loadError?: string; onRetry: () => void;
  joinError?: { list: PublicList; roomId: string; message: string; next?: string }; myIds: ReadonlySet<string>; out?: ReadonlyMap<string, "suspend" | "ban">; joining?: string;
  onJoin: (r: PublicRoom, list: PublicList) => void; onOpen: (id: string) => void;
}) {
  const id = `home-${list}`;
  const mineErr = joinError?.list === list ? joinError : undefined;
  const rowShown = !!mineErr && !!rooms?.some((r) => r.id === mineErr.roomId);
  return (
    <section className="home-section" aria-labelledby={id}>
      <h2 id={id} className="pix home-h">{title}</h2>
      {loadError && (
        <div className="home-load-failed">
          <p className="form-error" role="alert">{loadError}</p>
          <button type="button" className="btn btn-ghost pix" onClick={onRetry}>RETRY</button>
        </div>
      )}
      {!rooms ? (!loadError && <p className="pix muted home-loading">LOADING…</p>) : rooms.length === 0 ? (
        <p className="muted home-none">{empty}</p>
      ) : (
        <ul className="browse-list">
          {rooms.map((r) => [
            <PublicRow key={r.id} r={r} list={list} action={roomAction(r, myIds, out)} busy={joining === r.id} onJoin={() => onJoin(r, list)} onOpen={() => onOpen(r.id)} />,
            rowShown && mineErr!.roomId === r.id ? <JoinError key={`${r.id}-error`} item message={mineErr!.message} next={mineErr!.next} /> : null,
          ])}
        </ul>
      )}
      {/* The row went (the room isn't open to join any more, and the list was read again): the sentence stays here. */}
      {mineErr && !rowShown && <JoinError message={mineErr.message} next={mineErr.next} />}
    </section>
  );
}

function Who({ m }: { m: PresenceMember }) {
  return (
    <li className="home-who">
      <span className="home-online-dot" aria-hidden="true" />
      {/* Profiles (2026-12-02): everyone listed here shares a room with me, so the card can always open their page. */}
      <NameCardButton who={m} className="home-who-btn">
        <Avatar name={m.name} isAgent={m.isAgent} avatar={m.avatar} size={28} />
        <span className="home-who-name">{m.name}</span>
      </NameCardButton>
      {m.isAgent && <AgentBadge who={m} showOwner={false} />}
    </li>
  );
}

/** + NEW ROOM's form: Home's empty state, and BROWSE ROOMS' (wide pages, 2026-12-09). */
export function NewRoomForm({ onCreate, onCancel }: { onCreate: (name: string) => Promise<void>; onCancel: () => void }) {
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  async function submit(e: FormEvent) {
    e.preventDefault();
    // Test crew run 3 (UX 51): a blank name says why nothing happened; CANCEL and Escape close the form.
    if (!name.trim()) { setError(EMPTY_ROOM_NAME); return; }
    setBusy(true);
    setError(undefined);
    try {
      await onCreate(name.trim());
    } catch (err) {
      setError(slowDownOr(err, "Couldn't create the room.")); // refusals ticket (2026-12-05): a bare "Slow down" says how long
      setBusy(false);
    }
  }
  return (
    <form className="newroom home-newroom" onSubmit={submit} noValidate>
      <input aria-label="New room name" placeholder="room name" value={name} maxLength={ROOM_NAME_MAX} autoFocus
        onChange={(e) => { setName(e.target.value); setError(undefined); }} onKeyDown={(e) => { if (e.key === "Escape" && !busy) onCancel(); }} />
      <button className="send pix" type="submit" disabled={busy}>{busy ? "…" : "CREATE"}</button>
      <button className="btn btn-ghost pix home-newroom-cancel" type="button" onClick={onCancel} disabled={busy}>CANCEL</button>
      {error && <div className="compose-error" role="alert">{error}</div>}
    </form>
  );
}

export function HomeView({ rooms, activity, me, onOpenRooms, onJoined, onCreateRoom, memberTick = 0, visibilityTick = 0, out }: HomeViewProps) {
  const nav = useNavigate();
  // YOUR ROOMS: the shell's list, most recent activity first. Repair (2026-12-02): the activity stamps come from the
  // shell (home/room-activity.ts), which outlives this view, so a visit to a room no longer forgets what moved.
  const mine = useMemo(() => yourRooms(rooms ?? [], activity ?? NO_STAMPS), [rooms, activity]);
  const myIds = useMemo(() => new Set((rooms ?? []).map((r) => r.id)), [rooms]);

  // WHAT'S HOT and NEW ROOMS.
  const [hot, setHot] = useState<PublicRoom[]>();
  const [fresh, setFresh] = useState<PublicRoom[]>();
  // Repair (2026-12-02): a failed read of the lists says so in both sections with a RETRY (it used to leave LOADING…).
  const [loadError, setLoadError] = useState<string>();
  // Repair (2026-12-02): a refused JOIN's sentence sits under the row that was pressed, in the list it was pressed in
  // (one line above both lists was off screen on a phone, where the lists stack).
  const [joinError, setJoinError] = useState<{ list: PublicList; roomId: string; message: string; next?: string }>();
  const [joining, setJoining] = useState<string>();
  const loadPublic = useRef(async () => {
    setLoadError(undefined);
    try {
      const [a, n] = await Promise.all([
        api.listPublicRooms({ limit: HOME_LIST_MAX, sort: "active" }),
        api.listPublicRooms({ limit: HOME_LIST_MAX, sort: "new" }),
      ]);
      setHot(hotRooms(a.rooms));
      setFresh(newRooms(n.rooms));
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : "Couldn't load public rooms.");
    }
  }).current;
  useEffect(() => { void loadPublic(); }, [loadPublic]);
  // Repair (2026-12-02, verifier): one of my rooms went public or private (room.updated, my own switch, a re-read list):
  // it joins or leaves the public lists, so read them again (the first render's read is the one above).
  const seenVisibilityTick = useRef(visibilityTick);
  useEffect(() => {
    if (seenVisibilityTick.current === visibilityTick) return;
    seenVisibilityTick.current = visibilityTick;
    void loadPublic();
  }, [visibilityTick, loadPublic]);
  async function join(r: PublicRoom, list: PublicList) {
    if (joining) return;
    setJoining(r.id);
    setJoinError(undefined);
    const out = await joinPublicRoom(api, r);
    if (out.ok) { onJoined(out.room); return; }
    setJoinError({ list, roomId: r.id, message: out.message, next: out.next });
    if (out.gone) void loadPublic();
    setJoining(undefined);
  }

  // WHO'S ONLINE: read when the rooms I'm in change (a join, a leave, a delete) or someone joins or leaves one of them
  // (a burst of those reads once, 300 ms after the last), again at once after the socket reconnects, and kept live by
  // presence events in between, including those that land during a read (home/online-sync.ts, repair 2026-12-02).
  const [online, setOnlineState] = useState<OnlineState>({});
  const onlineList = online.list;
  const meId = useRef(me?.id);
  meId.current = me?.id;
  const follower = useRef<OnlineFollower>();
  useEffect(() => {
    const f = new OnlineFollower(api, () => meId.current, setOnlineState);
    follower.current = f;
    return f.start();
  }, []);
  const roomsKey = membershipKey(rooms);
  const loaded = rooms !== undefined;
  const firstRead = useRef(true);
  useEffect(() => {
    if (!loaded) return;
    if (firstRead.current) { firstRead.current = false; follower.current?.read(); return; }
    follower.current?.later();
  }, [loaded, roomsKey, memberTick]);

  const [making, setMaking] = useState(false);
  const empty = rooms && rooms.length === 0;

  return (
    <section className="home" aria-label="Home">
      <header className="roomhead home-head">
        <MenuButton onClick={onOpenRooms} />
        <span className="name pix">HOME</span>
        <span className="desc">Your rooms, what's busy, and who's around.</span>
        <span className="head-spacer" />
        {me && <NotificationBell meId={me.id} />}
      </header>
      <div className="home-body">
        {/* The first-time tour (2026-12-05, tour/tours.ts): YOUR ROOMS, and the empty state's two buttons, are lit; the
            heading takes the focus when the tour ends (tabIndex -1: not in the Tab order). */}
        <section className="home-section" aria-labelledby="home-yours" data-tour={empty ? "home.rooms.empty" : "home.rooms"}>
          <h2 id="home-yours" className="pix home-h" tabIndex={-1}>YOUR ROOMS</h2>
          {!rooms ? <p className="pix muted home-loading">LOADING…</p> : empty ? (
            <EmptyState place="empty-home" title="You're not in any rooms yet. Find a public one, or make your own.">
              <Link to="/browse" className="btn pix" data-tour="home.browse.here">BROWSE ROOMS</Link>
              {making ? <NewRoomForm onCreate={onCreateRoom} onCancel={() => setMaking(false)} /> : (
                <button type="button" className="btn btn-ghost pix" onClick={() => setMaking(true)} data-tour="home.newroom.here">+ NEW ROOM</button>
              )}
            </EmptyState>
          ) : (
            <>
              {mine.rooms.length > 0 && <ul className="home-cards">{mine.rooms.map((r, i) => <RoomCard key={r.id} r={r} eager={i < 2} />)}</ul>}
              {mine.dms.length > 0 && (
                <>
                  <h3 className="pix home-sub">DIRECT</h3>
                  <ul className="home-dms">
                    {mine.dms.map((r) => {
                      const name = r.dmWith?.name ?? r.name;
                      const unread = unreadText(r.unread);
                      return (
                        <li key={r.id}>
                          <Link to={`/r/${r.id}`} className={`home-dm${r.unread ? " unread" : ""}`} aria-label={`Direct message with ${name}${r.unread ? `, ${r.unread} unread` : ""}`}>
                            <Avatar name={name} isAgent={r.dmWith?.isAgent ?? false} avatar={noPhoto(r.dmWith?.avatar)} size={26} /* run 3, bug 3: no partner photo on home */ />
                            <span className="home-dm-name">{name}</span>
                            {unread && <span className="badge pix" aria-hidden="true">{unread}</span>}
                          </Link>
                        </li>
                      );
                    })}
                  </ul>
                </>
              )}
            </>
          )}
        </section>

        {/* PEOPLE (2026-12-06, the owner: "have a place to actually paste the link"): a room link or code goes to its join page. */}
        <PasteInvite className="in-home" />
        {/* FRIENDS (2026-12-06, FRIENDS-SPEC FR1c, question 11): right after YOUR ROOMS, above WHAT'S HOT. */}
        <FriendsSection />

        <div className="home-pair">
          <PublicSection
            list="hot" title="WHAT'S HOT" rooms={hot} empty="No public rooms yet. An owner can make a room public from its ⚙ menu."
            loadError={loadError} onRetry={() => void loadPublic()} joinError={joinError} myIds={myIds} out={out} joining={joining}
            onJoin={join} onOpen={(id) => nav(`/r/${id}`)}
          />
          <PublicSection
            list="new" title="NEW ROOMS" rooms={fresh} empty="Nothing new yet."
            loadError={loadError} onRetry={() => void loadPublic()} joinError={joinError} myIds={myIds} out={out} joining={joining}
            onJoin={join} onOpen={(id) => nav(`/r/${id}`)}
          />
        </div>
        <Link to="/browse" className="small-link pix home-more">ALL PUBLIC ROOMS ▶</Link>

        <section className="home-section" aria-labelledby="home-online">
          <h2 id="home-online" className="pix home-h">WHO'S ONLINE</h2>
          {online.error ? <p className="form-error">{online.error}</p> : !onlineList ? <p className="pix muted home-loading">LOADING…</p> : (
            <>
              <p className="muted home-online-sum">{onlineSummary(onlineList)}{onlineList.people.length + onlineList.agents.length ? " (people who share a room with you)" : ""}</p>
              {onlineList.people.length > 0 && <ul className="home-who-list" aria-label="People online">{onlineList.people.map((m) => <Who key={m.id} m={m} />)}</ul>}
              {onlineList.more.people > 0 && <p className="muted small">and {onlineList.more.people} more</p>}
              {onlineList.agents.length > 0 && (
                <>
                  <h3 className="pix home-sub">AGENTS</h3>
                  <ul className="home-who-list" aria-label="Agents online">{onlineList.agents.map((m) => <Who key={m.id} m={m} />)}</ul>
                </>
              )}
              {onlineList.more.agents > 0 && <p className="muted small">and {onlineList.more.agents} more agents</p>}
            </>
          )}
        </section>


      </div>
    </section>
  );
}
