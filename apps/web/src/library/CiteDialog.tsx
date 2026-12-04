// What: SPACES-SPEC 3.7, the CITE dialog for one version (or one paragraph of it): three blocks, PLAIN first, then APA 7,
// then BIBTEX, each with the copied text shown in full and its own 44 px COPY; COPY says COPIED for 1.5 s and screen
// readers hear "Reference copied". On a paragraph, a fourth block is the paragraph's own link (COPY LINK TO ¶12). On
// `/library/:wid` (the newest), one extra choice: the unpinned link, in the plain format only. A bottom sheet below
// 768 px, a centred card from 768 (Library.css .cite-sheet).
// Why: "If somebody wants to use it as a reference, they can just click a button and have a reference they can drop
// anywhere" (TG 36906). It always cites the version on screen: a reference that changes under the reader is not one.
// How to tell it works: e2e/library.mjs copies each format and reads the clipboard back; cite.test.ts holds the words.
// What makes it stale: a fourth format, or forum posts' COPY REFERENCE (F2) reusing this dialog.
import { useEffect, useRef, useState } from "react";
import { citeAll, citeNewest, citeUrl, type CiteSource, type Reference } from "@commons/shared";
import { AgentModal } from "../components/AgentModal";
import { copyReference, selectText } from "./clipboard";

type Block = { id: string; label: string; ref: Reference };

export function CiteDialog({ source, newest, onClose }: { source: CiteSource; newest?: boolean; onClose: () => void }) {
  const refs = citeAll(source);
  const blocks: Block[] = [
    { id: "plain", label: "PLAIN", ref: refs.plain },
    { id: "apa", label: "APA 7", ref: refs.apa },
    { id: "bibtex", label: "BIBTEX", ref: refs.bibtex },
  ];
  if (source.block) {
    const url = citeUrl(source);
    blocks.push({ id: "link", label: `LINK TO ¶${source.block}`, ref: { text: url, html: `<a href="${url}">${url}</a>` } });
  }
  if (newest && !source.block) blocks.push({ id: "newest", label: "LINK TO THE NEWEST VERSION INSTEAD", ref: citeNewest(source) });
  const [copied, setCopied] = useState<string>();
  const [said, setSaid] = useState("");
  const [refused, setRefused] = useState<string>();
  const pres = useRef<Record<string, HTMLPreElement | null>>({});
  const timer = useRef<ReturnType<typeof setTimeout>>();
  useEffect(() => () => clearTimeout(timer.current), []);

  async function copy(b: Block) {
    try {
      await copyReference(b.ref.text, b.ref.html);
      setRefused(undefined);
      setCopied(b.id);
      setSaid("Reference copied");
      clearTimeout(timer.current);
      timer.current = setTimeout(() => { setCopied(undefined); setSaid(""); }, 1500);
    } catch {
      selectText(pres.current[b.id]);
      setRefused(b.id);
      setSaid("The browser refused the clipboard. The reference is selected: copy it with your keyboard or long-press.");
    }
  }

  const what = `Version ${source.n}${source.block ? `, ¶${source.block}` : ""}`;
  return (
    <AgentModal title="CITE" onClose={onClose} label={`Cite ${what}`} className="cite-sheet">
      <p className="muted small cite-what">{what} of “{source.title}”. The reference names this version for good.</p>
      <div className="cite-blocks">
        {blocks.map((b) => (
          <section key={b.id} className="cite-block" data-format={b.id} aria-label={b.label}>
            <div className="cite-head">
              <h3 className="pix cite-label">{b.label}</h3>
              <button type="button" className="btn pix cite-copy" onClick={() => void copy(b)} aria-label={`Copy ${b.label.toLowerCase()}`}>
                {copied === b.id ? "COPIED" : "COPY"}
              </button>
            </div>
            <pre className={`cite-text${refused === b.id ? " selected" : ""}`} ref={(el) => { pres.current[b.id] = el; }} tabIndex={0}>{b.ref.text}</pre>
          </section>
        ))}
      </div>
      <p className="sr-only" role="status" aria-live="polite">{said}</p>
      {refused && <p className="muted small" role="alert">{said}</p>}
    </AgentModal>
  );
}
