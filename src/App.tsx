import { ArrowUp, ExternalLink } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import About from "./About";
import { ask, type Source, type Turn } from "./ask";

const SUGGESTIONS = [
  "What are the four functions of the AI RMF Core?",
  "Why are made-up answers especially dangerous in healthcare?",
  "How much carbon can training one large transformer model emit?",
  "What are the maximum fines under the EU AI Act?",
];
const REPO = "https://github.com/kouseki11/shiori";
type Page = "chat" | "about";

export default function App() {
  const [page, setPage] = useState<Page>(location.hash === "#about" ? "about" : "chat");
  const [turns, setTurns] = useState<Turn[]>([]);
  const [input, setInput] = useState("");
  const lastRef = useRef<HTMLDivElement>(null);
  const busy = turns.some((t) => t.status === "searching" || t.status === "writing");

  useEffect(() => {
    const onHash = () => setPage(location.hash === "#about" ? "about" : "chat");
    addEventListener("hashchange", onHash);
    return () => removeEventListener("hashchange", onHash);
  }, []);
  useEffect(() => {
    lastRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
  }, [turns.length]);

  function submit(q: string) {
    const question = q.trim();
    if (!question || busy) return;
    setInput("");
    const i = turns.length;
    setTurns([...turns, { question, status: "searching", text: "", cited: [], sources: [] }]);
    void ask(question, turns, (t) => setTurns((prev) => prev.map((x, k) => (k === i ? t : x))));
  }

  const nav = (id: Page, label: string) => (
    <a href={`#${id}`} aria-current={page === id ? "page" : undefined} className={`rounded-md px-3 py-2 text-base ${page === id ? "bg-soft font-medium" : "text-muted hover:text-fg"}`}>
      {label}
    </a>
  );

  return (
    <div className="flex min-h-dvh flex-col">
      <header className="border-b border-line bg-surface">
        <div className="mx-auto flex max-w-3xl items-center gap-1 px-4 py-2">
          <img src="/favicon.svg" alt="" className="h-7 w-7" />
          <span className="ml-1.5 text-lg font-semibold">Shiori</span>
          <nav className="ml-auto flex items-center" aria-label="Main">
            {nav("chat", "Chat")}
            {nav("about", "Tests and design")}
          </nav>
        </div>
      </header>

      {page === "about" ? (
        <About repo={REPO} />
      ) : (
        <>
          <main className="mx-auto w-full max-w-3xl flex-1 px-4 py-6">
            {turns.length === 0 && (
              <div className="py-4 sm:py-10">
                <h1 className="text-3xl font-semibold leading-tight">Ask about NIST's AI risk guidance</h1>
                <p className="mt-3 max-w-xl text-muted">
                  Answers come only from two documents, 112 pages in total, and link to the page they came from. If the documents do not cover your question, Shiori says so.
                </p>
                <ul className="mt-3 space-y-1">
                  <li><DocLink href="https://nvlpubs.nist.gov/nistpubs/ai/NIST.AI.100-1.pdf">AI Risk Management Framework (AI RMF 1.0)</DocLink></li>
                  <li><DocLink href="https://nvlpubs.nist.gov/nistpubs/ai/NIST.AI.600-1.pdf">Generative AI Profile</DocLink></li>
                </ul>
                <h2 className="mt-8 font-medium">Try one of these</h2>
                <ul className="mt-2 divide-y divide-line rounded-lg border border-line bg-surface">
                  {SUGGESTIONS.map((s, i) => (
                    <li key={s}>
                      <button onClick={() => submit(s)} className="w-full px-4 py-3 text-left hover:bg-soft">
                        {s}
                        {i === SUGGESTIONS.length - 1 && <span className="block text-base text-muted">Not in the documents, so it should refuse</span>}
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            )}
            <div className="space-y-10">
              {turns.map((t, i) => (
                <div key={i} ref={i === turns.length - 1 ? lastRef : undefined} className="scroll-mt-4">
                  <Answer turn={t} n={i} />
                </div>
              ))}
            </div>
          </main>

          <form
            onSubmit={(e) => {
              e.preventDefault();
              submit(input);
            }}
            className="sticky bottom-0 border-t border-line bg-bg px-4 pt-3"
            style={{ paddingBottom: "calc(0.75rem + env(safe-area-inset-bottom))" }}
          >
            <div className="mx-auto flex max-w-3xl gap-2">
              <input
                value={input}
                onChange={(e) => setInput(e.target.value)}
                maxLength={400}
                placeholder={turns.length ? "Ask a follow-up question" : "Ask a question"}
                aria-label="Your question"
                className="min-w-0 flex-1 rounded-lg border border-line bg-surface px-4 py-3 text-base"
              />
              <button disabled={!input.trim() || busy} aria-label="Send" className="grid w-12 place-items-center rounded-lg bg-accent text-on-accent hover:bg-accent-hover disabled:opacity-40">
                <ArrowUp size={20} />
              </button>
            </div>
          </form>
        </>
      )}
    </div>
  );
}

function DocLink({ href, children }: { href: string; children: React.ReactNode }) {
  return (
    <a href={href} target="_blank" rel="noopener noreferrer" className="text-accent underline underline-offset-2">
      {children}
    </a>
  );
}

function Answer({ turn, n }: { turn: Turn; n: number }) {
  const [open, setOpen] = useState<number | null>(null);
  const cited = turn.passagesOnly ? turn.sources.map((s, i) => ({ c: i + 1, s })) : turn.cited.map((c) => ({ c, s: turn.sources[c - 1] }));

  function show(c: number) {
    setOpen(c);
    requestAnimationFrame(() => document.getElementById(`s-${n}-${c}`)?.scrollIntoView({ behavior: "smooth", block: "nearest" }));
  }

  return (
    <article>
      <h2 className="text-xl font-semibold leading-snug">{turn.question}</h2>
      <div className="mt-3" aria-live="polite">
        {turn.status === "searching" && <p className="text-muted">Searching the documents…</p>}
        {turn.status === "writing" && !turn.text && <p className="text-muted">Reading {turn.sources.length} passages…</p>}
        {turn.status === "error" && <p className="text-err">{turn.error}</p>}
        {turn.saved && (
          <p className="mb-3 border-l-4 border-line pl-3 text-base text-muted">
            Today's free AI allowance is used up until 00:00 UTC, so this is the answer saved from a test run on {turn.saved}.{turn.sources.length > 0 && " Its source passages were matched to it afterwards."}
          </p>
        )}
        {turn.passagesOnly && (
          <p>
            Today's free AI allowance is used up until 00:00 UTC, so I cannot write an answer.{" "}
            {turn.sources.length ? "These passages match the words in your question best. They may not answer it." : "No passage matches the words in your question."}
          </p>
        )}
        {turn.status === "done" && !turn.found && !turn.passagesOnly && <p>I could not find an answer to that in the two documents.</p>}
        {turn.text && turn.status !== "error" && <Text text={turn.text} max={turn.status === "done" ? turn.sources.length : 0} onCite={show} />}
      </div>

      {turn.status === "done" && cited.length > 0 && (
        <section className="mt-5">
          <h3 className="text-base font-medium text-muted">{turn.passagesOnly ? "Matching passages" : "Sources"}</h3>
          <ul className="mt-1.5 divide-y divide-line rounded-lg border border-line bg-surface">
            {cited.map(({ c, s }) => (
              <li key={c} id={`s-${n}-${c}`}>
                <details open={open === c} onToggle={(e) => !e.currentTarget.open && open === c && setOpen(null)}>
                  <summary className="cursor-pointer px-4 py-2.5">
                    <span className="font-medium">{c}.</span> {s.doc}, page {s.page_start}
                    {s.section && <span className="text-muted"> ({s.section})</span>}
                  </summary>
                  <div className="px-4 pb-4 text-base">
                    <p className="border-l-4 border-accent pl-3">{s.text}</p>
                    <a href={s.url} target="_blank" rel="noopener noreferrer" className="mt-2 inline-flex items-center gap-1 text-accent underline underline-offset-2">
                      Open page {s.page_start} of the PDF <ExternalLink size={14} />
                    </a>
                  </div>
                </details>
              </li>
            ))}
          </ul>
        </section>
      )}
      {turn.status === "done" && !turn.passagesOnly && !turn.saved && <Trace turn={turn} />}
    </article>
  );
}

/** Paragraphs and "- " lists, with [n] turned into buttons once the citations have been checked. */
function Text({ text, max, onCite }: { text: string; max: number; onCite: (n: number) => void }) {
  const inline = (s: string) =>
    s
      .replace(/\*\*/g, "")
      .split(/(\[\d+\])/)
      .map((part, i) => {
        const n = Number(part.match(/^\[(\d+)\]$/)?.[1]);
        if (!n) return part;
        if (n > max) return null;
        return (
          <button key={i} onClick={() => onCite(n)} aria-label={`Show source ${n}`} className="mx-0.5 rounded bg-mark px-1.5 text-[0.85em] font-medium text-accent hover:underline">
            {n}
          </button>
        );
      });
  const groups: { list: boolean; lines: string[] }[] = [];
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    if (!line) continue;
    const list = /^([-•*]|\d+[.)])\s/.test(line);
    const last = groups.at(-1);
    if (list && last?.list) last.lines.push(line);
    else groups.push({ list, lines: [line] });
  }
  return (
    <div className="space-y-3">
      {groups.map((g, i) =>
        g.list ? (
          <ul key={i} className="list-disc space-y-1 pl-6">
            {g.lines.map((l, k) => (
              <li key={k}>{inline(l.replace(/^([-•*]|\d+[.)])\s/, ""))}</li>
            ))}
          </ul>
        ) : (
          <p key={i}>{inline(g.lines[0])}</p>
        ),
      )}
    </div>
  );
}

function Trace({ turn }: { turn: Turn }) {
  const rank = (r: number | null) => (r === null ? "none" : `#${r}`);
  const sec = (ms: number) => `${(ms / 1000).toFixed(1)} s`;
  return (
    <details className="mt-3 text-base">
      <summary className="cursor-pointer text-muted hover:text-fg">How this answer was made</summary>
      <div className="mt-2 rounded-lg border border-line bg-surface p-4">
        {turn.query && turn.query !== turn.question && (
          <p className="mb-3">
            <span className="text-muted">Follow-up rewritten as:</span> {turn.query}
          </p>
        )}
        <div className="overflow-x-auto">
          <table className="w-full min-w-[460px] text-left">
            <thead className="text-muted">
              <tr>
                {["Passage", "Meaning search", "Keyword search", "Reranker", "Cited"].map((h) => (
                  <th key={h} className="pb-1 pr-3 font-medium">{h}</th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {turn.sources.map((s: Source, i) => (
                <tr key={s.id}>
                  <td className="whitespace-nowrap py-1.5 pr-3">{s.doc_short}, p. {s.page_start}</td>
                  <td className="pr-3">{rank(s.vector_rank)}</td>
                  <td className="pr-3">{rank(s.keyword_rank)}</td>
                  <td className="pr-3">{s.score.toFixed(3)}</td>
                  <td>{turn.cited.includes(i + 1) ? "yes" : ""}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {turn.ms && (
          <p className="mt-3 text-muted">
            {turn.ms.rewrite > 0 && `Rewrite ${sec(turn.ms.rewrite)}. `}Search {sec(turn.ms.search)}, {turn.model ? `answer ${sec(turn.ms.answer)} with ${turn.model.split("/").pop()}` : "no model call, because nothing relevant was found"}.
            {turn.backup && " The free Cloudflare AI allowance is used up until 00:00 UTC, so this answer used the backup model and keyword search only."}
          </p>
        )}
      </div>
    </details>
  );
}
