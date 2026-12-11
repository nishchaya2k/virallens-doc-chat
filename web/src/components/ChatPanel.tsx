"use client";

import {
  useEffect,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
  type RefObject,
} from "react";
import { MessageSquareText, SearchX, SendHorizontal, TriangleAlert, X } from "lucide-react";
import { api } from "@/lib/api";
import type { DocumentRow } from "@/lib/types";

type Source = {
  id: string;
  documentId: string;
  title: string;
  version: number;
  page: number;
  paginated: boolean;
  content: string;
};
type Citation = { source: string; quote: string };
type ChatResponse =
  | {
      status: "answered";
      sentences: { text: string; citations: Citation[] }[];
      missing: string;
      conflict: string;
      dropped: number;
      sources: Source[];
    }
  | { status: "not_found"; missing: string; dropped: number; sources: Source[] }
  | { status: "no_documents"; sources: Source[] };

type Turn =
  | { role: "user"; text: string }
  | { role: "assistant"; response: ChatResponse }
  | { role: "error"; text: string };

/** Plain text of an assistant turn, sent back as history so follow-up questions make sense. */
function turnText(t: Turn): string {
  if (t.role === "user" || t.role === "error") return t.text;
  const r = t.response;
  if (r.status === "answered") return r.sentences.map((s) => s.text).join(" ");
  return "I couldn't find that in the documents.";
}

export type ChatControl = { summarise: (doc: DocumentRow) => void };

export function ChatPanel({
  documents,
  controlRef,
}: {
  documents: DocumentRow[];
  controlRef?: RefObject<ChatControl | null>;
}) {
  const [turns, setTurns] = useState<Turn[]>([]);
  const [busy, setBusy] = useState(false);
  const [scope, setScope] = useState<string>("all");
  const [open, setOpen] = useState<{ source: Source; quotes: string[] } | null>(
    null,
  );
  const bottom = useRef<HTMLDivElement>(null);

  const ready = documents.filter((d) => d.current_version);
  const processing = documents.some((d) => d.latest_status === "processing");
  // If the scoped document disappears (deleted), the select falls back to searching everything.
  const effectiveScope =
    scope !== "all" && ready.some((d) => d.id === scope) ? scope : "all";

  useEffect(() => {
    bottom.current?.scrollIntoView({ behavior: "smooth" });
  }, [turns, busy]);

  async function summarise(doc: DocumentRow) {
    if (busy) return;
    setTurns((t) => [...t, { role: "user", text: `Summarise "${doc.title}"` }]);
    setBusy(true);
    try {
      const response = await api<ChatResponse>("/chat/summary", {
        method: "POST",
        body: JSON.stringify({ documentId: doc.id }),
      });
      setTurns((t) => [...t, { role: "assistant", response }]);
    } catch (err) {
      setTurns((t) => [...t, { role: "error", text: (err as Error).message }]);
    } finally {
      setBusy(false);
    }
  }

  // Lets the documents list trigger a summary here. Assigning a ref is not a render-time state update.
  useEffect(() => {
    if (controlRef) controlRef.current = { summarise };
  });

  async function ask(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const question = String(new FormData(form).get("q") ?? "").trim();
    if (!question || busy) return;
    form.reset();
    const history = turns
      .filter((t) => t.role !== "error")
      .slice(-6)
      .map((t) => ({
        role: t.role === "user" ? ("user" as const) : ("assistant" as const),
        content: turnText(t),
      }));
    setTurns((t) => [...t, { role: "user", text: question }]);
    setBusy(true);
    try {
      const response = await api<ChatResponse>("/chat", {
        method: "POST",
        body: JSON.stringify({
          question,
          history,
          documentIds: effectiveScope === "all" ? undefined : [effectiveScope],
        }),
      });
      setTurns((t) => [...t, { role: "assistant", response }]);
    } catch (err) {
      setTurns((t) => [...t, { role: "error", text: (err as Error).message }]);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex min-h-0 flex-1">
      <div className="flex min-w-0 flex-1 flex-col">
        <div className="flex-1 overflow-y-auto px-6 py-6">
          <div className="mx-auto max-w-2xl space-y-6">
            {turns.length === 0 && <EmptyState hasDocs={ready.length > 0} />}
            {turns.map((t, i) =>
              t.role === "user" ? (
                <div key={i} className="flex justify-end">
                  <p className="max-w-[80%] rounded-2xl bg-stone-900 px-4 py-2 text-sm whitespace-pre-wrap text-white">
                    {t.text}
                  </p>
                </div>
              ) : t.role === "error" ? (
                <p
                  key={i}
                  className="rounded-lg bg-red-50 px-4 py-3 text-sm text-red-700"
                >
                  {t.text}
                </p>
              ) : (
                <AssistantTurn
                  key={i}
                  response={t.response}
                  documents={documents}
                  onOpen={setOpen}
                />
              ),
            )}
            {busy && <Thinking />}
            <div ref={bottom} />
          </div>
        </div>

        <form
          onSubmit={ask}
          className="border-t border-stone-200 bg-white px-6 py-4"
        >
          <div className="mx-auto flex max-w-2xl flex-col gap-2">
            {ready.length === 0 ? (
              <p className="flex items-center gap-2 text-xs text-stone-500">
                <svg
                  aria-hidden
                  viewBox="0 0 16 16"
                  className="h-3.5 w-3.5 shrink-0"
                >
                  <path
                    d="M10 4L6 8l4 4"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.8"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                </svg>
                {processing
                  ? "Your document is being processed. You can ask questions as soon as it shows Ready."
                  : "Upload a PDF, Word or text file on the left (or drop it anywhere) to start asking questions."}
              </p>
            ) : (
              <div className="flex items-center gap-2 text-xs text-stone-500">
                <span>Search in</span>
                <div className="relative">
                  <select
                    value={effectiveScope}
                    onChange={(e) => setScope(e.target.value)}
                    aria-label="Search in"
                    className="max-w-64 appearance-none truncate rounded-md border border-stone-300 bg-white py-1 pr-8 pl-2.5 text-xs text-stone-700 outline-none focus:border-stone-900"
                  >
                    <option value="all">All documents</option>
                    {ready.map((d) => (
                      <option key={d.id} value={d.id}>
                        {d.title}
                      </option>
                    ))}
                  </select>
                  <svg
                    aria-hidden
                    viewBox="0 0 16 16"
                    className="pointer-events-none absolute top-1/2 right-2.5 h-3 w-3 -translate-y-1/2 text-stone-500"
                  >
                    <path
                      d="M4 6l4 4 4-4"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="1.8"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                  </svg>
                </div>
              </div>
            )}
            <div className="flex gap-2">
              <input
                name="q"
                autoComplete="off"
                maxLength={2000}
                disabled={ready.length === 0}
                placeholder={
                  ready.length
                    ? "Ask a question about your documents…"
                    : "Waiting for a document…"
                }
                className="flex-1 rounded-lg border border-stone-300 px-3 py-2 text-sm outline-none focus:border-stone-900 disabled:bg-stone-100"
              />
              <button
                disabled={busy || ready.length === 0}
                className="inline-flex items-center gap-1.5 rounded-lg bg-stone-900 px-4 py-2 text-sm font-medium text-white hover:bg-stone-700 disabled:opacity-40"
              >
                <SendHorizontal className="h-4 w-4" aria-hidden />
                Ask
              </button>
            </div>
          </div>
        </form>
      </div>

      {open && (
        <SourcePanel
          source={open.source}
          quotes={open.quotes}
          documents={documents}
          onClose={() => setOpen(null)}
        />
      )}
    </div>
  );
}

function EmptyState({ hasDocs }: { hasDocs: boolean }) {
  return (
    <div className="pt-16 text-center">
      <span className="mx-auto mb-3 flex h-12 w-12 items-center justify-center rounded-2xl bg-stone-100 text-stone-500" aria-hidden>
        <MessageSquareText className="h-6 w-6" />
      </span>
      <p className="text-base font-medium text-stone-800">
        {hasDocs
          ? "Ask anything about your documents"
          : "Upload a document to begin"}
      </p>
      <p className="mx-auto mt-2 max-w-md text-sm text-stone-500">
        Answers come only from your files. Every sentence links to the page it
        came from, and if the answer isn&apos;t in your documents, you&apos;ll
        be told so instead of getting a guess.
      </p>
    </div>
  );
}

function AssistantTurn({
  response,
  documents,
  onOpen,
}: {
  response: ChatResponse;
  documents: DocumentRow[];
  onOpen: (o: { source: Source; quotes: string[] }) => void;
}) {
  if (response.status === "no_documents")
    return (
      <Bubble>
        You don&apos;t have any processed documents to search yet. Upload one on
        the left.
      </Bubble>
    );

  if (response.status === "not_found")
    return (
      <Bubble>
        <p className="flex items-center gap-1.5 font-medium text-stone-900">
          <SearchX className="h-4 w-4 shrink-0 text-stone-500" aria-hidden />
          I couldn&apos;t find an answer to this in your documents.
        </p>
        {response.missing && (
          <p className="mt-1 text-stone-600">{response.missing}</p>
        )}
        <p className="mt-2 text-xs text-stone-500">
          Try rephrasing, or check that the right document is uploaded and
          ready.
        </p>
      </Bubble>
    );

  // Number sources in order of first citation, like footnotes.
  const order: string[] = [];
  response.sentences.forEach((s) =>
    s.citations.forEach(
      (c) => !order.includes(c.source) && order.push(c.source),
    ),
  );
  const byId = new Map(response.sources.map((s) => [s.id, s]));
  const quotesFor = (id: string) =>
    response.sentences.flatMap((s) =>
      s.citations.filter((c) => c.source === id).map((c) => c.quote),
    );

  return (
    <Bubble>
      <p className="leading-relaxed">
        {response.sentences.map((s, i) => (
          <span key={i}>
            {s.text}
            {[...new Set(s.citations.map((c) => c.source))].map((id) => {
              const src = byId.get(id);
              return src ? (
                <button
                  key={id}
                  onClick={() => onOpen({ source: src, quotes: quotesFor(id) })}
                  className="mx-0.5 rounded bg-stone-200 px-1.5 align-super text-[10px] font-semibold text-stone-700 hover:bg-stone-900 hover:text-white"
                  title={`${src.title}, ${src.paginated ? "page" : "section"} ${src.page}`}
                >
                  {order.indexOf(id) + 1}
                </button>
              ) : null;
            })}{" "}
          </span>
        ))}
      </p>
      {response.conflict && (
        <p className="mt-3 flex gap-1.5 rounded-md bg-amber-50 px-3 py-2 text-xs text-amber-800">
          <TriangleAlert className="mt-px h-3.5 w-3.5 shrink-0" aria-hidden />
          <span>Sources disagree: {response.conflict}</span>
        </p>
      )}
      {response.missing && (
        <p className="mt-3 text-xs text-stone-600">
          Not covered by your documents: {response.missing}
        </p>
      )}
      {response.dropped > 0 && (
        <p className="mt-3 text-xs text-stone-500">
          Part of the generated answer couldn&apos;t be matched to your
          documents, so it was left out.
        </p>
      )}
      <ol className="mt-3 space-y-1 border-t border-stone-100 pt-2 text-xs text-stone-600">
        {order.map((id, n) => {
          const src = byId.get(id);
          if (!src) return null;
          return (
            <li key={id}>
              <button
                onClick={() => onOpen({ source: src, quotes: quotesFor(id) })}
                className="text-left hover:underline"
              >
                {n + 1}. {src.title} · {src.paginated ? "page" : "section"}{" "}
                {src.page} · v{src.version}
              </button>
              <SourceStatus source={src} documents={documents} />
            </li>
          );
        })}
      </ol>
    </Bubble>
  );
}

/** Flags citations whose document was since deleted or replaced by a newer version. */
function SourceStatus({
  source,
  documents,
}: {
  source: Source;
  documents: DocumentRow[];
}) {
  const doc = documents.find((d) => d.id === source.documentId);
  if (!doc)
    return <span className="ml-2 text-red-600">(document deleted)</span>;
  if (doc.current_version && doc.current_version !== source.version)
    return (
      <span className="ml-2 text-amber-700">
        (outdated: now v{doc.current_version}, ask again)
      </span>
    );
  return null;
}

/** Answers sit on the left (questions are on the right), labelled so it's clear who is speaking. */
function Bubble({ children }: { children: ReactNode }) {
  return (
    <div className="flex justify-start">
      <div className="max-w-[85%]">
        <p className="mb-1 pl-1 text-xs font-medium text-stone-500">DocChat</p>
        <div className="rounded-2xl rounded-tl-md border border-stone-200 bg-white px-4 py-3 text-sm text-stone-800 shadow-sm">
          {children}
        </div>
      </div>
    </div>
  );
}

/** The real steps of answering, shown as time passes, so a slow free-tier response doesn't look stuck. */
const STEPS = [
  { after: 0, text: "Searching your documents…" },
  { after: 3000, text: "Reading the most relevant passages…" },
  { after: 7000, text: "Checking every quote against your documents…" },
  { after: 20000, text: "Still working. The free server can be slow, thanks for waiting…" },
];

function Thinking() {
  const [step, setStep] = useState(0);
  useEffect(() => {
    const timers = STEPS.slice(1).map((s, i) => setTimeout(() => setStep(i + 1), s.after));
    return () => timers.forEach(clearTimeout);
  }, []);
  return (
    <div className="flex justify-start" role="status" aria-live="polite">
      <div className="flex items-center gap-2 rounded-2xl rounded-tl-md border border-stone-200 bg-white px-4 py-3 text-sm text-stone-600 shadow-sm">
        <span className="flex gap-1" aria-hidden>
          <span className="h-1.5 w-1.5 animate-bounce rounded-full bg-stone-400 [animation-delay:-0.3s]" />
          <span className="h-1.5 w-1.5 animate-bounce rounded-full bg-stone-400 [animation-delay:-0.15s]" />
          <span className="h-1.5 w-1.5 animate-bounce rounded-full bg-stone-400" />
        </span>
        {STEPS[step].text}
      </div>
    </div>
  );
}

function SourcePanel({
  source,
  quotes,
  documents,
  onClose,
}: {
  source: Source;
  quotes: string[];
  documents: DocumentRow[];
  onClose: () => void;
}) {
  return (
    <aside className="flex w-96 shrink-0 flex-col border-l border-stone-200 bg-white">
      <div className="flex items-start justify-between gap-2 border-b border-stone-200 p-4">
        <div>
          <p className="text-sm font-semibold text-stone-900">{source.title}</p>
          <p className="text-xs text-stone-500">
            {source.paginated ? "Page" : "Section"} {source.page} · version{" "}
            {source.version}
            <SourceStatus source={source} documents={documents} />
          </p>
        </div>
        <button
          onClick={onClose}
          className="rounded p-1 text-stone-500 hover:bg-stone-100 hover:text-stone-900"
          aria-label="Close source"
        >
          <X className="h-4 w-4" />
        </button>
      </div>
      <div className="flex-1 overflow-y-auto p-4">
        <p className="mb-2 text-xs font-medium tracking-wide text-stone-500 uppercase">
          Quoted in the answer
        </p>
        {quotes.map((q, i) => (
          <blockquote
            key={i}
            className="mb-2 border-l-2 border-amber-400 bg-amber-50 px-3 py-1.5 text-xs text-stone-800"
          >
            {q}
          </blockquote>
        ))}
        <p className="mt-4 mb-2 text-xs font-medium tracking-wide text-stone-500 uppercase">
          Passage from the document
        </p>
        <pre className="font-sans text-xs leading-relaxed whitespace-pre-wrap text-stone-700">
          {source.content}
        </pre>
      </div>
    </aside>
  );
}
