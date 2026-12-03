# Shiori

Shiori answers questions about two NIST publications on AI risk and links every answer to the page it came from. If the documents do not cover a question, it says so. *Shiori* (栞) is the Japanese word for a bookmark.

**[Try it](https://shiori.daksana.online)**: no login needed.

The documents are the [AI Risk Management Framework](https://nvlpubs.nist.gov/nistpubs/ai/NIST.AI.100-1.pdf) and its [Generative AI Profile](https://nvlpubs.nist.gov/nistpubs/ai/NIST.AI.600-1.pdf), 112 pages in total.

## How a question is answered

1. **Rewrite.** A follow-up question is rewritten so it makes sense on its own.
2. **Search.** Vector search (Cloudflare Vectorize, `bge-base-en-v1.5`) and keyword search (SQLite FTS5 in D1) each return 20 passages. Reciprocal rank fusion merges them, and `bge-reranker-base` reorders them.
3. **Refuse early.** If the best passage is clearly off topic, no language model is called.
4. **Answer.** `gpt-oss-20b` on Workers AI gets six numbered passages and may only use those. The answer is streamed.
5. **Check citations.** Numbers that do not match a passage are removed. An answer with no citation is requested once more.
6. **Keep working without Cloudflare AI.** When the free daily allowance is used up, Claude Sonnet 5.5 on the owner's own server answers from 20 keyword results. Embeddings and reranking also need the allowance, so there is no vector search in this mode. If that server is off too, the example questions show answers saved from a test run, and other questions show the best keyword matches. Each case is labelled.

### Flow and routes

```mermaid
sequenceDiagram
    autonumber
    actor U as Browser
    participant W as Shiori Worker
    participant D as D1 and Vectorize
    participant A as Workers AI
    participant K as Kirinuki API (laptop)
    participant C as Claude

    U->>W: POST /api/ask<br/>question and the last two turns
    W->>D: Count the question, check the limits
    alt AI allowance left
        opt Follow-up question
            W->>A: Rewrite it (gpt-oss-20b)
        end
        W->>A: Embed the question (BGE)
        W->>D: Vector search and keyword search
        W->>A: Rerank the merged results
        Note over W: Keep six passages,<br/>refuse here if clearly off topic
        W->>A: Answer from the passages (gpt-oss-20b)
        A-->>W: Text, streamed
    else Allowance used up
        W->>D: Keyword search only, 20 passages
        W->>K: POST /api/relay/chat<br/>through a Cloudflare Tunnel
        K->>C: POST /v1/chat/completions<br/>through 9Router
        C-->>K: Answer
        K-->>W: Answer
    end
    Note over W: Remove citations that match no passage,<br/>ask once more if none are left
    W-->>U: Event stream: sources, delta, done
```

In the backup path, a follow-up question is also rewritten through `/api/relay/chat`, before the search. If the laptop is off too, the Worker sends one `passages` event with the best keyword matches, and the browser shows a saved answer if it has one.

| From → to | Route | Used |
|---|---|---|
| Browser → Shiori | `GET /` | To open the page |
| Browser → Shiori | `POST /api/ask` | For every question |
| Shiori → Kirinuki API | `POST /api/relay/chat` | Backup only |
| Kirinuki API → 9Router | `POST /v1/chat/completions` | Backup only |

Limits per visitor are 8 questions a minute and 30 a day. After 80 questions a day from all visitors together, the backup path is used.

## Test results

The answer keys were written from the source pages. A pass needs the right facts and a citation to a page that contains the evidence.

| | Questions used while tuning | New questions, run once |
|---|---|---|
| Correct and cited | 30 of 30 | 7 of 8 |
| Follow-up questions | 5 of 5 | not tested |
| Refused when not in the documents | 10 of 10 | 4 of 4 |

Search on the 30 tuning questions, counting how often a page with the evidence was found:

| Method | In the top six | First |
|---|---|---|
| Keyword only | 30 | 23 |
| Vector only | 29 | 25 |
| Both, merged | 29 | 26 |
| Both, merged and reranked | 30 | 28 |

The backup (keyword search and Claude Sonnet 5.5) on the same questions:

| | Questions used while tuning | Second set, first run |
|---|---|---|
| Correct and cited | 29 of 30 | 8 of 8 |
| Follow-up questions | 5 of 5 | not tested |
| Refused when not in the documents | 8 of 10 | 4 of 4 |

In both missed refusals, the answer said that the documents give no such number, but it added related facts instead of refusing.

Full outputs are in `eval/`.

### What the tests changed

- Vector search first found only 12 of 30. The cause was not the model: Vectorize indexes in the background, and the test had started before half of the passages were searchable.
- The reranker pushed a short, correct passage out of the top six. The two best merged results now always stay.
- One answer came back without citations, which led to the check in step 5.
- A manual try showed that "What about legal work?" was searched as is. The rewrite prompt was improved, and the case is now in the test set.

## Limits

- The test set is small. Facts are checked by matching key phrases, so a wrong detail elsewhere in an answer can be missed.
- The model does not answer identically every time. A borderline question can be answered once and refused the next time, and each test question is run only once.
- Retrieval is scored by page, which is more lenient than scoring by passage.
- Figures in the PDFs are not read, and text from wide tables can come out in the wrong order.
- The documents are fixed. Visitors cannot upload their own.

## Run it

You need Node 22 or newer, Python 3, `pdftotext` (poppler-utils) and a Cloudflare account. The free plan is enough.

```bash
npm install
npx wrangler login
npx wrangler d1 create shiori                                       # put the id in both wrangler*.jsonc files
npx wrangler vectorize create shiori --dimensions=768 --metric=cosine

npm run ingest                                                      # PDFs -> data/chunks.json and data/seed.sql
npx wrangler d1 execute shiori --remote --file data/seed.sql
npx wrangler dev -c wrangler.index.jsonc --port 8799                # then, in another terminal:
curl localhost:8799/index                                           # embed the passages
npx wrangler vectorize info shiori                                  # wait until the vector count is 296

npm run dev
```

Change or remove `routes` in `wrangler.jsonc` before running `npm run deploy`.

To run the tests, start `npx wrangler dev --port 8798 --var EVAL:1`, then `npm run eval`. Use `SET=heldout npm run eval` for the second set. The `EVAL` variable turns off the usage limits, so never set it on a deployed Worker.

The backup model is optional. It needs `BACKUP_URL` in `wrangler.jsonc` and a secret (`npx wrangler secret put BACKUP_TOKEN`). The other end is the token-protected relay in the [Kirinuki server](https://github.com/kouseki11/kirinuki/blob/main/server/relay.py). Run its tests with `BACKUP=1 SKIP_RETRIEVAL=1 npm run eval`.

## Code

```
scripts/ingest.py     PDF text -> passages with sections and page numbers
scripts/indexer.ts    embeds the passages (runs locally only)
worker/retrieve.ts    vector + keyword search, fusion, reranking
worker/answer.ts      prompt, streaming, citation checks
worker/index.ts       API, limits, refusal logic
src/                  React app
eval/                 questions, runner and saved results
```

Built by [Muhamad Fadhil Daksana](https://github.com/kouseki11), with Claude Code as the coding assistant. This is an independent project and is not endorsed by NIST.
