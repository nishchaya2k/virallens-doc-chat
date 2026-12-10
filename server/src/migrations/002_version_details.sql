-- PDFs have real page numbers; plain text and Word files don't, so their chunks are cited by section.
ALTER TABLE document_versions ADD COLUMN IF NOT EXISTS paginated BOOLEAN NOT NULL DEFAULT true;
-- Non-fatal problems the user should know about, e.g. "4 pages had no text (scanned images)".
ALTER TABLE document_versions ADD COLUMN IF NOT EXISTS warning TEXT;
ALTER TABLE document_versions ADD COLUMN IF NOT EXISTS chunk_count INT;
