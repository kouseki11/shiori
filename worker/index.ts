import { buildMessages, cleanCitations, complete, localModel, noAllowance, NOT_FOUND, standalone, streamText, workersAi, type Llm, type Turn } from "./answer";
import { retrieve, type Hit, type Mode, type RetrieveEnv } from "./retrieve";

type Env = RetrieveEnv & {
  ASSETS: Fetcher;
  DAILY_QUESTIONS: string;
  /** Backup model for when the Cloudflare AI allowance is used up. Both are needed. */
  BACKUP_URL?: string;
  BACKUP_TOKEN?: string;
  /** Set only by the local eval run: skips limits and allows choosing the model or search mode. */
  EVAL?: string;
};

const MODEL = "@cf/openai/gpt-oss-20b";
const TOP_K = 6;
const MIN_SCORE = 0.001; // best reranker score below this = clearly off topic, so skip the LLM call. The model decides the rest.
const MAX_QUESTION = 400;
const BACKUP_PASSAGES = 20; // keyword search ranks less precisely than the full search, so the backup model reads more passages

type Doc = { id: string; title: string; short: string; url: string };

function error(status: number, message: string) {
  return Response.json({ error: message }, { status });
}

function parseBody(b: unknown): { question: string; history: Turn[]; model?: string; mode?: Mode; backup?: boolean } | string {
  const { question, history, model, mode, backup } = (b ?? {}) as Record<string, unknown>;
  if (typeof question !== "string" || !question.trim()) return "Please type a question.";
  if (question.length > MAX_QUESTION) return `Please keep the question under ${MAX_QUESTION} characters.`;
  const turns = (Array.isArray(history) ? history : [])
    .filter((t): t is Turn => (t?.role === "user" || t?.role === "assistant") && typeof t.content === "string")
    .slice(-4)
    .map((t) => ({ role: t.role, content: t.content.slice(0, 1200) }));
  return { question: question.trim(), history: turns, model: model as string, mode: mode as Mode, backup: backup === true };
}

const PER_MINUTE = 8; // per visitor
const PER_DAY = 30; // per visitor

/**
 * Counts this question. Returns a message if this visitor must stop, "shared" if only the shared AI
 * allowance is used up (keyword search still works), or null. IPs are only kept as a daily hash.
 */
async function limitReached(env: Env, ip: string): Promise<string | null> {
  const now = new Date().toISOString();
  const day = now.slice(0, 10);
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`${day}|${ip}`));
  const visitor = [...new Uint8Array(digest).slice(0, 12)].map((b) => b.toString(16).padStart(2, "0")).join("");
  const count = (key: string) =>
    env.DB.prepare("INSERT INTO usage (day, key, questions) VALUES (?, ?, 1) ON CONFLICT(day, key) DO UPDATE SET questions = questions + 1 RETURNING questions").bind(day, key);

  const [, minute, mine] = await env.DB.batch<{ questions: number }>([
    env.DB.prepare("DELETE FROM usage WHERE day < ?").bind(day),
    count(`${visitor}|${now.slice(11, 16)}`),
    count(visitor),
  ]);
  if (minute.results[0].questions > PER_MINUTE) return "Too many questions in a minute. Please wait a moment.";
  if (mine.results[0].questions > PER_DAY) return "You have reached today's limit for this free demo. It resets at 00:00 UTC.";
  const all = await count("all").first<{ questions: number }>(); // blocked questions do not use up the shared allowance
  return (all?.questions ?? 0) > Number(env.DAILY_QUESTIONS) ? "shared" : null;
}

async function ask(req: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
  const body = parseBody(await req.json().catch(() => null));
  if (typeof body === "string") return error(400, body);
  let aiLeft = true;
  if (!env.EVAL) {
    const stop = await limitReached(env, req.headers.get("cf-connecting-ip") ?? "unknown");
    if (stop === "shared") aiLeft = false;
    else if (stop) return error(429, stop);
  }
  const model = (env.EVAL && body.model) || MODEL;

  const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>();
  const writer = writable.getWriter();
  const enc = new TextEncoder();
  const send = (event: string, data: unknown) => writer.write(enc.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));

  /** Without AI: the passages that match the words best, and no written answer. */
  const passagesOnly = async () => {
    const before = body.history.filter((t) => t.role === "user").at(-1)?.content ?? "";
    const [hits, docRows] = await Promise.all([
      retrieve(env, `${body.question} ${before}`, 5, "keyword"),
      env.DB.prepare("SELECT * FROM docs").all<Doc>(),
    ]);
    const docs = Object.fromEntries(docRows.results.map((d) => [d.id, d]));
    await send("passages", { sources: hits.map((h) => source(h, docs[h.doc])) });
  };

  /** One full answer. With the backup model, search uses keywords only, because embeddings also need Cloudflare AI. */
  const answer = async (llm: Llm, backup: boolean) => {
    const t0 = Date.now();
    const query = body.history.length ? await standalone(llm, body.history, body.question) : body.question;
    const t1 = Date.now();
    const [hits, docRows] = await Promise.all([
      backup ? retrieve(env, query, BACKUP_PASSAGES, "keyword") : retrieve(env, query, TOP_K),
      env.DB.prepare("SELECT * FROM docs").all<Doc>(),
    ]);
    const docs = Object.fromEntries(docRows.results.map((d) => [d.id, d]));
    const t2 = Date.now();
    await send("sources", { query, sources: hits.map((h) => source(h, docs[h.doc])) });

    let text = "";
    let found = hits.length > 0 && (backup || hits[0].score >= MIN_SCORE);
    const calledModel = found;
    const messages = buildMessages(query, hits, Object.fromEntries(docRows.results.map((d) => [d.id, d.title])));
    if (found) {
      let sent = 0;
      for await (const piece of streamText(llm, messages)) {
        text += piece;
        // hold the start back until it cannot be the "not found" marker
        const start = text.trimStart();
        if (!NOT_FOUND.startsWith(start.slice(0, NOT_FOUND.length))) {
          await send("delta", text.slice(sent));
          sent = text.length;
        }
      }
      if (!text.trim()) text = await complete(llm, messages); // rare: the stream ends without text
      if (!text.trim()) throw new Error("empty model answer");
      if (text.includes(NOT_FOUND)) found = false;
    }
    let clean = cleanCitations(found ? text : "", hits.length);
    if (found && !clean.cited.length) {
      // an answer without sources is not acceptable here: ask once more, then show whatever is better
      const again = await complete(llm, [
        ...messages,
        { role: "assistant", content: text },
        { role: "user", content: "That answer has no citations. Give the same answer again and end every sentence or list item with its source number, like [1]." },
      ]);
      const retry = cleanCitations(again, hits.length);
      if (retry.cited.length && !again.includes(NOT_FOUND)) clean = retry;
    }
    await send("done", {
      found,
      text: clean.text,
      cited: clean.cited,
      model: calledModel ? llm.name : null,
      backup,
      ms: { rewrite: t1 - t0, search: t2 - t1, answer: Date.now() - t2 },
    });
  };

  const withoutCloudflareAi = async () => {
    if (env.BACKUP_URL && env.BACKUP_TOKEN) {
      try {
        return await answer(localModel(env.BACKUP_URL, env.BACKUP_TOKEN), true);
      } catch (e) {
        console.error(e); // the machine is off, or its limit is reached
      }
    }
    return passagesOnly();
  };
  const run = async () => {
    if (!aiLeft || (env.EVAL && body.backup)) return withoutCloudflareAi();
    try {
      await answer(workersAi(env.AI, model), false);
    } catch (e) {
      if (!noAllowance(e)) throw e;
      await withoutCloudflareAi();
    }
  };

  ctx.waitUntil(
    run()
      .catch((e) => {
        console.error(e);
        return send("error", "Something went wrong. Please try again.");
      })
      .finally(() => writer.close().catch(() => {})),
  );
  return new Response(readable, { headers: { "content-type": "text/event-stream", "cache-control": "no-store" } });
}

function source(h: Hit, d: Doc) {
  return {
    id: h.id,
    doc: d.title,
    doc_short: d.short,
    url: `${d.url}#page=${h.page_start}`,
    section: h.section,
    page_start: h.page_start,
    page_end: h.page_end,
    text: h.text,
    vector_rank: h.vector_rank,
    keyword_rank: h.keyword_rank,
    score: Math.round(h.score * 1000) / 1000,
  };
}

export default {
  async fetch(req, env, ctx) {
    const { pathname } = new URL(req.url);
    if (pathname === "/api/ask" && req.method === "POST") return ask(req, env, ctx);
    if (pathname === "/api/retrieve" && req.method === "POST" && env.EVAL) {
      const b = parseBody(await req.json().catch(() => null));
      if (typeof b === "string") return error(400, b);
      return Response.json(await retrieve(env, b.question, TOP_K, b.mode));
    }
    if (pathname.startsWith("/api/")) return error(404, "Not found");
    return env.ASSETS.fetch(req);
  },
} satisfies ExportedHandler<Env>;
