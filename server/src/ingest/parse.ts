import mammoth from "mammoth";
import { getDocument, OPS } from "pdfjs-dist/legacy/build/pdf.mjs";

/** A user-facing error: the message is safe and useful to show in the UI. */
export class ParseError extends Error {}

export type ParsedDocument = {
  /** pages[i] is the text of page i+1. For non-paginated formats, one entry per section. */
  pages: string[];
  paginated: boolean;
  /** Pages (1-based) that are mostly images (scanned) or have no text, so their content can't be searched. */
  emptyPages: number[];
};

export const MAX_PAGES = 1000;
const MIN_PAGE_CHARS = 20;

export type FileKind = "pdf" | "docx" | "text";

/** Decide the type from the file's bytes and name, never from the browser-supplied MIME type alone. */
export function detectKind(buffer: Buffer, filename: string): FileKind | null {
  const name = filename.toLowerCase();
  if (buffer.subarray(0, 5).toString("latin1") === "%PDF-") return "pdf";
  // .docx is a zip archive ("PK\x03\x04")
  if (name.endsWith(".docx") && buffer.subarray(0, 4).toString("latin1") === "PK\u0003\u0004") return "docx";
  if ((name.endsWith(".txt") || name.endsWith(".md")) && !buffer.subarray(0, 8000).includes(0)) return "text";
  return null;
}

export async function parseDocument(buffer: Buffer, kind: FileKind): Promise<ParsedDocument> {
  let parsed: ParsedDocument;
  if (kind === "pdf") parsed = await parsePdf(buffer);
  else {
    const text = kind === "docx" ? (await mammoth.extractRawText({ buffer })).value : buffer.toString("utf8");
    parsed = { pages: splitSections(text), paginated: false, emptyPages: [] };
  }

  const totalChars = parsed.pages.reduce((n, p) => n + p.trim().length, 0);
  if (totalChars < 50) {
    throw new ParseError(
      kind === "pdf"
        ? "No selectable text found. This looks like a scanned PDF (images of pages), and text recognition (OCR) isn't supported yet."
        : "The file contains no readable text.",
    );
  }
  return parsed;
}

async function parsePdf(buffer: Buffer): Promise<ParsedDocument> {
  const task = getDocument({
    data: new Uint8Array(buffer),
    enableXfa: false, // don't render interactive XFA forms from untrusted files
    useSystemFonts: true,
    verbosity: 0,
  });
  let pdf;
  try {
    pdf = await task.promise;
  } catch (err) {
    const name = (err as { name?: string }).name;
    if (name === "PasswordException") throw new ParseError("This PDF is password-protected. Remove the password and upload it again.");
    throw new ParseError("This file could not be read as a PDF. It may be damaged.");
  }

  try {
    if (pdf.numPages > MAX_PAGES) throw new ParseError(`This PDF has ${pdf.numPages} pages; the limit is ${MAX_PAGES}.`);
    const pages: string[] = [];
    const imagePages = new Set<number>();
    for (let i = 1; i <= pdf.numPages; i++) {
      const page = await pdf.getPage(i);
      const { width, height } = page.getViewport({ scale: 1 });
      const content = await page.getTextContent();
      pages.push(layoutText(content.items as PdfTextItem[], width, height));
      if (await hasLargeImage(page)) imagePages.add(i);
      page.cleanup();
    }
    removeRepeatedLines(pages);
    // A page counts as unsearchable if it has (almost) no text, or a large image and little text:
    // e.g. a scanned page with only a typed heading above it.
    const emptyPages: number[] = [];
    pages.forEach((text, idx) => {
      const chars = text.replace(/\s/g, "").length;
      if (chars < MIN_PAGE_CHARS || (imagePages.has(idx + 1) && chars < 200)) emptyPages.push(idx + 1);
    });
    return { pages, paginated: true, emptyPages };
  } finally {
    await task.destroy();
  }
}

type PdfTextItem = { str: string; transform: number[]; width: number; height: number };

type Frag = { str: string; x: number; y: number; w: number; h: number };

/**
 * pdf.js gives text as positioned fragments. Rebuild reading order line by line, and mark wide
 * horizontal gaps with " | " so a table row stays one line with visible column boundaries.
 * Two-column prose is detected and read column by column, so lines from the left and right
 * columns are never glued together.
 */
export function layoutText(items: PdfTextItem[], pageWidth = 612, pageHeight = 792): string {
  const frags: Frag[] = items
    .filter((it) => it.str && it.str.trim() !== "")
    .map((it) => ({
      str: it.str,
      x: it.transform[4],
      y: it.transform[5],
      w: it.width,
      h: Math.abs(it.transform[3]) || it.height || 10,
    }));
  if (frags.length === 0) return "";

  const lines = groupLines(frags);
  const gutter = findColumnGutter(lines, pageWidth, pageHeight);
  if (gutter === null) return lines.map(renderLine).join("\n");

  // Read top to bottom. Full-width lines (headings, header, footer) are emitted in place; each run
  // of consecutive column lines is emitted as the whole left column, then the whole right column.
  const out: string[] = [];
  let band: Frag[][] = [];
  const flushBand = () => {
    if (band.length === 0) return;
    const all = band.flat();
    const left = all.filter((f) => f.x + f.w / 2 < gutter);
    const right = all.filter((f) => f.x + f.w / 2 >= gutter);
    out.push(...groupLines(left).map(renderLine), ...groupLines(right).map(renderLine));
    band = [];
  };
  for (const line of lines) {
    if (isColumnLine(line, gutter, pageHeight)) band.push(line);
    else {
      flushBand();
      out.push(renderLine(line));
    }
  }
  flushBand();
  return out.join("\n");
}

/** Group fragments into lines: top of page first (PDF y grows upward), then left to right. */
function groupLines(frags: Frag[]): Frag[][] {
  const sorted = [...frags].sort((a, b) => b.y - a.y || a.x - b.x);
  const lines: Frag[][] = [];
  for (const f of sorted) {
    const line = lines[lines.length - 1];
    // Same line if vertical distance is under half the font height.
    if (line && Math.abs(line[0].y - f.y) < Math.max(line[0].h, f.h) * 0.5) line.push(f);
    else lines.push([f]);
  }
  for (const line of lines) line.sort((a, b) => a.x - b.x);
  return lines;
}

const charWidth = (f: Frag) => f.w / Math.max(f.str.length, 1) || f.h * 0.5;
const isWideGap = (prev: Frag, cur: Frag) => cur.x - (prev.x + prev.w) > charWidth(prev) * 2.5;

function renderLine(line: Frag[]): string {
  let out = line[0].str;
  for (let i = 1; i < line.length; i++) {
    const prev = line[i - 1];
    const cur = line[i];
    const gap = cur.x - (prev.x + prev.w);
    if (isWideGap(prev, cur)) out += " | ";
    else if (gap > charWidth(prev) * 0.15 && !out.endsWith(" ") && !cur.str.startsWith(" ")) out += " ";
    out += cur.str;
  }
  return out.replace(/\s+/g, " ").trim();
}

const crosses = (f: Frag, x: number) => f.x < x && f.x + f.w > x;
const inMargin = (line: Frag[], pageHeight: number) => line[0].y > pageHeight * 0.93 || line[0].y < pageHeight * 0.07;

function isColumnLine(line: Frag[], gutter: number, pageHeight: number) {
  return !inMargin(line, pageHeight) && !line.some((f) => crosses(f, gutter));
}

/**
 * Find a vertical gutter in the middle of the page that splits many lines into a left and right
 * part. To avoid mistaking a table for columns, each side must read like prose: a continuous run of
 * text (no wide internal gaps) that is reasonably long. Returns the gutter x, or null.
 */
function findColumnGutter(lines: Frag[][], pageWidth: number, pageHeight: number): number | null {
  const body = lines.filter((l) => !inMargin(l, pageHeight));
  if (body.length < 6) return null;

  let best = { x: 0, score: 0 };
  for (let x = pageWidth * 0.35; x <= pageWidth * 0.65; x += 2) {
    let score = 0;
    for (const line of body) {
      if (line.some((f) => crosses(f, x))) continue;
      const left = line.filter((f) => f.x + f.w <= x);
      const right = line.filter((f) => f.x >= x);
      if (left.length && right.length) score++;
    }
    if (score > best.score) best = { x, score };
  }
  if (best.score < 5 || best.score < body.length * 0.3) return null;

  // Centre the gutter in the empty band around the best x.
  let lo = best.x;
  let hi = best.x;
  const clear = (x: number) => !body.some((l) => l.some((f) => crosses(f, x)) && isColumnLineCandidate(l, best.x));
  while (lo - 2 > pageWidth * 0.3 && clear(lo - 2)) lo -= 2;
  while (hi + 2 < pageWidth * 0.7 && clear(hi + 2)) hi += 2;
  const gutter = (lo + hi) / 2;

  const split = body.filter((l) => !l.some((f) => crosses(f, gutter)));
  const sides = split.flatMap((l) => {
    const left = l.filter((f) => f.x + f.w / 2 < gutter);
    const right = l.filter((f) => f.x + f.w / 2 >= gutter);
    return [left, right].filter((side) => side.length > 0);
  });
  const prose = sides.filter((side) => {
    const text = side.map((f) => f.str).join(" ");
    const hasTableGap = side.some((f, i) => i > 0 && isWideGap(side[i - 1], f));
    return !hasTableGap && text.length >= 20;
  });
  return prose.length >= sides.length * 0.75 ? gutter : null;
}

function isColumnLineCandidate(line: Frag[], x: number) {
  return line.some((f) => f.x + f.w <= x) && line.some((f) => f.x >= x);
}

/**
 * Running headers and footers ("ACME — CONFIDENTIAL", "Page 3 of 40") repeat on most pages and add
 * noise to every chunk. Lines that appear (ignoring digits) on at least half of the pages are kept
 * only on the first page they appear on.
 */
function removeRepeatedLines(pages: string[]) {
  if (pages.length < 4) return;
  const key = (line: string) => line.toLowerCase().replace(/\d+/g, "#").replace(/\s+/g, " ").trim();
  const counts = new Map<string, number>();
  for (const page of pages) {
    for (const k of new Set(page.split("\n").map(key))) if (k) counts.set(k, (counts.get(k) ?? 0) + 1);
  }
  const threshold = Math.max(3, Math.ceil(pages.length * 0.5));
  const seen = new Set<string>();
  for (let i = 0; i < pages.length; i++) {
    pages[i] = pages[i]
      .split("\n")
      .filter((line) => {
        const k = key(line);
        if (!k || k.length > 150 || (counts.get(k) ?? 0) < threshold) return true;
        if (seen.has(k)) return false;
        seen.add(k);
        return true;
      })
      .join("\n");
  }
}

/** True if the page draws an image larger than an icon or logo (about 200x200 px). */
async function hasLargeImage(page: { getOperatorList(): Promise<{ fnArray: number[]; argsArray: unknown[][] }> }) {
  const ops = await page.getOperatorList();
  return ops.fnArray.some((fn, i) => {
    if (fn !== OPS.paintImageXObject && fn !== OPS.paintInlineImageXObject && fn !== OPS.paintImageXObjectRepeat) return false;
    const args = ops.argsArray[i] as unknown[];
    // Args are [name, width, height], or an inline image object with width/height.
    const img = args?.[0];
    const dims = img && typeof img === "object" ? (img as { width?: number; height?: number }) : { width: args?.[1], height: args?.[2] };
    const w = Number(dims.width) || 0;
    const h = Number(dims.height) || 0;
    return w * h >= 200 * 200;
  });
}

/** Split unpaginated text into ~4000-character sections on paragraph boundaries, for citations. */
function splitSections(text: string): string[] {
  const paras = text.replace(/\r\n/g, "\n").split(/\n{2,}/);
  const sections: string[] = [];
  let cur = "";
  for (const p of paras) {
    if (cur && cur.length + p.length > 4000) {
      sections.push(cur);
      cur = "";
    }
    cur += (cur ? "\n\n" : "") + p;
  }
  if (cur.trim()) sections.push(cur);
  return sections;
}
