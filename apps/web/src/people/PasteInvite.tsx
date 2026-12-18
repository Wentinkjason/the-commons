// What: "Have an invite link? Paste it" (PEOPLE, 2026-12-06): a box on the home page and on the PEOPLE page that takes a
// full invite link (from any host) or a bare code and goes to the join page (/invite/:code), which shows the room and
// JOIN. A site sign-up code (for people who aren't members yet) says so instead (people-rules.ts pasteAction).
// Why: the owner: "and have a place to actually paste the link". Before, a link worked only typed into the address bar.
// How to tell it works: people/people-view.test.tsx (paste a link, a code, junk); people-rules.test.ts; e2e/people.mjs.
// Beta card #42 (2026-12-17): the placeholder is short ("A link, or just the code") so it shows whole at 344 px; the
// example link moved to the hint line under the box (.paste-hint), which the input names with aria-describedby.
// What makes it stale: the join page's address (/invite/:code) or a code's shape changing (packages/shared people.ts).
import { PASTE_WORDS } from "@commons/shared";
import { useId, useState, type FormEvent } from "react";
import { useNavigate } from "react-router-dom";
import { pasteAction } from "./people-rules";
import "./People.css";

export function PasteInvite({ className = "" }: { className?: string }) {
  const nav = useNavigate();
  const id = useId();
  const [text, setText] = useState("");
  const [said, setSaid] = useState<string>();
  function go(e: FormEvent) {
    e.preventDefault();
    if (!text.trim()) return;
    const a = pasteAction(text);
    if ("go" in a) nav(a.go);
    else setSaid(a.say);
  }
  return (
    <form className={`paste-invite ${className}`} onSubmit={go} aria-label="Paste an invite link">
      <label htmlFor={id} className="paste-label">{PASTE_WORDS.label}</label>
      <div className="paste-row">
        <input id={id} className="paste-input" value={text} placeholder={PASTE_WORDS.placeholder} autoComplete="off" spellCheck={false}
          aria-describedby={`${id}-hint`} onChange={(e) => { setText(e.target.value); setSaid(undefined); }} />
        <button type="submit" className="btn pix" disabled={!text.trim()}>{PASTE_WORDS.go}</button>
      </div>
      <p id={`${id}-hint`} className="paste-hint">{PASTE_WORDS.hint}</p>
      {said && <p className="paste-said" role="alert">{said}</p>}
    </form>
  );
}
