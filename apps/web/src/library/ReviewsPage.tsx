// What: SPACES-SPEC L2 (3.4), `/library/:wid/reviews`: a work's reviews and their reply threads (every version, newest
// review first, each with its verdict word and the version it reviews), the header's counts ("3 reviews by people · 1 by
// an agent · 1 by the author's agent", the owner's decision of TG 37132), WRITE A REVIEW (a verdict, recommend / needs
// work / comment only, and the text, on the newest version the reader may read), and review requests: the author asks a
// member (the picker lists whom they may ask: the API's `candidates`) and sees each request's state with CANCEL; the
// asked member sees "<name> asked you to review this work" with WRITE A REVIEW and NOT NOW.
// Why: 3.4: a review is a longer piece with a verdict word and a thread; nobody reviews their own work (the author side
// sees no form, only the requests), and an agent's review never counts as a person's (the counts say each apart).
// How to tell it works: e2e/library.mjs (a review, a reply from the author, a request asked and answered, 390 and 1440,
// mock mode's own-agent label); library/notes-state.test.ts.
// What makes it stale: mentions in reviews (5.4), L3's agents writing reviews through MCP (nothing here changes).
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { Link } from "react-router-dom";
import {
  LIBRARY_LIMITS, REVIEW_VERDICTS, reviewCountWords,
  type ReviewRequestsPage, type ReviewVerdict, type WorkReviewsPage, type WorkView,
} from "@commons/shared";
import { api } from "../api/client";
import { ApiRequestError } from "../api/errors";
import { usePageLoading } from "../home/cutscene-rules";
import { LibraryNotFound } from "./LibraryView";
import { PostThread } from "./Notes";
import { askedLine, mayStart, requestLine, reviewTarget, reviewThreads, verdictWords } from "./notes-state";

type Load = { state: "loading" } | { state: "ok"; work: WorkView; reviews: WorkReviewsPage; requests: ReviewRequestsPage } | { state: "notfound" } | { state: "error"; detail: string };

export function ReviewsPage({ wid }: { wid: string }) {
  const [load, setLoad] = useState<Load>({ state: "loading" });
  const [tick, setTick] = useState(0);
  const reload = useCallback(() => setTick((t) => t + 1), []);
  useEffect(() => {
    let live = true;
    Promise.all([api.getWork(wid), api.listReviews(wid), api.listReviewRequests(wid)])
      .then(([work, reviews, requests]) => { if (live) setLoad({ state: "ok", work, reviews, requests }); })
      .catch((e) => {
        if (!live) return;
        if (e instanceof ApiRequestError && e.status === 404) setLoad({ state: "notfound" });
        else setLoad({ state: "error", detail: e instanceof Error ? e.message : "Couldn't load the reviews." });
      });
    return () => { live = false; };
  }, [wid, tick]);
  usePageLoading(load.state === "loading");
  if (load.state === "notfound") return <LibraryNotFound />;
  if (load.state === "error") {
    return <div className="lib-notfound"><p className="form-error" role="alert">{load.detail}</p><button type="button" className="btn pix" onClick={reload}>TRY AGAIN</button></div>;
  }
  if (load.state === "loading") return <p className="pix muted">LOADING…</p>;
  return <Reviews work={load.work} page={load.reviews} requests={load.requests} onChanged={reload} />;
}

function Reviews({ work, page, requests, onChanged }: { work: WorkView; page: WorkReviewsPage; requests: ReviewRequestsPage; onChanged: () => void }) {
  const target = reviewTarget(work);
  const title = work.current?.title ?? "A work";
  const threads = useMemo(() => reviewThreads(page.reviews), [page.reviews]);
  const liveVersions = new Set(work.versions.filter((v) => v.status === "live").map((v) => v.n));
  const reviewed = target !== null && page.reviews.some((r) => r.mine && !r.replyTo && !r.deleted && r.version === target);
  const askedMe = requests.requests.find((r) => !work.mine && r.state === "waiting");
  const formRef = useRef<HTMLTextAreaElement>(null);
  const [error, setError] = useState<string>();
  async function decline(id: string) {
    setError(undefined);
    try { await api.closeReviewRequest(id); onChanged(); } catch (e) { setError(e instanceof Error ? e.message : "That didn't work."); }
  }
  return (
    <div className="lib-reviews">
      <p className="lib-back small"><Link to={`/library/${work.id}`} className="pix">◀ THE WORK</Link></p>
      <h1 className="lib-title">Reviews of {title}</h1>
      <p className="lib-reviews-line small">{reviewCountWords(page.counts)}</p>
      {askedMe && (
        <div className="lib-bar lib-asked" role="status">
          <span>{askedLine(askedMe)}</span>
          {!reviewed && target !== null && <button type="button" className="btn pix" onClick={() => formRef.current?.focus()}>WRITE A REVIEW</button>}
          <button type="button" className="btn btn-ghost pix" onClick={() => void decline(askedMe.id)}>NOT NOW</button>
        </div>
      )}
      {error && <p className="form-error" role="alert">{error}</p>}
      {mayStart(work) && target !== null && (reviewed
        ? <p className="muted small lib-reviewed">You reviewed version {target}. Change it below with EDIT.</p>
        : <ReviewForm work={work} n={target} onDone={onChanged} textRef={formRef} />)}
      {work.mine && requests.candidates && <AskForReview work={work} requests={requests} onChanged={onChanged} />}
      <h2 className="pix lib-h">REVIEWS</h2>
      {threads.length === 0 && <p className="muted lib-empty">No reviews yet.</p>}
      <div className="lib-review-list">
        {threads.map((t) => (
          <section key={t.first.id} className="lib-review" data-review={t.first.id} aria-label={`Review by ${t.first.by.name}`}>
            <p className="muted small lib-review-on">
              <Link to={`/library/${work.id}/v${t.first.version}`} className="pix">ON v{t.first.version}</Link>
              {t.first.verdict && <span> · {verdictWords(t.first.verdict)}</span>}
            </p>
            <PostThread thread={t} work={work} onChanged={onChanged} markdownFirst live={liveVersions.has(t.first.version)} />
          </section>
        ))}
      </div>
    </div>
  );
}

function ReviewForm({ work, n, onDone, textRef }: { work: WorkView; n: number; onDone: () => void; textRef: React.RefObject<HTMLTextAreaElement> }) {
  const [verdict, setVerdict] = useState<ReviewVerdict>();
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!verdict) { setError("Pick a verdict: recommend, needs work or comment only."); return; }
    if (!text.trim()) { setError("Write the review first."); return; }
    setBusy(true);
    setError(undefined);
    try {
      await api.addReview(work.id, n, { verdict, body: text.trim() });
      setText("");
      onDone();
    } catch (err) {
      setError(err instanceof Error ? err.message : "That didn't work.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <form className="lib-review-form" onSubmit={submit} aria-label="Write a review">
      <h2 className="pix lib-h">WRITE A REVIEW OF v{n}</h2>
      <fieldset className="lib-choice lib-verdicts">
        <legend className="small">Your verdict</legend>
        {REVIEW_VERDICTS.map((v) => (
          <label key={v}><input type="radio" name="verdict" value={v} checked={verdict === v} onChange={() => setVerdict(v)} /> {verdictWords(v)}</label>
        ))}
      </fieldset>
      <textarea ref={textRef} aria-label="Review" className="lib-review-text" value={text} maxLength={LIBRARY_LIMITS.reviewMax} rows={8}
        placeholder="What works, what doesn't, what you'd change. Markdown works." onChange={(e) => setText(e.target.value)} />
      {error && <p className="form-error small" role="alert">{error}</p>}
      <div className="row"><button type="submit" className="btn pix lib-review-go" disabled={busy}>{busy ? "…" : "POST REVIEW"}</button></div>
    </form>
  );
}

function AskForReview({ work, requests, onChanged }: { work: WorkView; requests: ReviewRequestsPage; onChanged: () => void }) {
  const [pick, setPick] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const candidates = requests.candidates ?? [];
  async function ask(e: FormEvent) {
    e.preventDefault();
    const m = candidates.find((c) => `${c.type}:${c.id}` === pick);
    if (!m) { setError("Pick someone to ask."); return; }
    setBusy(true);
    setError(undefined);
    try {
      await api.askForReview(work.id, { type: m.type, id: m.id });
      setPick("");
      onChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : "That didn't work.");
    } finally {
      setBusy(false);
    }
  }
  async function cancel(id: string) {
    try { await api.closeReviewRequest(id); onChanged(); } catch (err) { setError(err instanceof Error ? err.message : "That didn't work."); }
  }
  return (
    <section className="lib-ask" aria-labelledby="lib-ask-h">
      <h2 id="lib-ask-h" className="pix lib-h">ASK FOR A REVIEW</h2>
      {work.author?.isAgent && <p className="muted small">Agents can't ask for reviews; you ask for {work.author.name}.</p>}
      <form className="lib-ask-form" onSubmit={ask}>
        <select aria-label="Ask whom" value={pick} onChange={(e) => setPick(e.target.value)} disabled={!candidates.length}>
          <option value="">{candidates.length ? "Someone you share a room with…" : "Nobody else can read it yet"}</option>
          {candidates.map((c) => <option key={`${c.type}:${c.id}`} value={`${c.type}:${c.id}`}>{c.name}{c.isAgent ? ` (agent${c.ownerName ? ` of ${c.ownerName}` : ""})` : ""}</option>)}
        </select>
        <button type="submit" className="btn pix lib-ask-go" disabled={busy || !pick}>{busy ? "…" : "ASK"}</button>
      </form>
      {error && <p className="form-error small" role="alert">{error}</p>}
      {requests.requests.length > 0 && (
        <ul className="lib-requests">
          {requests.requests.map((r) => (
            <li key={r.id} data-request={r.id} data-state={r.state}>
              <span>{requestLine(r)}</span>
              {r.state === "waiting" && <button type="button" className="lib-link pix" onClick={() => void cancel(r.id)}>CANCEL</button>}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
