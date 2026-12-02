import heldout from "../eval/results-heldout-gpt-oss-20b.json";
import main from "../eval/results-gpt-oss-20b.json";

const MODES = [
  ["keyword", "Keyword search only (BM25)"],
  ["vector", "Meaning search only (embeddings)"],
  ["hybrid", "Both, merged"],
  ["rerank", "Both, merged and reranked (used here)"],
] as const;

const DESIGN = [
  ["Splitting the PDFs", "A new section or framework control always starts a new passage, and long sections are split at sentence ends. Each of the 296 passages keeps its page number, so a citation can open the right page."],
  ["Searching", "Every question runs through a vector search and a keyword search. The two lists are merged, then a reranker orders them. The top two merged results always stay, because the reranker dropped a short but correct passage during testing."],
  ["Answering", "The model sees six numbered passages and may only use those. Citations that point to a passage that does not exist are removed. An answer without any citation is requested again."],
  ["Refusing", "If nothing relevant is found, the model is not called at all. Otherwise the model can still reply that the documents do not cover the question."],
  ["Follow-up questions", "A follow-up such as “why is that risky for doctors?” is first rewritten as a full question, so the search knows what “that” means."],
  ["Cost control", "There is a limit per visitor and per day, and questions and history have a maximum length. When the free AI allowance for the day is used up, Claude on a separate server answers from keyword search. If that server is off, the example questions show saved answers, and other questions show the passages that match by keyword."],
];

export default function About({ repo }: { repo: string }) {
  const failures = [...main.rows, ...heldout.rows].filter((r) => !r.pass);
  const cell = (x: { pass: number; total: number }) => (x.total ? `${x.pass} of ${x.total}` : "not tested");
  return (
    <main className="mx-auto w-full max-w-3xl flex-1 space-y-10 px-4 py-8">
      <section>
        <h1 className="text-3xl font-semibold leading-tight">Tests and design</h1>
        <p className="mt-3 text-muted">
          The answer keys were written from the source pages. A pass needs the right facts and a citation to a page that contains the evidence. Last run on {main.date} with {main.model.split("/").pop()}.
        </p>
      </section>

      <section>
        <h2 className="text-xl font-semibold">Answers</h2>
        <Table
          head={["", "Questions used while tuning", "New questions, run once"]}
          rows={[
            ["Correct and cited", cell(main.answers.answerable), cell(heldout.answers.answerable)],
            ["Follow-up questions", cell(main.answers.followup), cell(heldout.answers.followup)],
            ["Refused when not in the documents", cell(main.answers.unanswerable), cell(heldout.answers.unanswerable)],
          ]}
        />
        <p className="mt-3 text-muted">
          The new questions are the fairer measure, but there are only {heldout.rows.length} of them, so treat the numbers as a check and not as a guarantee. The facts are checked by matching key phrases, which can miss a wrong detail elsewhere in an answer.
        </p>
        {failures.map((f) => (
          <div key={f.question} className="mt-4 rounded-lg border border-line bg-surface p-4">
            <p className="font-medium">Known failure: {f.question}</p>
            <p className="mt-1 text-muted">The model listed members of other groups instead of the definition on page 42 of the AI RMF, even though that passage was among its sources.</p>
          </div>
        ))}
      </section>

      <section>
        <h2 className="text-xl font-semibold">Search</h2>
        <p className="mt-1 text-muted">How often a page with the evidence is among the six passages, and how often it comes first ({main.retrieval.rerank.total} questions).</p>
        <Table
          head={["Method", "In the top six", "First"]}
          rows={MODES.map(([k, label]) => [label, String(main.retrieval[k].hit_at_6), String(main.retrieval[k].hit_at_1)])}
        />
      </section>

      <section>
        <h2 className="text-xl font-semibold">How it works</h2>
        <dl className="mt-3 space-y-4">
          {DESIGN.map(([k, v]) => (
            <div key={k}>
              <dt className="font-medium">{k}</dt>
              <dd className="text-muted">{v}</dd>
            </div>
          ))}
        </dl>
        <p className="mt-6">
          Built with TypeScript, React and Cloudflare Workers, Vectorize, D1 and Workers AI.{" "}
          <a href={repo} target="_blank" rel="noopener noreferrer" className="text-accent underline underline-offset-2">See the code on GitHub</a>.
        </p>
        <p className="mt-2 text-muted">Built by Muhamad Fadhil Daksana. This is an independent project and is not endorsed by NIST. Check the original documents before relying on an answer.</p>
      </section>
    </main>
  );
}

function Table({ head, rows }: { head: string[]; rows: string[][] }) {
  return (
    <div className="mt-3 overflow-x-auto rounded-lg border border-line bg-surface">
      <table className="w-full text-left">
        <thead className="text-base text-muted">
          <tr>{head.map((h, i) => <th key={i} className="px-4 py-2 align-bottom font-medium">{h}</th>)}</tr>
        </thead>
        <tbody className="divide-y divide-line border-t border-line">
          {rows.map((r) => (
            <tr key={r[0]}>{r.map((c, i) => (i ? <td key={i} className="px-4 py-2.5">{c}</td> : <th key={i} scope="row" className="px-4 py-2.5 font-normal">{c}</th>))}</tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
