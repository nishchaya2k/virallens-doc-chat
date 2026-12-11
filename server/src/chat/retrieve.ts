import { pool } from "../db.js";
import { embedQuery, toPgVector } from "../ingest/embeddings.js";

export type RetrievedChunk = {
  id: string;
  document_id: string;
  title: string;
  version: number;
  page: number;
  paginated: boolean;
  content: string;
  similarity: number;
};

const CANDIDATES = 30;
const RRF_K = 60;

/**
 * Hybrid search over the user's CURRENT document versions only.
 * - Vector search finds passages that mean the same thing in different words.
 * - Full-text search finds exact terms that embeddings blur: numbers, codes, names, table cells.
 * Results are merged with reciprocal rank fusion, which needs no score calibration between the two.
 */
export async function retrieve(userId: string, query: string, opts: { documentIds?: string[]; limit?: number } = {}) {
  const limit = opts.limit ?? 8;
  const vector = toPgVector(await embedQuery(query));
  const docFilter = opts.documentIds?.length ? "AND c.document_id = ANY($3::uuid[])" : "";
  const params: unknown[] = [userId, vector];
  if (opts.documentIds?.length) params.push(opts.documentIds);

  // user_id and is_current are checked on every row, so another user's or an old version's text
  // can't be retrieved even if some other part of the system had a bug.
  const base = `
    FROM chunks c
    JOIN document_versions v ON v.id = c.version_id AND v.is_current AND v.status = 'ready' AND v.user_id = $1
    JOIN documents d ON d.id = c.document_id AND d.user_id = $1
    WHERE c.user_id = $1 ${docFilter}`;
  const cols = `c.id, c.document_id, d.title, v.version, c.page_start AS page, v.paginated, c.content,
                1 - (c.embedding <=> $2::vector) AS similarity`;

  const [semantic, keyword] = await Promise.all([
    pool.query<RetrievedChunk>(`SELECT ${cols} ${base} ORDER BY c.embedding <=> $2::vector LIMIT ${CANDIDATES}`, params),
    pool.query<RetrievedChunk>(
      `SELECT ${cols} ${base} AND c.tsv @@ websearch_to_tsquery('english', $${params.length + 1})
       ORDER BY ts_rank_cd(c.tsv, websearch_to_tsquery('english', $${params.length + 1})) DESC LIMIT ${CANDIDATES}`,
      [...params, keywordQuery(query)],
    ),
  ]);

  const scores = new Map<string, { chunk: RetrievedChunk; score: number }>();
  for (const list of [semantic.rows, keyword.rows]) {
    list.forEach((chunk, rank) => {
      const entry = scores.get(chunk.id) ?? { chunk, score: 0 };
      entry.score += 1 / (RRF_K + rank + 1);
      scores.set(chunk.id, entry);
    });
  }
  return [...scores.values()]
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map((e) => e.chunk);
}

/** websearch_to_tsquery ANDs every word; OR them so one unmatched word doesn't zero out the search. */
function keywordQuery(q: string) {
  const words = q.toLowerCase().match(/[\p{L}\p{N}][\p{L}\p{N}.,/-]*/gu) ?? [];
  return words.slice(0, 30).join(" OR ");
}

/**
 * Up to `limit` passages spread evenly across one document's current version, first page to last,
 * for whole-document questions like an overview. Same ownership and version checks as retrieve().
 */
export async function sampleDocument(userId: string, documentId: string, limit = 14) {
  const { rows } = await pool.query<RetrievedChunk>(
    `SELECT c.id, c.document_id, d.title, v.version, c.page_start AS page, v.paginated, c.content, 0 AS similarity
     FROM chunks c
     JOIN document_versions v ON v.id = c.version_id AND v.is_current AND v.status = 'ready' AND v.user_id = $1
     JOIN documents d ON d.id = c.document_id AND d.user_id = $1
     WHERE c.user_id = $1 AND c.document_id = $2
     ORDER BY c.chunk_index`,
    [userId, documentId],
  );
  if (rows.length <= limit) return rows;
  // Always include the opening passage (it usually says what the document is), then spread the rest.
  const picked = new Set<number>([0]);
  for (let i = 1; picked.size < limit; i++) picked.add(Math.round((i * (rows.length - 1)) / (limit - 1)));
  return [...picked].sort((a, b) => a - b).map((i) => rows[i]);
}
