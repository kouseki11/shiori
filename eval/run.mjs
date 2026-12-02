// Runs the test set against a local Worker that uses the real index and models:
//   npx wrangler dev --port 8798 --var EVAL:1
//   npm run eval                    (add a model id to compare: npm run eval -- @cf/openai/gpt-oss-120b)
import { writeFileSync } from "node:fs";
import * as sets from "./questions.mjs";

const HELDOUT = process.env.SET === "heldout"; // questions never used while tuning
const answerable = HELDOUT ? sets.heldoutAnswerable : sets.answerable;
const followups = HELDOUT ? [] : sets.followups;
const unanswerable = HELDOUT ? sets.heldoutUnanswerable : sets.unanswerable;

const BASE = process.env.EVAL_URL ?? "http://localhost:8798";
const BACKUP = process.env.BACKUP === "1"; // answer with the backup model and keyword search only
const model = process.env.BACKUP === "1" ? "claude-sonnet-5-5" : (process.argv[2] ?? "@cf/openai/gpt-oss-20b");
const post = (path, body) => fetch(BASE + path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ...body, backup: BACKUP }) });
const pagesOf = (h, doc) => Array.from({ length: h.page_end - h.page_start + 1 }, (_, i) => `${doc}:${h.page_start + i}`);
const pct = (n, d) => `${n}/${d}`;

async function ask(item) {
  const res = await post("/api/ask", { question: item.q, history: item.history, model });
  const out = { sources: [] };
  for (const block of (await res.text()).split("\n\n")) {
    const ev = block.match(/^event: (.+)$/m)?.[1];
    const data = block.match(/^data: (.+)$/m)?.[1];
    if (!ev || !data) continue;
    const d = JSON.parse(data);
    if (ev === "sources") Object.assign(out, d);
    if (ev === "done") Object.assign(out, d);
    if (ev === "error") out.error = d;
    if (ev === "passages") out.error = "no model available, only passages were returned"; 
  }
  return out;
}

// 1. Retrieval only: is an evidence page among the 6 passages (and is it the first)?
const retrieval = {};
for (const mode of process.env.SKIP_RETRIEVAL ? [] : ["keyword", "vector", "hybrid", "rerank"]) {
  let at6 = 0, at1 = 0;
  for (const it of answerable) {
    const hits = await (await post("/api/retrieve", { question: it.q, mode })).json();
    const ok = hits.map((h) => pagesOf(h, h.doc).some((p) => it.pages.includes(p)));
    at6 += ok.some(Boolean); at1 += !!ok[0];
  }
  retrieval[mode] = { hit_at_6: at6, hit_at_1: at1, total: answerable.length };
  console.log(mode.padEnd(8), "evidence in top 6:", pct(at6, answerable.length), " first:", pct(at1, answerable.length));
}

// 2. Full answers
const rows = [];
const only = process.env.ONLY && new RegExp(process.env.ONLY, "i"); // rerun a few questions without saving
const all = [
  ...answerable.map((x) => ({ ...x, kind: "answerable" })),
  ...followups.map((x) => ({ ...x, kind: "followup" })),
  ...unanswerable.map((x) => ({ ...x, kind: "unanswerable" })),
];
for (const it of all.filter((x) => !only || only.test(x.q))) {
  const a = await ask(it);
  if (a.error) { console.error("STOPPED:", a.error); process.exit(1); }
  const text = (a.text ?? "").toLowerCase().replace(/\s+/g, " "); // models use narrow no-break spaces
  const row = { kind: it.kind, question: it.q, found: a.found, answer: a.text, top_score: a.sources[0]?.score ?? 0, ms: a.ms };
  if (it.kind === "unanswerable") row.pass = !a.found;
  else if (it.rewrite) {
    row.searched_for = a.query;
    row.pass = it.rewrite.test(a.query);
  }
  else {
    row.missing_facts = it.facts.filter((f) => !f.test(text)).map(String);
    const citedPages = (a.cited ?? []).flatMap((n) => pagesOf(a.sources[n - 1], a.sources[n - 1].id.split("-")[0]));
    row.cites_evidence = citedPages.some((p) => it.pages.includes(p));
    row.pass = a.found && !row.missing_facts.length && row.cites_evidence;
    if (it.history) row.searched_for = a.query;
  }
  rows.push(row);
  console.log(row.pass ? "pass" : "FAIL", it.kind.padEnd(12), it.q, row.pass ? "" : `\n     found=${a.found} missing=${row.missing_facts ?? ""} cites=${row.cites_evidence} score=${row.top_score}\n     ${a.text}`);
}
const sum = (k) => { const r = rows.filter((x) => x.kind === k); return { pass: r.filter((x) => x.pass).length, total: r.length }; };
const ms = rows.filter((r) => r.kind !== "unanswerable").map((r) => r.ms.rewrite + r.ms.search + r.ms.answer).sort((a, b) => a - b);
const summary = { date: new Date().toISOString().slice(0, 10), model, retrieval, answers: { answerable: sum("answerable"), followup: sum("followup"), unanswerable: sum("unanswerable") }, median_ms: ms[Math.floor(ms.length / 2)] };
console.log(JSON.stringify(summary.answers), "median ms:", summary.median_ms);
if (!only) writeFileSync(new URL(`./results-${BACKUP ? "backup-" : ""}${HELDOUT ? "heldout-" : ""}${model.split("/").pop()}.json`, import.meta.url), JSON.stringify({ ...summary, rows }, null, 1) + "\n");
