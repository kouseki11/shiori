// Run locally with `wrangler dev -c wrangler.index.jsonc`, then: curl localhost:8799/index
import { EMBED_MODEL, passageText, type Chunk } from "../worker/retrieve";

type Env = { AI: Ai; DB: D1Database; VECTORS: Vectorize };

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    if (new URL(req.url).pathname !== "/index") return new Response("GET /index", { status: 404 });
    const { results } = await env.DB.prepare("SELECT * FROM chunks ORDER BY id").all<Chunk>();
    let done = 0;
    for (let i = 0; i < results.length; i += 50) {
      const batch = results.slice(i, i + 50);
      const out = (await env.AI.run(EMBED_MODEL, { text: batch.map(passageText), pooling: "cls" })) as { data: number[][] };
      await env.VECTORS.upsert(batch.map((c, k) => ({ id: c.id, values: out.data[k], metadata: { doc: c.doc } })));
      done += batch.length;
    }
    return Response.json({ indexed: done });
  },
};
