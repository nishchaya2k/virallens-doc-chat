export type Chunk = { index: number; page: number; content: string };

const TARGET_CHARS = 1000;
const MAX_CHARS = 1800;
const OVERLAP_LINES = 2;

/**
 * Split each page into chunks of whole lines. Chunks never cross a page boundary, so every
 * chunk cites exactly one page, and never split a line, so a table row is never cut in half.
 * The last few lines of a chunk repeat at the start of the next so context isn't lost at the seam.
 * When a chunk starts in the middle of a table, the table's header row is repeated at its top, so
 * "Kanpur | 3 | 4,000 | 900" still says which number is the hotel cap and which the meal allowance.
 */
export function chunkPages(pages: string[]): Chunk[] {
  const chunks: Chunk[] = [];
  pages.forEach((pageText, i) => {
    const lines = pageText
      .split("\n")
      .flatMap((l) => splitLongLine(l.trim()))
      .filter(Boolean);
    let buf: string[] = [];
    let size = 0;
    let tableHeader: string | null = null;
    const flush = () => {
      if (buf.length === 0) return;
      chunks.push({ index: chunks.length, page: i + 1, content: buf.join("\n") });
      buf = buf.slice(-OVERLAP_LINES);
      if (tableHeader && isTableRow(buf[0] ?? "") && !buf.includes(tableHeader)) buf.unshift(tableHeader);
      size = buf.reduce((n, l) => n + l.length + 1, 0);
    };
    let prev = "";
    for (const line of lines) {
      if (isTableRow(line) && !isTableRow(prev)) tableHeader = line;
      else if (!isTableRow(line) && !isContinuation(line)) tableHeader = null;
      prev = line;
      if (size + line.length > TARGET_CHARS && size > 0) flush();
      buf.push(line);
      size += line.length + 1;
    }
    // Only flush the tail if it holds something beyond the overlap already emitted.
    if (buf.length > 0 && (chunks.length === 0 || chunks[chunks.length - 1].page !== i + 1 || buf.length > OVERLAP_LINES)) {
      chunks.push({ index: chunks.length, page: i + 1, content: buf.join("\n") });
    }
  });
  return chunks;
}

/** A single "line" can be a whole paragraph in text files. Split those on sentence boundaries. */
function splitLongLine(line: string): string[] {
  if (line.length <= MAX_CHARS) return [line];
  const parts: string[] = [];
  let cur = "";
  for (const sentence of line.split(/(?<=[.!?])\s+/)) {
    if (cur && cur.length + sentence.length > TARGET_CHARS) {
      parts.push(cur);
      cur = "";
    }
    cur += (cur ? " " : "") + sentence;
    while (cur.length > MAX_CHARS) {
      parts.push(cur.slice(0, MAX_CHARS));
      cur = cur.slice(MAX_CHARS);
    }
  }
  if (cur) parts.push(cur);
  return parts;
}

const isTableRow = (line: string) => line.includes(" | ");
// A wrapped table cell continues on a short line with no separators; it doesn't end the table.
const isContinuation = (line: string) => line.length < 60;
