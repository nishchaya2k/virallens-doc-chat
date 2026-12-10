import mammoth from "mammoth";
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";

/** A user-facing error: the message is safe and useful to show in the UI. */
export class ParseError extends Error {}

export type ParsedDocument = {
  /** pages[i] is the text of page i+1. For non-paginated formats, one entry per section. */
  pages: string[];
  paginated: boolean;
  /** Pages (1-based) that had no extractable text, usually scanned images. */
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
    const emptyPages: number[] = [];
    for (let i = 1; i <= pdf.numPages; i++) {
      const page = await pdf.getPage(i);
      const content = await page.getTextContent();
      const text = layoutText(content.items as PdfTextItem[]);
      if (text.replace(/\s/g, "").length < MIN_PAGE_CHARS) emptyPages.push(i);
      pages.push(text);
      page.cleanup();
    }
    return { pages, paginated: true, emptyPages };
  } finally {
    await task.destroy();
  }
}

type PdfTextItem = { str: string; transform: number[]; width: number; height: number };

/**
 * pdf.js gives text as positioned fragments. Rebuild reading order line by line, and mark wide
 * horizontal gaps with " | " so a table row stays one line with visible column boundaries.
 * That keeps rows intact for chunking and readable for the model.
 */
export function layoutText(items: PdfTextItem[]): string {
  const frags = items
    .filter((it) => it.str && it.str.trim() !== "")
    .map((it) => ({
      str: it.str,
      x: it.transform[4],
      y: it.transform[5],
      w: it.width,
      h: Math.abs(it.transform[3]) || it.height || 10,
    }));
  if (frags.length === 0) return "";

  // Top of page first (PDF y grows upward), then left to right.
  frags.sort((a, b) => b.y - a.y || a.x - b.x);

  const lines: (typeof frags)[] = [];
  for (const f of frags) {
    const line = lines[lines.length - 1];
    // Same line if vertical distance is under half the font height.
    if (line && Math.abs(line[0].y - f.y) < Math.max(line[0].h, f.h) * 0.5) line.push(f);
    else lines.push([f]);
  }

  return lines
    .map((line) => {
      line.sort((a, b) => a.x - b.x);
      let out = line[0].str;
      for (let i = 1; i < line.length; i++) {
        const prev = line[i - 1];
        const cur = line[i];
        const gap = cur.x - (prev.x + prev.w);
        const charW = prev.w / Math.max(prev.str.length, 1) || prev.h * 0.5;
        if (gap > charW * 2.5) out += " | ";
        else if (gap > charW * 0.15 && !out.endsWith(" ") && !cur.str.startsWith(" ")) out += " ";
        out += cur.str;
      }
      return out.replace(/\s+/g, " ").trim();
    })
    .join("\n");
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
