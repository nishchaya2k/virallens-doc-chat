import { Router } from "express";
import { z } from "zod";
import { requireAuth } from "../auth.js";
import { generateAnswer, sourceId, standaloneQuestion } from "./answer.js";
import { LlmError } from "./llm.js";
import { retrieve } from "./retrieve.js";

export const chatRouter = Router();
chatRouter.use(requireAuth);

const body = z.object({
  question: z.string().trim().min(1, "Ask a question.").max(2000, "Keep the question under 2000 characters."),
  // Chat history lives in the browser, not the database: no copy of document content outlives a delete.
  history: z
    .array(z.object({ role: z.enum(["user", "assistant"]), content: z.string().max(4000) }))
    .max(20)
    .default([]),
  documentIds: z.array(z.string().uuid()).max(100).optional(),
});

chatRouter.post("/", async (req, res) => {
  const parsed = body.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0].message });
  const { question, history, documentIds } = parsed.data;

  try {
    const searchQuery = await standaloneQuestion(question, history);
    const chunks = await retrieve(req.userId!, searchQuery, { documentIds });
    if (chunks.length === 0) {
      return res.json({ status: "no_documents", searchQuery, sources: [] });
    }

    const answer = await generateAnswer(searchQuery, chunks);
    // Metadata only, never document text or the question: enough to see why an answer was refused.
    console.log(
      `chat: ${answer.status}, ${answer.status === "answered" ? answer.sentences.length : 0} sentences kept, ` +
        `${answer.dropped} dropped by quote check; searched ${chunks.map((c) => `${c.title.slice(0, 24)} p${c.page}`).join(", ")}`,
    );
    const cited = new Set(answer.status === "answered" ? answer.sentences.flatMap((s) => s.citations.map((c) => c.source)) : []);
    res.json({
      ...answer,
      searchQuery,
      // Only sources the answer actually cites are returned, with the text so the user can check them.
      sources: chunks
        .map((c, i) => ({
          id: sourceId(i),
          documentId: c.document_id,
          title: c.title,
          version: c.version,
          page: c.page,
          paginated: c.paginated,
          content: c.content,
        }))
        .filter((s) => cited.has(s.id)),
    });
  } catch (err) {
    if (err instanceof LlmError) {
      console.error(err.message);
      return res.status(503).json({ error: err.userMessage });
    }
    throw err;
  }
});
