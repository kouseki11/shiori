// Hybrid retrieval: vector search + keyword search -> reciprocal rank fusion -> reranker.

export const EMBED_MODEL = "@cf/baai/bge-base-en-v1.5";
const RERANK_MODEL = "@cf/baai/bge-reranker-base";
const QUERY_PREFIX = "Represent this sentence for searching relevant passages: "; // bge v1.5 query instruction

export type Chunk = {
  id: string;
  doc: string;
  section: string;
  control: string;
  page_start: number;
  page_end: number;
  text: string;
};

export type Hit = Chunk & {
  vector_rank: number | null;
  keyword_rank: number | null;
  /** Reranker relevance, 0-1. */
  score: number;
};

export type Mode = "vector" | "keyword" | "hybrid" | "rerank";
export type RetrieveEnv = { AI: Ai; DB: D1Database; VECTORS: Vectorize };

const CANDIDATES = 20; // per search
const RERANK_POOL = 20; // fused candidates sent to the reranker
const RRF_K = 60;
const KEEP_FUSED = 2; // best fused hits that always stay, because the reranker sometimes drops short, relevant passages

/** Text used for embedding and reranking: the heading gives short passages context. */
export function passageText(c: Chunk): string {
  return [c.section, c.text].filter(Boolean).join("\n");
}

const STOP = new Set(
  "a an and are as at be by can could do does for from had has have how i in into is it its me my of on or our should tell that the their them there these they this to us was we were what when where which who why will with would you your about".split(" "),
);

/** User text -> safe FTS5 query: quoted terms joined by OR (no operators get through). */
export function ftsQuery(q: string): string {
  const terms = [...new Set(q.toLowerCase().match(/[a-z0-9]+/g) ?? [])].filter((t) => !STOP.has(t));
  return terms.slice(0, 24).map((t) => `"${t}"`).join(" OR ");
}

async function vectorSearch(env: RetrieveEnv, q: string): Promise<string[]> {
  const out = (await env.AI.run(EMBED_MODEL, { text: [QUERY_PREFIX + q], pooling: "cls" })) as { data: number[][] };
  const res = await env.VECTORS.query(out.data[0], { topK: CANDIDATES });
  return res.matches.map((m) => m.id);
}

async function keywordSearch(env: RetrieveEnv, q: string): Promise<string[]> {
  const match = ftsQuery(q);
  if (!match) return [];
  const { results } = await env.DB.prepare(
    "SELECT id FROM chunks_fts WHERE chunks_fts MATCH ? ORDER BY bm25(chunks_fts, 0, 2.0, 1.0) LIMIT ?",
  )
    .bind(match, CANDIDATES)
    .all<{ id: string }>();
  return results.map((r) => r.id);
}

export async function retrieve(env: RetrieveEnv, question: string, topK: number, mode: Mode = "rerank"): Promise<Hit[]> {
  const [vec, kw] = await Promise.all([
    mode === "keyword" ? [] : vectorSearch(env, question),
    mode === "vector" ? [] : keywordSearch(env, question),
  ]);

  const fused = new Map<string, number>();
  for (const list of [vec, kw]) list.forEach((id, i) => fused.set(id, (fused.get(id) ?? 0) + 1 / (RRF_K + i + 1)));
  const ids = [...fused].sort((a, b) => b[1] - a[1]).map(([id]) => id).slice(0, RERANK_POOL);
  if (!ids.length) return [];

  const { results } = await env.DB.prepare(`SELECT * FROM chunks WHERE id IN (${ids.map(() => "?").join(",")})`)
    .bind(...ids)
    .all<Chunk>();
  const byId = new Map(results.map((c) => [c.id, c]));
  const rank = (list: string[], id: string) => (list.includes(id) ? list.indexOf(id) + 1 : null);
  const hits: Hit[] = ids.flatMap((id) => {
    const c = byId.get(id);
    return c ? [{ ...c, vector_rank: rank(vec, id), keyword_rank: rank(kw, id), score: 0 }] : [];
  });
  if (mode !== "rerank") return hits.slice(0, topK);

  const ranked = (await env.AI.run(RERANK_MODEL, {
    query: question,
    contexts: hits.map((h) => ({ text: passageText(h) })),
    top_k: hits.length,
  } as never)) as unknown as { response: { id: number; score: number }[] };
  for (const r of ranked.response) hits[r.id].score = r.score;
  const keep = hits.slice(0, KEEP_FUSED);
  const rest = hits.slice(KEEP_FUSED).sort((a, b) => b.score - a.score).slice(0, topK - KEEP_FUSED);
  return [...keep, ...rest].sort((a, b) => b.score - a.score);
}
