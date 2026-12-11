import { createHash } from "node:crypto";
import { Router } from "express";
import multer from "multer";
import { z } from "zod";
import { requireAuth } from "./auth.js";
import { pool } from "./db.js";
import { enqueue, queueFullReason } from "./ingest/pipeline.js";
import { detectKind } from "./ingest/parse.js";

export const MAX_UPLOAD_BYTES = 25 * 1024 * 1024;

// Files are held in memory only long enough to extract text. The original file is never written
// to disk or the database: less to leak, and nothing left behind after a delete.
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: MAX_UPLOAD_BYTES, files: 1 } });

export const documentsRouter = Router();
documentsRouter.use(requireAuth);

const LIST_SQL = `
  SELECT d.id, d.title, d.created_at, d.updated_at,
         cur.version AS current_version, cur.filename, cur.page_count, cur.paginated, cur.warning,
         cur.chunk_count, cur.created_at AS current_uploaded_at,
         latest.version AS latest_version, latest.status AS latest_status, latest.error AS latest_error,
         latest.filename AS latest_filename
  FROM documents d
  LEFT JOIN document_versions cur ON cur.document_id = d.id AND cur.is_current
  LEFT JOIN LATERAL (
    SELECT version, status, error, filename FROM document_versions v
    WHERE v.document_id = d.id ORDER BY version DESC LIMIT 1
  ) latest ON true
  WHERE d.user_id = $1`;

documentsRouter.get("/", async (req, res) => {
  const { rows } = await pool.query(`${LIST_SQL} ORDER BY d.updated_at DESC`, [req.userId]);
  res.json({ documents: rows });
});

const uploadBody = z.object({ documentId: z.string().uuid().optional() });

documentsRouter.post("/", (req, res, next) => {
  upload.single("file")(req, res, (err) => {
    if (err instanceof multer.MulterError && err.code === "LIMIT_FILE_SIZE")
      return res.status(413).json({ error: `File is too large. The limit is ${MAX_UPLOAD_BYTES / 1024 / 1024} MB.` });
    if (err) return next(err);
    next();
  });
}, async (req, res) => {
  const file = req.file;
  if (!file) return res.status(400).json({ error: "Choose a file to upload." });
  const body = uploadBody.safeParse(req.body);
  if (!body.success) return res.status(400).json({ error: "Invalid document id." });

  // multer decodes the filename as latin1; browsers send UTF-8.
  const filename = Buffer.from(file.originalname, "latin1").toString("utf8").slice(0, 255);
  const kind = detectKind(file.buffer, filename);
  if (!kind) return res.status(415).json({ error: "Unsupported file. Upload a PDF, Word (.docx), .txt or .md file." });

  const busy = queueFullReason(req.userId!, file.size);
  if (busy) return res.status(429).json({ error: busy });

  const sha256 = createHash("sha256").update(file.buffer).digest("hex");
  const title = filename.replace(/\.[^.]+$/, "").trim() || filename;
  const userId = req.userId!;

  const client = await pool.connect();
  let documentId: string;
  let versionId: string;
  let version: number;
  try {
    await client.query("BEGIN");
    if (body.data.documentId) {
      // Explicit "upload new version": the document must belong to this user.
      const { rows } = await client.query("SELECT id FROM documents WHERE id = $1 AND user_id = $2 FOR UPDATE", [
        body.data.documentId,
        userId,
      ]);
      if (!rows[0]) {
        await client.query("ROLLBACK");
        return res.status(404).json({ error: "Document not found." });
      }
      documentId = rows[0].id;
    } else {
      // Same name as an existing document → treat it as a new version of that document.
      const { rows } = await client.query(
        "SELECT id FROM documents WHERE user_id = $1 AND lower(title) = lower($2) ORDER BY created_at LIMIT 1 FOR UPDATE",
        [userId, title],
      );
      documentId =
        rows[0]?.id ??
        (await client.query("INSERT INTO documents(user_id, title) VALUES ($1, $2) RETURNING id", [userId, title])).rows[0].id;
    }

    const { rows: versions } = await client.query<{ version: number; status: string; sha256: string; is_current: boolean }>(
      "SELECT version, status, sha256, is_current FROM document_versions WHERE document_id = $1 ORDER BY version DESC",
      [documentId],
    );
    if (versions.some((v) => v.status === "processing")) {
      await client.query("ROLLBACK");
      return res.status(409).json({ error: "A version of this document is still processing. Try again when it's done." });
    }
    if (versions.some((v) => v.is_current && v.sha256 === sha256)) {
      await client.query("ROLLBACK");
      return res.status(409).json({ error: "This file is identical to the current version, so nothing changed." });
    }

    version = (versions[0]?.version ?? 0) + 1;
    const inserted = await client.query(
      `INSERT INTO document_versions(document_id, user_id, version, filename, mime_type, size_bytes, sha256)
       VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`,
      [documentId, userId, version, filename, file.mimetype, file.size, sha256],
    );
    versionId = inserted.rows[0].id;
    await client.query("UPDATE documents SET updated_at = now() WHERE id = $1", [documentId]);
    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }

  enqueue({ versionId, documentId, userId, title, buffer: file.buffer, kind });
  const { rows } = await pool.query(`${LIST_SQL} AND d.id = $2`, [userId, documentId]);
  res.status(202).json({ document: rows[0], isNewVersion: version > 1 });
});

documentsRouter.delete("/:id", async (req, res) => {
  const id = z.string().uuid().safeParse(req.params.id);
  if (!id.success) return res.status(404).json({ error: "Document not found." });
  // Versions and chunks (with their embeddings) go with it via ON DELETE CASCADE.
  const { rowCount } = await pool.query("DELETE FROM documents WHERE id = $1 AND user_id = $2", [id.data, req.userId]);
  if (!rowCount) return res.status(404).json({ error: "Document not found." });
  res.json({ ok: true });
});
