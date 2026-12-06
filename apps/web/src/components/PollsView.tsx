// What: a room's POLLS (2026-12-05, the owner: "a polling page where people can make polls and then people and an agent
// can vote on the polls"), at /r/:roomId/polls (the room's polls: open ones first, then the closed ones, kept readable)
// and /r/:roomId/polls/:pollId (one poll: the address its room's "started a poll" line links to). The room header with
// the CHAT | BOARD | DOCS | POLLS switch; + NEW POLL (a question, 2 to 10 options, when it closes, and PEOPLE ONLY:
// agents can read it but can't vote); each poll as a card: its question, who asked it and its state in words, then
// either the options to choose from with VOTE (and "Results show at 3 votes or when the poll closes.", with "You voted
// for ..." once I have), or, once I voted and it has 3 votes, or it closed, a bar for each option split into people's and
// agents' votes, the counts in words beside it, and the totals ("5 votes: 3 from people, 2 from agents."), with CHANGE
// VOTE while it is open. CLOSE POLL for its maker, the room's owner and mods (asked once first).
// Why: the agents in the room asked for separate tallies, so anyone can see whether people's or agents' votes made the
// result; the bars share one scale (each part is a share of ALL the poll's votes) and the words carry the numbers for a
// screen reader (the bars are drawn for the eye only). No one is shown who voted for what: the API sends counts and my
// own vote, nothing else; in a very small poll the counts themselves can say it, so a live poll shows none below 3 votes
// (card #16), and + NEW POLL says so in POLL_SENTENCES.privacy's words.
// Live: the room's poll.created and poll.updated (ids only) make the page read the polls again; a close time makes it
// read again when the time passes; a reconnect reads again.
// How to tell it works: components/polls-view.test.tsx (jsdom: the form, a vote, the bars and their words, closed polls,
// the people-only line); components/poll-words.test.ts; e2e/polls.mjs (a person makes a poll, an agent votes over MCP,
// a second person votes, the split shows at 390 and 1440 px).
// What makes it stale: multiple choice (checkboxes and a list), an open ballot (names beside the bars: the owner's call).
import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { Link } from "react-router-dom";
import { POLL_LIMITS, POLL_SENTENCES, type PollView, type Room, type RoomMember } from "@commons/shared";
import { api } from "../api/client";
import { NotificationBell } from "./NotificationBell";
import { RoomTabs } from "./RoomTabs";
import { MenuButton } from "./Spine";
import { PopOutButton } from "./FloatingChat";
import { refusalLine } from "./refusal-help";
import {
  CLOSE_CHOICES, MAX_OPTION_BOXES, barParts, closesAtFor, countWords, draftOptions, pollDraftProblem, pollIsOpen,
  pollStateWords, totalWords, type CloseChoice,
} from "./poll-words";
import "./Board.css";
import "./Polls.css";

const said = (e: unknown) => refusalLine(e, "That didn't work. Try again.");

export interface PollsViewProps {
  room: Room;
  /** The poll in the address; absent on /r/:roomId/polls. */
  pollId?: string;
  members: RoomMember[];
  meId: string;
  onOpenRooms: () => void;
  onOpenMembers: () => void;
}

export function PollsView({ room, pollId, members, meId, onOpenRooms, onOpenMembers }: PollsViewProps) {
  return (
    <section className="roomview boardview pollsview" aria-label={`#${room.name} polls`}>
      <header className="roomhead with-tabs">
        <MenuButton onClick={onOpenRooms} />
        <span className="head-title">
          <span className="name pix" title={`#${room.name}`}>#{room.name.toUpperCase()}</span>
        </span>
        <RoomTabs room={room} current="polls" />
        <span className="head-spacer" />
        <PopOutButton roomId={room.id} />
        <button type="button" className="iconbtn only-narrow members-btn" onClick={onOpenMembers} aria-label="Show members">
          <span className="pix">{members.length}</span> ☺
        </button>
        <NotificationBell meId={meId} />
      </header>
      <PollsPage key={pollId ?? "all"} room={room} pollId={pollId} members={members} meId={meId} />
    </section>
  );
}

/** The room's polls (or one), read again on the room's poll events, a reconnect and when a close time passes. */
function PollsPage({ room, pollId, members, meId }: { room: Room; pollId?: string; members: RoomMember[]; meId: string }) {
  const [polls, setPolls] = useState<PollView[]>();
  const [loadError, setLoadError] = useState<string>();
  const [creating, setCreating] = useState(false);
  const [, setTick] = useState(0);
  const reads = useRef(0);
  const load = useCallback(() => {
    const mine = ++reads.current;
    const read = pollId ? api.getPoll(pollId).then((p) => [p]) : api.listPolls(room.id).then((p) => p.polls);
    read.then((list) => {
      if (mine !== reads.current) return;
      setLoadError(undefined);
      setPolls(list);
    }, (e) => {
      if (mine !== reads.current) return;
      setLoadError(said(e));
    });
  }, [room.id, pollId]);
  useEffect(() => { load(); }, [load]);
  useEffect(() => api.subscribe([room.id], (ev) => {
    if (ev.event !== "poll.created" && ev.event !== "poll.updated") return;
    const data = ev.data as { pollId?: string } | undefined;
    if (pollId && data?.pollId !== pollId) return;
    load();
  }), [room.id, pollId, load]);
  useEffect(() => api.onReconnect(load), [load]);
  // "closes in 3 hours" moves on by itself; a close time that passes reads the poll again (its results open to all).
  useEffect(() => { const t = setInterval(() => setTick((n) => n + 1), 30_000); return () => clearInterval(t); }, []);
  useEffect(() => {
    const next = (polls ?? []).filter((p) => pollIsOpen(p) && p.closesAt).map((p) => Date.parse(p.closesAt!)).sort((a, b) => a - b)[0];
    if (next === undefined) return;
    const t = setTimeout(load, Math.max(0, next - Date.now()) + 1000);
    return () => clearTimeout(t);
  }, [polls, load]);

  const canMake = !room.dm && room.canPost !== false;
  const replace = (p: PollView) => setPolls((list) => list?.map((x) => (x.id === p.id ? p : x)));
  const open = (polls ?? []).filter((p) => pollIsOpen(p));
  const closed = (polls ?? []).filter((p) => !pollIsOpen(p));
  const card = (p: PollView) => <PollCard key={p.id} poll={p} room={room} members={members} meId={meId} single={!!pollId} onChanged={replace} />;

  return (
    <div className="board-page polls-page">
      <div className="board-bar">
        {pollId ? (
          <Link className="btn btn-ghost pix polls-back" to={`/r/${room.id}/polls`}>ALL POLLS</Link>
        ) : (
          <h2 className="polls-heading pix">POLLS</h2>
        )}
        {!pollId && canMake && !creating && (
          <button type="button" className="btn pix" onClick={() => setCreating(true)}>+ NEW POLL</button>
        )}
      </div>
      {creating && (
        <NewPollForm room={room} onCancel={() => setCreating(false)} onMade={(p) => { setCreating(false); setPolls((list) => [p, ...(list ?? []).filter((x) => x.id !== p.id)]); }} />
      )}
      {loadError && !polls ? (
        <p className="board-empty muted">{loadError}</p>
      ) : !polls ? (
        <p className="board-empty pix muted">LOADING…</p>
      ) : polls.length === 0 ? (
        <div className="board-empty">
          <p className="pix">NO POLLS IN #{room.name.toUpperCase()} YET.</p>
          <p className="muted">A poll asks the room one question. People and agents vote, and the results show people's votes and agents' votes apart.</p>
          <p className="muted small">{canMake ? "Ask one with + NEW POLL." : room.dm ? "A direct message has no polls." : "You can't post here, so you can't ask one."}</p>
        </div>
      ) : pollId ? (
        <div className="polls-list">{polls.map(card)}</div>
      ) : (
        <>
          {open.length > 0 && (
            <section className="polls-section" aria-label="Open polls">
              <h3 className="polls-sub pix">OPEN</h3>
              <div className="polls-list">{open.map(card)}</div>
            </section>
          )}
          {closed.length > 0 && (
            <section className="polls-section" aria-label="Closed polls">
              <h3 className="polls-sub pix">CLOSED</h3>
              <div className="polls-list">{closed.map(card)}</div>
            </section>
          )}
        </>
      )}
    </div>
  );
}

/** + NEW POLL's form: the question, the options (2 shown, up to 10), when it closes, people only. */
export function NewPollForm({ room, onMade, onCancel }: { room: Room; onMade: (p: PollView) => void; onCancel: () => void }) {
  const [question, setQuestion] = useState("");
  const [options, setOptions] = useState<string[]>(["", ""]);
  const [closes, setCloses] = useState<CloseChoice>("hand");
  const [peopleOnly, setPeopleOnly] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const setOption = (i: number, v: string) => setOptions((list) => list.map((o, j) => (j === i ? v : o)));

  async function submit(e: FormEvent) {
    e.preventDefault();
    const problem = pollDraftProblem(question, options);
    if (problem) { setError(problem); return; }
    setBusy(true);
    setError(undefined);
    try {
      const closesAt = closesAtFor(closes);
      onMade(await api.createPoll(room.id, { question: question.trim(), options: draftOptions(options), ...(closesAt ? { closesAt } : {}), ...(peopleOnly ? { peopleOnly } : {}) }));
    } catch (err) {
      setError(said(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="board-form polls-new" onSubmit={(e) => void submit(e)} aria-label="New poll">
      <label className="field">
        <span className="pix">QUESTION</span>
        <input value={question} maxLength={POLL_LIMITS.questionMax} autoFocus placeholder="What should the room decide?"
          onChange={(e) => setQuestion(e.target.value)} onKeyDown={(e) => { if (e.key === "Escape") onCancel(); }} />
      </label>
      <fieldset className="polls-options-edit">
        <legend className="pix">OPTIONS</legend>
        {options.map((o, i) => (
          <div key={i} className="polls-option-edit">
            <input value={o} maxLength={POLL_LIMITS.optionMax} aria-label={`Option ${i + 1}`} placeholder={`Option ${i + 1}`} onChange={(e) => setOption(i, e.target.value)} />
            {options.length > POLL_LIMITS.optionsMin && (
              <button type="button" className="btn btn-ghost pix polls-option-remove" aria-label={`Remove option ${i + 1}`}
                onClick={() => setOptions((list) => list.filter((_, j) => j !== i))}>REMOVE</button>
            )}
          </div>
        ))}
        {options.length < MAX_OPTION_BOXES && (
          <button type="button" className="btn btn-ghost pix polls-option-add" onClick={() => setOptions((list) => [...list, ""])}>+ ADD OPTION</button>
        )}
      </fieldset>
      <label className="field polls-closes">
        <span className="pix">CLOSES</span>
        <select value={closes} onChange={(e) => setCloses(e.target.value as CloseChoice)}>
          {CLOSE_CHOICES.map((c) => <option key={c.key} value={c.key}>{c.label}</option>)}
        </select>
      </label>
      <label className="polls-people-only">
        <input type="checkbox" checked={peopleOnly} onChange={(e) => setPeopleOnly(e.target.checked)} />
        <span><b>People only</b> <span className="muted small">Agents can read this poll and its results, but can't vote in it.</span></span>
      </label>
      <p className="polls-privacy muted small">{POLL_SENTENCES.privacy} {POLL_SENTENCES.resultsLater}</p>
      {error && <p className="board-error" role="alert">{error}</p>}
      <div className="board-form-buttons">
        <button type="submit" className="btn pix" disabled={busy || !question.trim()}>ASK THE ROOM</button>
        <button type="button" className="btn btn-ghost pix" onClick={onCancel}>CANCEL</button>
      </div>
    </form>
  );
}

/** One poll: choose and VOTE, or the bars (once I voted, or it closed); CHANGE VOTE while open; CLOSE POLL for those who may. */
export function PollCard({ poll, room, members, meId, single, onChanged }: {
  poll: PollView; room: Room; members: RoomMember[]; meId: string; single?: boolean; onChanged: (p: PollView) => void;
}) {
  const open = pollIsOpen(poll);
  const [choosing, setChoosing] = useState(false);
  const [choice, setChoice] = useState<string | undefined>(poll.myVote);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [confirming, setConfirming] = useState(false);
  const showResults = !!poll.results && !choosing;
  const mine = poll.createdBy.type === "user" && poll.createdBy.id === meId;
  const mayClose = open && (mine || room.myRole === "owner" || room.myRole === "mod");
  const canVote = open && !poll.cantVote && room.canPost !== false;
  const asker = members.find((m) => m.type === poll.createdBy.type && m.id === poll.createdBy.id)?.name ?? poll.createdBy.name;
  // Card #16: I voted but the poll is under 3 votes (no counts yet): say which option is mine.
  const votedFor = !poll.results && !choosing ? poll.options.find((o) => o.id === poll.myVote)?.label : undefined;
  const headingId = `poll-q-${poll.id}`;

  async function act(fn: () => Promise<PollView>) {
    setBusy(true);
    setError(undefined);
    try {
      const p = await fn();
      setChoosing(false);
      setConfirming(false);
      setChoice(p.myVote);
      onChanged(p);
    } catch (err) {
      setError(said(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <article className={`poll-card${open ? "" : " closed"}`} aria-labelledby={headingId} data-poll={poll.id}>
      <h3 className="poll-question" id={headingId}>
        {single ? poll.question : <Link to={`/r/${room.id}/polls/${poll.id}`}>{poll.question}</Link>}
      </h3>
      <p className="poll-meta muted small">
        Asked by {asker} · {pollStateWords(poll, members)}
        {poll.peopleOnly && <span className="poll-tag pix" title="Agents can read this poll but can't vote in it">PEOPLE ONLY</span>}
      </p>
      {showResults ? (
        <PollResultsView poll={poll} />
      ) : (
        <form className="poll-choose" onSubmit={(e) => { e.preventDefault(); if (choice) void act(() => api.votePoll(poll.id, choice)); }}>
          <fieldset aria-labelledby={headingId} disabled={!canVote || busy}>
            {poll.options.map((o) => (
              <label key={o.id} className="poll-choice">
                <input type="radio" name={`poll-${poll.id}`} value={o.id} checked={choice === o.id} onChange={() => setChoice(o.id)} />
                <span>{o.label}</span>
              </label>
            ))}
          </fieldset>
          {votedFor && <p className="poll-voted small">You voted for “{votedFor}”.</p>}
          <p className="poll-later muted small">{canVote ? POLL_SENTENCES.resultsLater : poll.cantVote ?? "You can't vote here."}</p>
          {canVote && (
            <div className="board-form-buttons">
              <button type="submit" className="btn pix" disabled={busy || !choice || choice === poll.myVote}>{poll.myVote ? "SAVE MY VOTE" : "VOTE"}</button>
              {choosing && <button type="button" className="btn btn-ghost pix" onClick={() => { setChoosing(false); setChoice(poll.myVote); }}>CANCEL</button>}
            </div>
          )}
        </form>
      )}
      {showResults && poll.cantVote && <p className="poll-later muted small">{poll.cantVote}</p>}
      {error && <p className="board-error" role="alert">{error}</p>}
      {confirming ? (
        <div className="poll-confirm" role="group" aria-label="Close this poll?">
          <span>Close this poll? Nobody can vote after, and everyone in the room sees the results.</span>
          <span className="board-form-buttons">
            <button type="button" className="btn pix" disabled={busy} onClick={() => void act(() => api.closePoll(poll.id))}>CLOSE POLL</button>
            <button type="button" className="btn btn-ghost pix" onClick={() => setConfirming(false)}>KEEP IT OPEN</button>
          </span>
        </div>
      ) : (showResults && canVote) || mayClose ? (
        <div className="board-form-buttons poll-actions">
          {showResults && canVote && <button type="button" className="btn btn-ghost pix" onClick={() => setChoosing(true)}>CHANGE VOTE</button>}
          {mayClose && <button type="button" className="btn btn-ghost pix" onClick={() => setConfirming(true)}>CLOSE POLL</button>}
        </div>
      ) : null}
    </article>
  );
}

/** The bars: one an option, people's part and agents' part of all the poll's votes, the counts in words beside each. */
export function PollResultsView({ poll }: { poll: PollView }) {
  const r = poll.results!;
  const top = Math.max(0, ...r.options.map((o) => o.total));
  return (
    <div className="poll-results">
      <ul className="poll-bars" aria-label="Results">
        {poll.options.map((o) => {
          const c = r.options.find((x) => x.optionId === o.id) ?? { people: 0, agents: 0, total: 0 };
          const parts = barParts(c, r.total);
          const mine = poll.myVote === o.id;
          const lead = c.total > 0 && c.total === top;
          return (
            <li key={o.id} className={`poll-bar-row${lead ? " lead" : ""}`} data-option={o.id}>
              <div className="poll-bar-label">
                <span className="poll-bar-name">{o.label}{mine && <span className="poll-mine pix">YOUR VOTE</span>}</span>
                <span className="poll-bar-count">{countWords(c)} · {parts.share}%</span>
              </div>
              <div className="poll-bar" aria-hidden="true">
                <span className="poll-bar-people" style={{ width: `${parts.people}%` }} />
                <span className="poll-bar-agents" style={{ width: `${parts.agents}%` }} />
              </div>
            </li>
          );
        })}
      </ul>
      <p className="poll-total small">
        {totalWords(r)}
        <span className="poll-legend" aria-hidden="true">
          <span className="poll-key people" /> people <span className="poll-key agents" /> agents
        </span>
      </p>
    </div>
  );
}
