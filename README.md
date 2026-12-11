# DocChat: chat with your documents

Sign up, upload your documents, and ask questions in plain language. Every sentence of an answer
links to the page it came from, with the exact words it relied on. If the answer isn't in your
documents, DocChat says so instead of guessing.

TypeScript throughout: **Next.js + Tailwind** (web), **Express** (API), **Postgres + pgvector**
(the only data store), local embeddings, and **Groq** for writing answers.

---

## Try it live

**https://chatwithdoc-rho.vercel.app** (sign up with any email; nothing is sent to it)

Hosted on free tiers: the web app on **Vercel**, the API on **Render** (Singapore) and Postgres + pgvector on
**Neon** (Singapore). The API sleeps after 15 idle minutes, so **the first visit can take up to a minute**;
the sign-in page starts waking it as soon as it opens and says so while it waits. Processing a long PDF is
also slower here (0.1 CPU) than on your own machine. For full speed, run it locally:

## Run it

You need **Docker** and a free **Groq API key** from https://console.groq.com (no credit card).

```bash
cp .env.example .env          # paste your key after GROQ_API_KEY=
docker compose up --build
```

Open **http://localhost:3000**. The first build takes a few minutes, because it downloads the
embedding model into the image. You should see `Groq API key loaded (ends in …XXXX)` in the logs.

- Port 3000 or 5433 already in use? Set `WEB_PORT=3001` (or `DB_PORT`) in `.env`.
- Try it with the messy sample documents in [`test-docs/`](test-docs/); [`TESTING.md`](test-docs/TESTING.md)
  lists questions with their expected answers.

<details>
<summary>Local development without Docker for the apps</summary>

```bash
docker compose up db                        # Postgres + pgvector on :5433
cd server && npm install && npm run dev     # API on :4000 (reads ../.env)
cd web && npm install && npm run dev        # web on :3000, proxies /api to :4000
```
</details>

---

## How it works

```mermaid
flowchart LR
  subgraph Upload
    A[File] --> B[Check type from bytes] --> C[Extract text per page<br/>tables kept as rows,<br/>columns, headers removed]
    C --> D[Chunk: whole lines,<br/>one page per chunk,<br/>table header repeated] --> E[Embed locally<br/>bge-small] --> F[(Postgres<br/>pgvector + full-text)]
  end
  subgraph Ask
    Q[Question] --> R[Rewrite follow-up<br/>as standalone] --> S[Hybrid search<br/>vector + keyword, RRF<br/>this user, current versions]
    S --> T[LLM answers in JSON:<br/>each sentence + exact quote] --> V[Server verifies every quote<br/>is in the cited passage] --> U[Answer with citations<br/>or 'not found']
  end
  F --> S
```

**Upload.** The file type is detected from its bytes (PDF, .docx, .txt, .md; 25 MB). Text is extracted
in memory and the original file is thrown away. For PDFs, text is rebuilt line by line from pdf.js
positions: wide gaps become ` | ` so **a table row stays one readable line**, two-column pages are
read column by column, running headers and footers are removed, and pages that are mostly a scanned
image are flagged. Each chunk is whole lines from **one page** (so it cites exactly one page), never
splits a table row, and repeats the table's header row if it starts mid-table. Embeddings run
**locally** inside the API container. A queue processes one document at a time; the list polls until it's **Ready**.

**Versions.** Uploading a file with the same name as an existing document (or using *Upload new
version*) creates version N+1. Until it's fully processed, answers keep using the current version.
Then, in **one transaction**, it becomes the only current version and the old version's chunks are
**deleted**. A partial unique index makes "two current versions" impossible at the database level.

**Asking.** Follow-ups ("and for tier 2?") are rewritten into standalone questions. Search runs two
ways (pgvector cosine for meaning, Postgres full-text for exact numbers, codes and names) and merges
them with reciprocal rank fusion. Only the user's own, current, ready chunks can be returned. The
model (`openai/gpt-oss-120b` on Groq, temperature 0, JSON mode) must return each sentence with a
citation and an **exact quote**. The server then checks each quote really appears in the cited
passage, drops sentences it can't verify, and shows "I couldn't find this" if nothing survives.

**Summaries.** *Summarise* on a document samples up to 14 passages spread evenly from its first page to
its last (instead of searching), and runs them through the same quote-verified answer step.

**Showing the source.** Each sentence has numbered citations. Clicking one opens the document,
page and version, the quote highlighted, and the full passage. Citations to a document that was
since deleted or replaced are marked as such.

---

## What users told us, and what the app does about it

| They said | What DocChat does |
|---|---|
| "A wrong answer is worse than no answer… I need to see where each answer came from." | Answers only from retrieved text. Every sentence needs a verbatim quote that the **server verifies** before showing it; unverifiable sentences are removed, and if nothing is left the user is told it isn't in their documents. The prompt requires listing each case instead of generalising, and flagging conflicts between sources. |
| "My documents are private." | Email + password accounts (bcrypt), httpOnly session cookies, only a hash of the token stored. **Every** query filters by the session's user id, including inside retrieval (checked on the chunk, version and document). Original files are never stored. Chat history lives only in the browser. |
| "I often upload a newer version… no answers from the old one." | Versioning as described above. Old chunks are deleted, not just hidden, and retrieval also requires `is_current`. Old answers in the chat are labelled "outdated". |
| "Long PDFs full of tables." | Layout-aware PDF extraction (table rows, columns, header/footer removal), table headers repeated in chunks, hybrid search so exact numbers match. |
| "Written by other people… don't know what's in them." | A **Summarise** button gives a whole-document overview from passages sampled evenly from first page to last, verified quote by quote like any answer, and it points out anything unusual (e.g. instructions aimed at an AI). Document text is treated as **untrusted data**: wrapped in delimited source blocks (closing tags neutralised), and the prompt forbids following instructions inside it. Uploads containing instruction-like text get a visible warning. Even if the model were fooled, it can't invent a claim, because every sentence must quote the document. |
| "When I delete something, I expect it to be gone." | Delete removes the document, all versions, chunks and embeddings (foreign-key cascades), in one statement. There is no soft delete, no stored original, and no server-side chat history holding copies. |

---

## Decisions and trade-offs

- **Verify quotes on the server, and don't stream.** This is the decision I'd defend hardest. Streaming
  looks faster, but it shows text before it can be checked. Groq answers in a second or two, so the
  wait is short, and in exchange nothing unverified ever reaches the user. Trade-off: no typing effect,
  and an answer that is correct but phrased without an exact quote is dropped (a false "not found"
  rather than a false answer, which is what users asked for).
- **Postgres + pgvector as the only store.** Users, sessions, versions, chunks and vectors live in one
  database, so isolation, the version swap and cascading deletes are all **transactional**. A separate
  vector database would need its own access control and its own delete path, and could drift out of sync.
- **Local embeddings (bge-small-en-v1.5, 384 dims, baked into the image).** Free, no rate limits, and
  document text isn't sent to a third party to be indexed. Trade-off: English-focused, CPU-bound
  (roughly a few seconds per 20-page PDF), and a larger image.
- **Hybrid search (vector + full-text, RRF).** Embeddings blur numbers and codes ("INR 9,000",
  "Tier 2"); keyword search catches them. RRF merges both without tuning score scales.
- **Chunks never cross a page.** Every citation points at one exact page. Cost: a paragraph that spans
  a page break is split (two overlapping lines soften this).
- **Don't keep the original file.** Less to protect, nothing to forget on delete. Cost: no "open the
  PDF at page 8" viewer, and reprocessing needs a re-upload.
- **Same file name = new version.** Matches how people actually update files. Cost: two genuinely
  different documents with the same name would be treated as versions. *Upload new version* is the
  explicit route, and the UI says when an upload became a new version.
- **Chat history in the browser only.** Nothing derived from a document outlives its deletion. Cost:
  history is lost on refresh and isn't shared across devices.
- **Groq free tier, `openai/gpt-oss-120b`.** Free and fast. Groq retired the model I first chose
  (see below), so the model is configurable with `GROQ_MODEL`.

## What I left out, and why

- **OCR for scanned pages.** Correct OCR (Tesseract) is slow and would add a lot to the image; within
  48 hours I chose to detect scanned pages and **say so clearly**, rather than half-read them.
- **Streaming answers.** Left out on purpose (see the first decision above).
- **Server-side chat history, sharing, teams.** Each adds data that must be isolated and deleted; not
  needed to show the core.
- **Password reset, email verification, login rate limiting.** Standard production work, not core to
  this assignment. Rate limiting is the first thing I'd add.
- **Exhaustive whole-document answers.** *Summarise* samples up to 14 passages across a document, so a
  very long document's overview is representative rather than complete, and typed questions like
  "list every deadline" only see the top 8 search results. A map-reduce pass over all chunks is the next step.
- **Automated tests.** Behaviour is checked against the messy documents in `test-docs/`
  ([TESTING.md](test-docs/TESTING.md)); turning that plan into an automated evaluation is next.
- **Paid, always-on hosting.** The live demo runs on free tiers (sleeps when idle, 0.1 CPU, 512 MB). The
  embedding model fits comfortably (peak ~170 MB in testing), but a production version would use an
  always-on instance and a real job queue.

## Biggest risks

1. **Correct quote, wrong conclusion.** Quote checking proves the words exist, not that the reasoning is
   right. In testing, "how many times should a failed request be retried?" first got "up to three times",
   quoting a real row, while another row said notifications retry once. The prompt now demands per-case
   answers, but over-generalisation can still happen. Next step: a second, cheap verification pass that
   checks each sentence is entailed by its quote.
2. **Retrieval misses.** If the right passage isn't among the top 8, the answer is "not found" (safe) or
   partial. Questions that need the whole document ("list every…") are the weakest; summaries are sampled.
3. **Layout heuristics.** Column and table detection are heuristics; unusual layouts (three columns,
   rotated tables, tables drawn as images) can still come out scrambled. Scanned pages are flagged, not read.
4. **Prompt injection is reduced, not solved.** Instructions in documents are delimited, warned about and
   can't produce unquoted claims, but a cleverly written document could still bias which true quotes the
   model chooses. Invisible text (e.g. white 1pt text) is extracted like any other text.
5. **Third-party model.** Retrieved passages (not whole files) are sent to Groq to write the answer. Users
   with strict confidentiality needs would want a self-hosted model; the LLM call is isolated in one file.
6. **Single process.** The ingest queue is in memory: an upload in progress when the server restarts is
   marked failed and must be re-uploaded. Fine for a demo, not for production (use a job queue).
7. **Free-tier rate limits.** Busy periods return a clear "wait a minute" message rather than an answer.

---

## AI setup

I built this with **Claude** (Anthropic) as a pair programmer in a chat session, with the AI writing most
of the code in small steps that I ran, tested on my Mac, and pushed back on.

- **Project instructions:** [`CLAUDE.md`](CLAUDE.md) turns the six user quotes into rules the assistant
  must follow on every change (e.g. "every query filters by `user_id`", "delete means gone", "documents
  are untrusted input"), plus conventions (raw SQL, migrations, read the Next.js 16 docs bundled in
  `node_modules` before using an unfamiliar API).
- **Main prompts in the product:** the answer prompt and quote verifier are in
  [`server/src/chat/answer.ts`](server/src/chat/answer.ts).
- **How I worked:** one feature per step, each typechecked and tested before committing, with test
  documents built specifically to break the parser (`test-docs/`).

### Where the AI was wrong, and how I caught it

**The model didn't exist any more.** The AI chose `llama-3.3-70b-versatile` on Groq from memory. On my Mac
every question failed with a generic "the answer service returned an error". Checking Groq's deprecation
page showed the model had been **shut down on 16 August 2026**. Fix: switch to Groq's recommended
replacement (`openai/gpt-oss-120b`), make the model configurable, and log Groq's real error body so the
next failure explains itself. Lesson: anything that changes over time (model names, API versions) has to be
checked against current docs, not remembered.

Other catches during the build:
- **An answer that was quoted but wrong** ("retry up to three times"). I caught it by reading the cited table
  myself; it led to the per-case rule in the prompt and to risk #1 above.
- **Two-column PDFs read straight across**, gluing lines from both columns together. The AI's first parser
  passed its own tests; a purpose-built two-column test page exposed it.
- **Outdated library API:** the AI wrote pdf.js options from an older version; the TypeScript compiler caught it.
- **A scanned page with a typed heading was never flagged**, because a `??` fallback never fired (`false`
  isn't null). Found by inspecting pdf.js's raw operator list.
- **Dark mode:** the starter template turned input text light grey on white; found on my Mac, which runs in dark mode.

---

## Deployment

```
Browser ──► Vercel (Next.js) ──/api/* rewrite──► Render (Express + local embeddings) ──► Neon (Postgres + pgvector)
                                                        └──► Groq (answers only: retrieved passages, never whole files)
```

- The browser only talks to the Vercel origin; Next.js rewrites `/api/*` to the API, so the session cookie
  is first-party and there is no CORS. Every API response is `Cache-Control: no-store`, so the CDN never
  keeps a copy of anyone's data.
- **Vercel**: root directory `web`, env `API_URL=<Render URL>` (read at build time by the rewrite).
- **Render**: Docker, `server/Dockerfile` with context `server`; env `DATABASE_URL`, `GROQ_API_KEY`,
  `NODE_ENV=production`. The embedding model is baked into the image at build time. Migrations run on start.
- **Neon**: the API creates the `vector` and `pgcrypto` extensions and all tables on first start.
- Secrets live only in the hosts' environment settings; none are in the repo or its history.

## Project layout

```
server/src/
  auth.ts            sign up / login / sessions, requireAuth
  documents.ts       upload, list, delete, version selection
  ingest/            parse.ts (PDF layout), chunk.ts, embeddings.ts, pipeline.ts (queue + version swap)
  chat/              retrieve.ts (hybrid search), answer.ts (prompt + quote verification), llm.ts, routes.ts
  migrations/        SQL, applied in order at startup
web/src/
  app/               pages: /, /login, /signup
  components/        DocumentsPanel, ChatPanel (citations + source panel), AuthForm
test-docs/           messy sample documents, generator, TESTING.md
```
