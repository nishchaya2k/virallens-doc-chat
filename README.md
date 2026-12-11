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
the sign-in page starts waking it as soon as it opens and says so while it waits, and an open tab pings it
every 10 minutes so it doesn't sleep mid-session. Processing a long PDF is also slower here (0.1 CPU) than
on your own machine. For full speed, run it locally:

## Run it

You need **Docker** and a free **Groq API key** from https://console.groq.com (no credit card).

```bash
cp .env.example .env          # paste your key after GROQ_API_KEY=
docker compose up --build
```

Open **http://localhost:3000**. The first build takes a few minutes, because it downloads the
embedding model into the image. Database tables are created automatically on start. You should see
`Groq API key loaded (ends in …XXXX)` in the logs; if you see `GROQ_API_KEY is not set`, `.env` wasn't
read (it must be a plain-text file next to `docker-compose.yml`; rich-text editors can break it).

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

**Upload.** The file type is detected from its bytes, not the browser's MIME type (PDF, .docx, .txt, .md;
25 MB, 1,000 pages). Text is extracted in memory and the original file is thrown away. For PDFs, text is
rebuilt line by line from pdf.js positions: wide gaps become ` | ` so **a table row stays one readable
line**, two-column pages are read column by column, and lines repeated on at least half the pages (running
headers and footers) are kept only once. A page with almost no text, or a large image and little text, is
flagged as unsearchable (probably scanned); a file with no text at all fails with that reason. Each chunk is
whole lines (~1,000 characters, 2-line overlap) from **one page**, so it cites exactly one page; it never
splits a table row and repeats the table's header row if it starts mid-table. Word and text files have no
pages, so they are cited by section. Embeddings run **locally** inside the API container. A queue processes
one document at a time; the list polls until it's **Ready** or **Failed** with a reason.

**Versions.** Uploading a file whose name matches an existing document (ignoring case and extension), or
using **New version** on its card, creates version N+1. An upload identical to the current version
(same SHA-256) is rejected, and so is a new upload while another version is still processing. Until the
new version is fully processed, answers keep using the current one; if it fails, the current one stays.
Then, in **one transaction**, it becomes the only current version and the old version's chunks and
embeddings are **deleted** (only its record stays: version number, file name, size, hash). A partial
unique index makes "two current versions" impossible at the database level, and a row lock stops an older
upload that finishes late from replacing a newer one.

**Asking.** Follow-ups ("and for tier 2?", "are you sure?") are rewritten into standalone questions using
the last few turns, which the browser sends with each question. Search runs two ways (pgvector cosine for
meaning, Postgres full-text for exact numbers, codes and names, 30 candidates each) and merges them with
reciprocal rank fusion into the top 8 passages. Only the user's own, current, ready chunks can be returned.
The model (`openai/gpt-oss-120b` on Groq, temperature 0, JSON mode) must return each sentence with a
citation and a **quote copied from that source**. The server then checks each quote against the cited
passage: an exact match after normalising whitespace, quote marks and table separators, or at least 85% of
the quote's words appearing in order (so a dropped "the" passes, an invented phrase doesn't). Citations to
unknown sources are discarded, sentences left without a verified citation are dropped, and if nothing
survives the user gets "I couldn't find an answer to this in your documents."

**Summaries.** *Summarise* on a document samples up to 14 passages spread evenly from its first page to
its last (instead of searching), and runs them through the same quote-verified answer step.

**Showing the source.** Each sentence has numbered citations. Clicking one opens the document,
page and version, the quote highlighted, and the full passage. Citations to a document that was
since deleted or replaced are marked as such.

**Data model and migrations.** `users`, `sessions`, `documents` (what the user thinks of as one document),
`document_versions` (one row per upload) and `chunks` (text, page, 384-dimension embedding, generated
full-text vector). Every document, version and chunk row carries its owner's `user_id`, and every child row
references its parent with `ON DELETE CASCADE`. SQL migrations in `server/src/migrations/` run in name order
when the API starts, each in a transaction, tracked in `schema_migrations`; the first one creates the
`vector` and `pgcrypto` extensions.

---

## What users told us, and what the app does about it

| They said | What DocChat does |
|---|---|
| "A wrong answer is worse than no answer… I need to see where each answer came from." | Answers only from retrieved text. Every sentence needs a quote that the **server verifies** against the cited passage before showing it; unverifiable sentences are removed, and if nothing is left the user is told it isn't in their documents. The prompt requires listing each case instead of generalising, and flagging conflicts between sources. |
| "My documents are private." | Email + password accounts (bcrypt), httpOnly session cookies, only a hash of the token stored. **Every** query filters by the session's user id, including inside retrieval (checked on the chunk, version and document). Original files are never stored. Chat history is kept only in the browser: it is sent with each question for follow-ups and never stored on the server. |
| "I often upload a newer version… no answers from the old one." | Versioning as described above. Old chunks are deleted, not just hidden, and retrieval also requires `is_current`. Old answers in the chat are labelled "outdated". |
| "Long PDFs full of tables." | Layout-aware PDF extraction (table rows, columns, header/footer removal), table headers repeated in chunks, hybrid search so exact numbers match. |
| "Written by other people… don't know what's in them." | A **Summarise** button gives a whole-document overview from passages sampled evenly from first page to last, verified quote by quote like any answer, and it is asked to point out anything unusual (e.g. instructions aimed at an AI). Document text is treated as **untrusted data**: wrapped in delimited source blocks (closing tags neutralised), and the prompt forbids following instructions inside it. Uploads containing instruction-like text get a visible warning. Quote verification also means the model can't state anything that isn't written in the documents, though injected text is itself written there, which is why the warning exists. |
| "When I delete something, I expect it to be gone." | Delete removes the document, all versions, chunks and embeddings (foreign-key cascades), in one statement. If it's deleted while still processing, the job's writes fail and nothing is indexed. There is no soft delete, no stored original, and no server-side chat history holding copies. (The hosted database keeps a short restore window; see risks.) |

### Security notes

- **Sessions:** a random 32-byte token in an httpOnly, `SameSite=Lax` cookie (`Secure` in production),
  stored server-side only as a SHA-256 hash, valid 7 days, deleted on sign-out. Passwords: bcrypt cost 12,
  minimum 8 characters. Sign-in returns the same message for unknown email and wrong password.
- **Isolation:** enforced in every SQL query (`WHERE … AND user_id = $session_user`), with ids from the client
  only ever used together with the session's user id.
- **No state carried between users:** sign-in, sign-out and session expiry do a full page load, because
  Next.js otherwise keeps visited pages' state alive across client-side navigations, which would show the
  previous user's chat to the next person signing in on the same tab.
- **Same-origin API:** the browser calls `/api/*` on the web origin, which proxies to Express, so there is no
  CORS configuration to get wrong. Every API response is `Cache-Control: no-store`.
- **Uploads:** type checked from file bytes, 25 MB limit, kept in memory only; pdf.js runs with XFA forms off.
  At most 3 documents waiting per user and about 75 MB waiting in total, so a burst of uploads can't exhaust
  the server's memory.
- **Rate limits (in memory):** 10 sign-in attempts per email per 15 minutes; 10 questions or summaries per
  user per minute and 20 per minute across all users, which protects the shared Groq quota on the demo.
- **Logs:** the app's own log lines contain no document text, titles or questions; a chat request logs only
  counts and page numbers.

---

## Decisions and trade-offs

- **Verify quotes on the server, and don't stream.** This is the decision I'd defend hardest. Streaming
  looks faster, but it shows text before it can be checked. Groq is fast, so the wait is a few seconds,
  and in exchange nothing unverified ever reaches the user. Trade-off: no typing effect,
  and an answer that is correct but phrased without a matching quote is dropped (a false "not found"
  rather than a false answer, which is what users asked for).
- **Postgres + pgvector as the only store.** Users, sessions, versions, chunks and vectors live in one
  database, so isolation, the version swap and cascading deletes are all **transactional**. A separate
  vector database would need its own access control and its own delete path, and could drift out of sync.
- **Local embeddings (bge-small-en-v1.5, 384 dims, baked into the image).** Free, no rate limits, and
  document text isn't sent to a third party to be indexed. Trade-off: English-focused, CPU-bound (slow on
  the free host's 0.1 CPU), and a larger image.
- **Hybrid search (vector + full-text, RRF).** Embeddings blur numbers and codes ("INR 9,000",
  "Tier 2"); keyword search catches them. RRF merges both without tuning score scales.
- **Chunks never cross a page.** Every citation points at one exact page. Cost: a paragraph that spans
  a page break is split (two overlapping lines soften this).
- **Don't keep the original file.** Less to protect, nothing to forget on delete. Cost: no "open the
  PDF at page 8" viewer, and reprocessing needs a re-upload.
- **Same file name = new version.** Matches how people actually update files. Cost: two genuinely
  different documents with the same name would be treated as versions. **New version** on a card is the
  explicit route, and the UI says when an upload became a new version.
- **Chat history in the browser only.** Nothing derived from a document outlives its deletion on the server.
  Cost: history is lost on refresh and isn't shared across devices.
- **Groq free tier, `openai/gpt-oss-120b`.** Free and fast. Groq retired the model I first chose
  (see below), so the model is configurable with `GROQ_MODEL`.

## What I left out, and why

- **OCR for scanned pages.** Correct OCR (Tesseract) is slow and would add a lot to the image; within
  48 hours I chose to detect scanned pages and **say so clearly**, rather than half-read them.
- **Streaming answers.** Left out on purpose (see the first decision above).
- **Server-side chat history, sharing, teams.** Each adds data that must be isolated and deleted; not
  needed to show the core.
- **Password reset, email verification, sign-up and IP-based limits.** Standard production work, not core to
  this assignment. The demo has basic in-memory rate limits (see Security notes); a production version would
  keep them in a shared store and add per-IP limits.
- **Database row-level security.** Isolation is enforced in the application's queries; Postgres RLS would be
  a second, independent layer.
- **Exhaustive whole-document answers.** *Summarise* samples up to 14 passages across a document, so a
  very long document's overview is representative rather than complete, and typed questions like
  "list every deadline" only see the top 8 search results. A map-reduce pass over all chunks is the next step.
- **Automated tests.** Behaviour is checked by hand against the messy documents in `test-docs/` (see Testing);
  turning that plan into an automated evaluation is next.
- **Paid, always-on hosting.** The live demo runs on free tiers (sleeps when idle, 0.1 CPU, 512 MB). The
  embedding model fits comfortably (peak ~170 MB observed), but a production version would use an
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
4. **Prompt injection is reduced, not solved.** Instructions in documents are delimited and warned about, and
   the model can only state what it can quote, but injected text is itself quotable, and a cleverly written
   document could bias which true quotes the model chooses. Invisible text (e.g. white 1pt text) is
   extracted like any other text, so it is searchable and quotable too.
5. **Third-party model.** Retrieved passages (not whole files) and recent chat turns are sent to Groq to
   write the answer. Users with strict confidentiality needs would want a self-hosted model; the LLM call is
   isolated in one file (`server/src/chat/llm.ts`).
6. **"Gone" has a short tail on the hosted demo.** Deleted rows are removed immediately, but Neon keeps a
   point-in-time restore window (6 hours on this project), as most managed databases do with backups.
7. **Isolation lives in application code.** Every query filters by user, but there is no database-level RLS
   behind it, so a future query that forgets the filter would not be caught by the database. Separately,
   sign-up says when an email already has an account, which reveals who has signed up.
8. **Single process.** The ingest queue and rate-limit counters are in memory: an upload in progress when the
   server restarts is marked failed and must be re-uploaded, and PDF parsing runs on the API's main thread, so a
   very heavy PDF slows other requests while it is parsed. Fine for a demo, not for production (use a job queue
   and worker processes).
9. **Free-tier rate limits.** When Groq rate-limits, the user gets a clear "wait a minute" message rather
   than an answer.

---

## Testing

- **Messy documents built to break it:** [`test-docs/`](test-docs/) has a 23-page handbook (running headers,
  wrapped table cells, a table spanning pages, a two-column page, a scanned page), a newer version of it, a
  contract with a visible and an invisible prompt injection, an FAQ that contradicts the handbook, a fully
  scanned invoice and plain-text notes. [`TESTING.md`](test-docs/TESTING.md) lists the questions and expected
  answers for citations, refusals, conflicts, injection, versions, privacy between two accounts and delete.
  Regenerate the files with `python3 test-docs/generate.py` (needs `reportlab` and `pillow`).
- **What was run:** that plan by hand on a local Docker setup, plus uploads and questions on the live
  deployment; the parser and chunker against
  every test document; API calls for isolation (a second account can't list, upload into or delete the
  first account's documents) and for the version swap and cascade delete; `tsc` and ESLint on every commit.
- **Without the model or Groq:** setting `EMBEDDINGS=hash` replaces the embedding model with a deterministic
  stand-in, and `GROQ_BASE_URL` can point at a mock server; both are for testing only.
- **Not done:** an automated test suite or answer-quality evaluation (see "What I left out").

---

## AI setup

I built this with **Claude** (Anthropic) as a pair programmer in a chat session, with the AI writing most
of the code in small steps that I ran, tested on my Mac, and pushed back on.

- **Project instructions:** [`CLAUDE.md`](CLAUDE.md) turns the six user quotes into rules the assistant
  must follow on every change (e.g. "every query filters by `user_id`", "delete means gone", "documents
  are untrusted input"), plus conventions (raw SQL, migrations, read the Next.js 16 docs bundled in
  `node_modules` before using an unfamiliar API).
- **Main prompts in the product:** the answer prompt, the quote verifier and the follow-up rewrite prompt are
  in [`server/src/chat/answer.ts`](server/src/chat/answer.ts); the summary instruction is in
  [`server/src/chat/routes.ts`](server/src/chat/routes.ts).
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
- **Neon**: direct (non-pooled) connection with `sslmode=require`; the API creates the `vector` and
  `pgcrypto` extensions and all tables on first start.
- Both hosts redeploy automatically on every push to `main`.
- Secrets live only in the hosts' environment settings; none are in the repo or its history.

## Project layout

```
server/src/
  index.ts           Express app, no-store header, error handler, runs migrations on start
  rateLimit.ts       in-memory limits for sign-in and for Groq-backed requests
  auth.ts            sign up / login / sessions, requireAuth
  documents.ts       upload, list, delete, version selection
  ingest/            parse.ts (file type, PDF layout), chunk.ts, embeddings.ts, pipeline.ts (queue + version swap)
  chat/              retrieve.ts (hybrid search, summary sampling), answer.ts (prompts + quote verification),
                     llm.ts (Groq client), routes.ts (chat and summary endpoints)
  migrations/        SQL, applied in order at startup
web/src/
  app/               pages: /, /login, /signup
  components/        DocumentsPanel (upload, versions, delete), ChatPanel (citations + source panel), AuthForm
  lib/api.ts         same-origin API client, upload progress, server wake-up
test-docs/           messy sample documents, generator, TESTING.md
```
