"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  CircleAlert,
  CircleCheck,
  CloudUpload,
  FileText,
  FileType,
  LoaderCircle,
  RefreshCw,
  ScrollText,
  Trash2,
  TriangleAlert,
} from "lucide-react";
import { api, uploadWithProgress } from "@/lib/api";
import type { DocumentRow } from "@/lib/types";

const ACCEPT = ".pdf,.docx,.txt,.md";

export function DocumentsPanel({
  onChange,
  onSummarise,
}: {
  onChange?: (docs: DocumentRow[]) => void;
  onSummarise?: (doc: DocumentRow) => void;
}) {
  const [docs, setDocs] = useState<DocumentRow[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [notice, setNotice] = useState<{
    kind: "error" | "info";
    text: string;
  } | null>(null);
  const [dragging, setDragging] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);
  const [uploads, setUploads] = useState<
    { key: string; name: string; percent: number }[]
  >([]);
  const fileInput = useRef<HTMLInputElement>(null);
  const versionTarget = useRef<string | null>(null);

  const fetchDocs = () =>
    api<{ documents: DocumentRow[] }>("/documents").then((d) => d.documents);
  const apply = useCallback(
    (documents: DocumentRow[]) => {
      setDocs(documents);
      setLoaded(true);
      onChange?.(documents);
    },
    [onChange],
  );
  const refresh = useCallback(() => fetchDocs().then(apply), [apply]);

  useEffect(() => {
    fetchDocs()
      .then(apply)
      .catch(() => {});
  }, [apply]);

  // Poll while anything is processing.
  const processing = docs.some((d) => d.latest_status === "processing");
  useEffect(() => {
    if (!processing) return;
    const t = setInterval(() => refresh().catch(() => {}), 2000);
    return () => clearInterval(t);
  }, [processing, refresh]);

  async function uploadFiles(files: FileList | File[], documentId?: string) {
    setNotice(null);
    const list = Array.from(files).map((file, i) => ({
      file,
      key: `${Date.now()}-${i}-${file.name}`,
    }));
    setUploads((u) => [
      ...u,
      ...list.map(({ file, key }) => ({ key, name: file.name, percent: 0 })),
    ]);
    for (const { file, key } of list) {
      const form = new FormData();
      form.append("file", file);
      if (documentId) form.append("documentId", documentId);
      const setPercent = (percent: number) =>
        setUploads((u) =>
          u.map((x) => (x.key === key ? { ...x, percent } : x)),
        );
      try {
        const res = await uploadWithProgress<{
          isNewVersion: boolean;
          document: DocumentRow;
        }>("/documents", form, setPercent);
        if (res.isNewVersion)
          setNotice({
            kind: "info",
            text: `"${file.name}" is being added as version ${res.document.latest_version} of "${res.document.title}". It replaces the old version once processing finishes.`,
          });
      } catch (err) {
        setNotice({
          kind: "error",
          text: `${file.name}: ${(err as Error).message}`,
        });
      } finally {
        setUploads((u) => u.filter((x) => x.key !== key));
        await refresh().catch(() => {});
      }
    }
  }

  async function remove(id: string) {
    setConfirmDelete(null);
    try {
      await api(`/documents/${id}`, { method: "DELETE" });
    } catch (err) {
      setNotice({ kind: "error", text: (err as Error).message });
    }
    await refresh();
  }

  // Files can be dropped anywhere on the page, not only on the upload box. This also stops the
  // browser from opening a dropped PDF itself and navigating away from the app.
  const uploadRef = useRef(uploadFiles);
  useEffect(() => {
    uploadRef.current = uploadFiles;
  });
  useEffect(() => {
    let depth = 0;
    const hasFiles = (e: globalThis.DragEvent) =>
      e.dataTransfer?.types.includes("Files") ?? false;
    const onEnter = (e: globalThis.DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      depth++;
      setDragging(true);
    };
    const onOver = (e: globalThis.DragEvent) => {
      if (hasFiles(e)) e.preventDefault();
    };
    const onLeave = (e: globalThis.DragEvent) => {
      if (!hasFiles(e)) return;
      depth = Math.max(0, depth - 1);
      if (depth === 0) setDragging(false);
    };
    const onDrop = (e: globalThis.DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      depth = 0;
      setDragging(false);
      if (e.dataTransfer?.files.length) uploadRef.current(e.dataTransfer.files);
    };
    window.addEventListener("dragenter", onEnter);
    window.addEventListener("dragover", onOver);
    window.addEventListener("dragleave", onLeave);
    window.addEventListener("drop", onDrop);
    return () => {
      window.removeEventListener("dragenter", onEnter);
      window.removeEventListener("dragover", onOver);
      window.removeEventListener("dragleave", onLeave);
      window.removeEventListener("drop", onDrop);
    };
  }, []);

  return (
    <section className="flex h-full flex-col">
      {dragging && (
        <div className="pointer-events-none fixed inset-0 z-50 flex items-center justify-center bg-stone-900/40 p-8">
          <div className="rounded-2xl border-2 border-dashed border-white bg-white/95 px-10 py-8 text-center shadow-xl">
            <p className="text-base font-semibold text-stone-900">
              Drop to upload
            </p>
            <p className="mt-1 text-sm text-stone-500">
              PDF, Word, .txt or .md · up to 25 MB
            </p>
          </div>
        </div>
      )}
      <div className="border-b border-stone-200 p-4">
        <h2 className="mb-3 text-sm font-semibold text-stone-900">
          Your documents
        </h2>
        <div
          role="button"
          tabIndex={0}
          onKeyDown={(e) => {
            if (e.key === "Enter" || e.key === " ") {
              e.preventDefault();
              versionTarget.current = null;
              fileInput.current?.click();
            }
          }}
          onClick={() => {
            versionTarget.current = null;
            fileInput.current?.click();
          }}
          className={`cursor-pointer rounded-lg border-2 border-dashed px-3 py-5 text-center text-sm transition ${
            dragging
              ? "border-stone-900 bg-stone-100"
              : "border-stone-300 hover:border-stone-500"
          }`}
        >
          <CloudUpload
            className="mx-auto mb-1.5 h-6 w-6 text-stone-500"
            aria-hidden
          />
          <p className="font-medium text-stone-800">
            Drop files anywhere or click to upload
          </p>
          <p className="mt-1 text-xs text-stone-500">
            PDF, Word, .txt or .md · up to 25 MB
          </p>
        </div>
        <input
          ref={fileInput}
          type="file"
          accept={ACCEPT}
          multiple
          hidden
          onChange={(e) => {
            if (e.target.files?.length)
              uploadFiles(e.target.files, versionTarget.current ?? undefined);
            e.target.value = "";
          }}
        />
        {uploads.length > 0 && (
          <ul className="mt-3 space-y-2" aria-live="polite">
            {uploads.map((u) => (
              <li key={u.key} className="text-xs text-stone-600">
                <div className="mb-1 flex justify-between gap-2">
                  <span className="truncate">{u.name}</span>
                  <span className="shrink-0 tabular-nums">
                    {u.percent < 100 ? `${u.percent}%` : "Checking…"}
                  </span>
                </div>
                <div
                  className="h-1.5 overflow-hidden rounded-full bg-stone-200"
                  role="progressbar"
                  aria-label={`Uploading ${u.name}`}
                  aria-valuenow={u.percent}
                  aria-valuemin={0}
                  aria-valuemax={100}
                >
                  <div
                    className="h-full rounded-full bg-stone-900 transition-all duration-200"
                    style={{ width: `${u.percent}%` }}
                  />
                </div>
              </li>
            ))}
          </ul>
        )}
        {notice && (
          <p
            className={`mt-3 rounded-lg px-3 py-2 text-xs ${
              notice.kind === "error"
                ? "bg-red-50 text-red-700"
                : "bg-sky-50 text-sky-800"
            }`}
          >
            {notice.text}
          </p>
        )}
      </div>

      <ul className="flex-1 space-y-2 overflow-y-auto p-4">
        {loaded && docs.length === 0 && (
          <li className="text-sm text-stone-500">
            No documents yet. Upload one to start asking questions.
          </li>
        )}
        {docs.map((d) => (
          <li
            key={d.id}
            className="rounded-lg border border-stone-200 bg-white p-3 text-sm"
          >
            <div className="flex items-start justify-between gap-2">
              <div className="flex min-w-0 gap-2">
                <DocIcon filename={d.filename ?? d.latest_filename} />
                <div className="min-w-0">
                  <p
                    className="truncate font-medium text-stone-900"
                    title={d.title}
                  >
                    {d.title}
                  </p>
                  <p className="mt-0.5 text-xs text-stone-500">
                    {d.current_version
                      ? `v${d.current_version} · ${d.page_count} ${d.paginated ? "page" : "section"}${d.page_count === 1 ? "" : "s"}`
                      : "Not searchable yet"}
                  </p>
                </div>
              </div>
              <StatusBadge doc={d} />
            </div>

            {d.latest_status === "processing" && d.current_version && (
              <p className="mt-2 text-xs text-stone-500">
                Processing v{d.latest_version}. Answers still use v
                {d.current_version} until it&apos;s ready.
              </p>
            )}
            {d.latest_status === "failed" && (
              <p className="mt-2 flex gap-1.5 text-xs text-red-700">
                <CircleAlert
                  className="mt-px h-3.5 w-3.5 shrink-0"
                  aria-hidden
                />
                <span>{d.latest_error}</span>
              </p>
            )}
            {d.warning && d.latest_status !== "failed" && (
              <p className="mt-2 flex gap-1.5 text-xs text-amber-700">
                <TriangleAlert
                  className="mt-px h-3.5 w-3.5 shrink-0"
                  aria-hidden
                />
                <span>{d.warning}</span>
              </p>
            )}

            <div className="mt-2.5 flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-stone-100 pt-2 text-xs">
              {confirmDelete === d.id ? (
                <>
                  <span className="text-stone-700">Delete permanently?</span>
                  <button
                    onClick={() => remove(d.id)}
                    className="font-medium text-red-700 underline"
                  >
                    Delete
                  </button>
                  <button
                    onClick={() => setConfirmDelete(null)}
                    className="text-stone-500 underline"
                  >
                    Cancel
                  </button>
                </>
              ) : (
                <>
                  {d.current_version && onSummarise && (
                    <button
                      onClick={() => onSummarise(d)}
                      className={`${ACTION} font-medium text-stone-800 hover:text-stone-950`}
                    >
                      <ScrollText className="h-3.5 w-3.5" aria-hidden />
                      Summarise
                    </button>
                  )}
                  <button
                    onClick={() => {
                      versionTarget.current = d.id;
                      fileInput.current?.click();
                    }}
                    disabled={d.latest_status === "processing"}
                    className={`${ACTION} text-stone-600 hover:text-stone-900 disabled:opacity-40`}
                  >
                    <RefreshCw className="h-3.5 w-3.5" aria-hidden />
                    New version
                  </button>
                  <button
                    onClick={() => setConfirmDelete(d.id)}
                    className={`${ACTION} text-stone-600 hover:text-red-700`}
                  >
                    <Trash2 className="h-3.5 w-3.5" aria-hidden />
                    Delete
                  </button>
                </>
              )}
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}

const ACTION = "inline-flex items-center gap-1 rounded hover:underline";

function DocIcon({ filename }: { filename: string | null }) {
  const isPdf = filename?.toLowerCase().endsWith(".pdf");
  const Icon = isPdf ? FileText : FileType;
  return (
    <span
      className="mt-0.5 inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md bg-stone-100 text-stone-600"
      aria-hidden
    >
      <Icon className="h-4 w-4" />
    </span>
  );
}

function StatusBadge({ doc }: { doc: DocumentRow }) {
  const styles = {
    processing: "bg-amber-50 text-amber-800",
    ready: "bg-emerald-50 text-emerald-800",
    failed: "bg-red-50 text-red-700",
  } as const;
  const label = { processing: "Processing", ready: "Ready", failed: "Failed" }[
    doc.latest_status
  ];
  const Icon = {
    processing: LoaderCircle,
    ready: CircleCheck,
    failed: CircleAlert,
  }[doc.latest_status];
  return (
    <span
      className={`inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-xs font-medium ${styles[doc.latest_status]}`}
    >
      <Icon
        className={`h-3 w-3 ${doc.latest_status === "processing" ? "animate-spin" : ""}`}
        aria-hidden
      />
      {label}
    </span>
  );
}
