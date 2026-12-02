import savedFile from "./saved.json";

export type Source = {
  id: string;
  doc: string;
  doc_short: string;
  url: string;
  section: string;
  page_start: number;
  page_end: number;
  text: string;
  vector_rank: number | null;
  keyword_rank: number | null;
  score: number;
};

export type Turn = {
  question: string;
  status: "searching" | "writing" | "done" | "error";
  text: string;
  found?: boolean;
  cited: number[];
  sources: Source[];
  query?: string;
  model?: string | null;
  ms?: { rewrite: number; search: number; answer: number };
  error?: string;
  /** Written by the backup model, with keyword search only. */
  backup?: boolean;
  /** No AI allowance left: the sources are the best keyword matches and there is no written answer. */
  passagesOnly?: boolean;
  /** Date of the test run this saved answer comes from. */
  saved?: string;
};

type Saved = { date: string; answers: Record<string, Pick<Turn, "text" | "found" | "cited" | "sources">> };
const saved = savedFile as unknown as Saved;

/** POST the question and report the turn as it fills in. */
export async function ask(question: string, previous: Turn[], onChange: (t: Turn) => void): Promise<void> {
  let turn: Turn = { question, status: "searching", text: "", cited: [], sources: [] };
  const update = (p: Partial<Turn>) => onChange((turn = { ...turn, ...p }));
  const history = previous
    .filter((t) => t.status === "done" && t.found)
    .slice(-2)
    .flatMap((t) => [
      { role: "user", content: t.question },
      { role: "assistant", content: t.text },
    ]);
  try {
    const res = await fetch("/api/ask", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ question, history }) });
    if (!res.ok || !res.body) {
      const e = (await res.json().catch(() => null)) as { error?: string } | null;
      return update({ status: "error", error: e?.error ?? "Something went wrong. Please try again." });
    }
    const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
    let buf = "";
    for (;;) {
      const { value, done } = await reader.read();
      buf += value ?? "";
      const blocks = buf.split("\n\n");
      buf = blocks.pop()!;
      for (const b of blocks) {
        const event = b.match(/^event: (.+)$/m)?.[1];
        const data = JSON.parse(b.match(/^data: (.+)$/m)?.[1] ?? "null");
        if (event === "sources") update({ status: "writing", text: "", sources: data.sources, query: data.query }); // text restarts if the backup model takes over
        else if (event === "delta") update({ text: turn.text + data });
        else if (event === "done") update({ ...data, status: "done" });
        else if (event === "passages") {
          const old = previous.length ? undefined : saved.answers[question];
          if (old) update({ ...old, status: "done", saved: saved.date });
          else update({ status: "done", found: false, text: "", cited: [], sources: data.sources, passagesOnly: true });
        } else if (event === "error") update({ status: "error", error: data });
      }
      if (done) break;
    }
    if (turn.status !== "done" && turn.status !== "error") update({ status: "error", error: "The connection was interrupted. Please try again." });
  } catch {
    update({ status: "error", error: "Could not reach the server. Check your connection and try again." });
  }
}
