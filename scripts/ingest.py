#!/usr/bin/env python3
"""PDFs in data/pdf -> data/chunks.json + data/seed.sql (needs `pdftotext` from poppler-utils).

Chunks follow the document structure: a new numbered section or framework control
("GOVERN 1.5: ...") always starts a new chunk. Long sections are split on sentence ends with a
small overlap. Every chunk keeps its PDF page range, so answers can cite the exact page.
"""
import json
import re
import subprocess
import unicodedata
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DOCS = [
    {"id": "rmf", "file": "NIST.AI.100-1.pdf", "title": "AI Risk Management Framework (AI RMF 1.0)",
     "short": "NIST AI 100-1", "url": "https://nvlpubs.nist.gov/nistpubs/ai/NIST.AI.100-1.pdf",
     "pages": (6, 48)},   # skip cover and table of contents
    {"id": "genai", "file": "NIST.AI.600-1.pdf", "title": "Generative AI Profile",
     "short": "NIST AI 600-1", "url": "https://nvlpubs.nist.gov/nistpubs/ai/NIST.AI.600-1.pdf",
     "pages": (4, 57)},   # skip front matter; the reference list starts after this
]
MAX_WORDS, MIN_WORDS, OVERLAP_WORDS = 200, 25, 35
NOISE = re.compile(r"^(NIST AI 100-1|AI RMF 1\.0|Page \d+|\d{1,2}|Action ID|Suggested Action|GAI Risks|"
                   r"Continued on next page|Categories|Subcategories|Table \d: .*\(Continued\))$")
# Section numbers from each table of contents; a heading must match its number to count.
TOC = {
    "rmf": {"1": "Framing Risk", "1.1": "Understanding and Addressing Risks", "1.2": "Challenges for AI Risk",
            "1.2.1": "Risk Measurement", "1.2.2": "Risk Tolerance", "1.2.3": "Risk Prioritization",
            "1.2.4": "Organizational Integration", "2": "Audience", "3": "AI Risks and Trustworthiness",
            "3.1": "Valid and Reliable", "3.2": "Safe", "3.3": "Secure and Resilient",
            "3.4": "Accountable and Transparent", "3.5": "Explainable and Interpretable", "3.6": "Privacy-Enhanced",
            "3.7": "Fair –", "4": "Effectiveness of the AI RMF", "5": "AI RMF Core", "5.1": "Govern", "5.2": "Map",
            "5.3": "Measure", "5.4": "Manage", "6": "AI RMF Profiles"},
    "genai": {"1": "Introduction", "2": "Overview of Risks", "3": "Suggested Actions to Manage",
              **{f"2.{n}": t for n, t in enumerate(
                  ["CBRN Information", "Confabulation", "Dangerous, Violent", "Data Privacy", "Environmental Impacts",
                   "Harmful Bias", "Human-AI Configuration", "Information Integrity", "Information Security",
                   "Intellectual Property", "Obscene, Degrading", "Value Chain"], 1)},
              **{f"A.1.{n}": t for n, t in enumerate(
                  ["Overview", "Organizational Governance", "Third-Party", "Pre-Deployment Testing",
                   "Structured Public", "Content Provenance", "Enhancing Content", "Incident Disclosure"], 1)}},
}
NUMBER = re.compile(r"^((?:A\.)?\d{1,2}(?:\.\d{1,2})*)\.?(?:\s+(.+))?$")
APPENDIX = re.compile(r"^(Appendix [A-D])\s*[.:]\s*(.{0,90})$")
CONTROL = re.compile(r"^((?:GOVERN|MAP|MEASURE|MANAGE) \d+(?:\.\d+)?):")


def page_text(pdf: Path, page: int) -> str:
    out = subprocess.run(["pdftotext", "-f", str(page), "-l", str(page), str(pdf), "-"],
                         capture_output=True, text=True, check=True).stdout
    text = unicodedata.normalize("NFKC", out).replace("\f", "\n")
    text = re.sub(r"Page \d+\s*$", "", text.rstrip())          # footer glued to the last line
    return re.sub(r"\b(GOVERN|MAP|MEASURE|MANAGE) +(?=[,.])", r"\1", text)


def blocks(doc: dict):
    """Yield (page, section, control, text) runs of text under one heading."""
    toc = TOC[doc["id"]]
    section, control, buf, pending = "", "", [], ""
    for page in range(doc["pages"][0], doc["pages"][1] + 1):
        for raw in page_text(ROOT / "data/pdf" / doc["file"], page).splitlines():
            line = raw.strip()
            num = NUMBER.match(line)
            if num and not num[2] and num[1] in toc:
                pending = num[1]  # number on its own line; the title follows, maybe after a running header
                continue
            if not line or NOISE.match(line):
                continue
            heading = ""
            if num and num[2] and num[1] in toc and num[2].startswith(toc[num[1]]) and ":" not in num[2]:
                heading = f"{num[1]} {num[2]}"
            elif pending in toc and (line == toc[pending] or
                                     (len(toc[pending]) > 5 and line.startswith(toc[pending]) and len(line) < 90)):
                heading = f"{pending} {line}"
            elif pending.startswith("Appendix"):
                heading = f"{pending} {line}"
            elif (app := APPENDIX.match(line)):
                if not app[2]:
                    pending = app[1]
                    continue
                heading = f"{app[1]} {app[2]}"
            if heading:
                pending = ""
            ctl = CONTROL.match(line)
            if heading or ctl:
                if buf:
                    yield section, control, buf
                buf = []
                if heading:
                    section, control = heading, ""
                    continue
                control = ctl[1]
            buf.append((page, line))
    if buf:
        yield section, control, buf


def sentences(buf):
    """Join wrapped lines and split into (page, sentence)."""
    out, cur, page = [], "", buf[0][0]
    for p, line in buf:
        if line.startswith("•") and cur:
            out.append((page, cur))
            cur = ""
        if not cur:
            page = p
        if re.search(r"[a-z]-$", cur) and line[:1].islower():
            cur = cur[:-1] + line  # word hyphenated across lines
        else:
            cur = f"{cur} {line}".strip()
        parts = re.split(r"(?<=[.;:?!])\s+(?=[A-Z•(“\"])", cur)
        for part in parts[:-1]:
            out.append((page, part))
            page = p
        cur = parts[-1]
    if cur:
        out.append((page, cur))
    return out


def build():
    chunks = []
    for doc in DOCS:
        n = 0

        def emit(section, control, sents):
            nonlocal n
            text = " ".join(s for _, s in sents)
            if len(text.split()) < (6 if control else MIN_WORDS):
                return
            n += 1
            chunks.append({"id": f"{doc['id']}-{n:03d}", "doc": doc["id"], "section": section, "control": control,
                           "page_start": sents[0][0], "page_end": sents[-1][0], "text": text})

        for section, control, buf in blocks(doc):
            cur, words = [], 0
            for page, s in sentences(buf):
                w = len(s.split())
                if cur and words + w > MAX_WORDS:
                    emit(section, control, cur)
                    keep, kw = [], 0
                    for item in reversed(cur):
                        kw += len(item[1].split())
                        if kw > OVERLAP_WORDS:
                            break
                        keep.insert(0, item)
                    cur, words = keep, sum(len(x[1].split()) for x in keep)
                cur.append((page, s))
                words += w
            if cur:
                emit(section, control, cur)
    return chunks


def q(v):
    return str(v) if isinstance(v, int) else "'" + v.replace("'", "''") + "'"


def main():
    chunks = build()
    (ROOT / "data/chunks.json").write_text(json.dumps(chunks, ensure_ascii=False, indent=1))
    sql = ["DROP TABLE IF EXISTS chunks;", "DROP TABLE IF EXISTS chunks_fts;", "DROP TABLE IF EXISTS docs;",
           "CREATE TABLE docs (id TEXT PRIMARY KEY, title TEXT, short TEXT, url TEXT);",
           "CREATE TABLE chunks (id TEXT PRIMARY KEY, doc TEXT, section TEXT, control TEXT, page_start INT, page_end INT, text TEXT);",
           "CREATE VIRTUAL TABLE chunks_fts USING fts5(id UNINDEXED, heading, text, tokenize='porter unicode61');",
           "CREATE TABLE IF NOT EXISTS usage (day TEXT, key TEXT, questions INT NOT NULL, PRIMARY KEY (day, key));"]
    for d in DOCS:
        sql.append(f"INSERT INTO docs VALUES ({q(d['id'])},{q(d['title'])},{q(d['short'])},{q(d['url'])});")
    for c in chunks:
        sql.append("INSERT INTO chunks VALUES (" + ",".join(q(c[k]) for k in
                   ("id", "doc", "section", "control", "page_start", "page_end", "text")) + ");")
        sql.append(f"INSERT INTO chunks_fts VALUES ({q(c['id'])},{q((c['section'] + ' ' + c['control']).strip())},{q(c['text'])});")
    (ROOT / "data/seed.sql").write_text("\n".join(sql) + "\n")
    lens = sorted(len(c["text"].split()) for c in chunks)
    print(f"{len(chunks)} chunks; words min/median/max = {lens[0]}/{lens[len(lens)//2]}/{lens[-1]}")


if __name__ == "__main__":
    main()
