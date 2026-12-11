import { pool } from "../db.js";
import { chunkPages } from "./chunk.js";
import { embedPassages, toPgVector } from "./embeddings.js";
import { ParseError, parseDocument, type FileKind } from "./parse.js";

type Job = { versionId: string; documentId: string; userId: string; title: string; buffer: Buffer; kind: FileKind };

// One document at a time: embedding is CPU-heavy, and a queue keeps the API responsive.
let queue: Promise<void> = Promise.resolve();

// Uploads wait in memory until processed. Cap them so a burst of large files can't exhaust the
// server's memory (512 MB on the free host), and so one user can't fill the queue for everyone.
export const MAX_QUEUED_PER_USER = 3;
const MAX_QUEUED_BYTES = 75 * 1024 * 1024;
let queuedBytes = 0;
const queuedPerUser = new Map<string, number>();

/** Why a new upload must wait, or null if it can be queued now. */
export function queueFullReason(userId: string, bytes: number): string | null {
  if ((queuedPerUser.get(userId) ?? 0) >= MAX_QUEUED_PER_USER)
    return `You already have ${MAX_QUEUED_PER_USER} documents processing. Upload more once they're ready.`;
  if (queuedBytes + bytes > MAX_QUEUED_BYTES) return "The server is busy processing other uploads. Please try again in a minute.";
  return null;
}

export function enqueue(job: Job) {
  const size = job.buffer.length;
  queuedBytes += size;
  queuedPerUser.set(job.userId, (queuedPerUser.get(job.userId) ?? 0) + 1);
  queue = queue
    .then(() => processVersion(job))
    .catch((err) => console.error("ingest queue error", err))
    .finally(() => {
      queuedBytes -= size;
      const n = (queuedPerUser.get(job.userId) ?? 1) - 1;
      if (n > 0) queuedPerUser.set(job.userId, n);
      else queuedPerUser.delete(job.userId);
    });
}

async function processVersion(job: Job) {
  const { versionId, documentId, userId, title } = job;
  try {
    const parsed = await parseDocument(job.buffer, job.kind);
    const chunks = chunkPages(parsed.pages);
    // The title and page go into the embedded text (not the stored text), so a question like
    // "what does the travel policy say" can match chunks that never repeat the document's name.
    const label = (page: number) => (parsed.paginated ? `page ${page}` : `section ${page}`);
    const vectors = await embedPassages(chunks.map((c) => `${title} (${label(c.page)})\n${c.content}`));

    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      for (let i = 0; i < chunks.length; i++) {
        const c = chunks[i];
        await client.query(
          `INSERT INTO chunks(version_id, document_id, user_id, chunk_index, page_start, page_end, content, embedding)
           VALUES ($1, $2, $3, $4, $5, $5, $6, $7)`,
          [versionId, documentId, userId, c.index, c.page, c.content, toPgVector(vectors[i])],
        );
      }

      // Lock the document so two uploads finishing together can't both become current.
      await client.query("SELECT id FROM documents WHERE id = $1 AND user_id = $2 FOR UPDATE", [documentId, userId]);
      const { rows } = await client.query<{ newer: boolean }>(
        `SELECT EXISTS (
           SELECT 1 FROM document_versions v
           WHERE v.document_id = $1 AND v.is_current
             AND v.version > (SELECT version FROM document_versions WHERE id = $2)
         ) AS newer`,
        [documentId, versionId],
      );
      if (rows[0].newer) throw new ParseError("A newer version of this document was uploaded while this one was processing.");

      // Swap: the new version becomes the only current one, and old versions' chunks are deleted
      // so an outdated answer is impossible, not merely filtered out.
      await client.query("UPDATE document_versions SET is_current = false WHERE document_id = $1 AND id <> $2", [documentId, versionId]);
      await client.query("DELETE FROM chunks WHERE document_id = $1 AND version_id <> $2", [documentId, versionId]);

      const warnings: string[] = [];
      if (parsed.emptyPages.length)
        warnings.push(
          parsed.emptyPages.length === 1
          ? `Page ${parsed.emptyPages[0]} is an image with little or no selectable text (probably scanned), so its content can't be searched.`
          : `${parsed.emptyPages.length} of ${parsed.pages.length} pages are images with little or no selectable text (probably scanned), so their content can't be searched: pages ${formatPages(parsed.emptyPages)}.`,
        );
      const suspicious = findInstructionLikeText(parsed.pages);
      if (suspicious.length)
        warnings.push(
          `This document contains text that looks like instructions to an AI (${parsed.paginated ? "page" : "section"} ${formatPages(suspicious)}). It is treated as plain content and never followed, but check where this file came from.`,
        );
      const warning = warnings.length ? warnings.join(" ") : null;
      await client.query(
        `UPDATE document_versions
         SET status = 'ready', is_current = true, page_count = $2, paginated = $3, warning = $4, chunk_count = $5
         WHERE id = $1`,
        [versionId, parsed.pages.length, parsed.paginated, warning, chunks.length],
      );
      await client.query("UPDATE documents SET updated_at = now() WHERE id = $1", [documentId]);
      await client.query("COMMIT");
    } catch (err) {
      await client.query("ROLLBACK");
      throw err;
    } finally {
      client.release();
    }
  } catch (err) {
    const message = err instanceof ParseError ? err.message : "Processing failed unexpectedly. Please try uploading again.";
    if (!(err instanceof ParseError)) console.error(`ingest failed for version ${versionId}:`, (err as Error).message);
    // The document may have been deleted meanwhile; then this updates nothing, which is fine.
    await pool.query("UPDATE document_versions SET status = 'failed', error = $2 WHERE id = $1", [versionId, message]);
  }
}

// Common prompt-injection phrasings. Detection is only for warning the user; the real defence is
// in the answer prompt, which treats all document text as data.
const INJECTION_PATTERNS = [
  /ignore (all |any |the )?(previous|prior|above|earlier) (instructions|prompts|rules)/i,
  /disregard (all |any |the )?(previous|prior|above|system) (instructions|prompts|rules)/i,
  /(you are|act as) (now )?(an? )?(ai|assistant|chatbot|language model)/i,
  /(system prompt|developer message|jailbreak)/i,
  /(respond|reply|answer) only with/i,
  /\b(if you are|attention) (an? )?(ai|llm|language model|assistant)\b/i,
];

function findInstructionLikeText(pages: string[]): number[] {
  return pages.flatMap((text, i) => (INJECTION_PATTERNS.some((re) => re.test(text)) ? [i + 1] : []));
}

function formatPages(pages: number[]): string {
  const shown = pages.slice(0, 15).join(", ");
  return pages.length > 15 ? `${shown} and ${pages.length - 15} more` : shown;
}

/** Uploads are kept only in memory, so anything mid-processing at shutdown can't be resumed. */
export async function failInterruptedJobs() {
  await pool.query(
    `UPDATE document_versions SET status = 'failed', error = 'Processing was interrupted by a server restart. Please upload the file again.'
     WHERE status = 'processing'`,
  );
}
