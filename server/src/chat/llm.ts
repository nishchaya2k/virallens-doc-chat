import { config } from "../config.js";

export class LlmError extends Error {
  constructor(
    message: string,
    public userMessage: string,
  ) {
    super(message);
  }
}

type Message = { role: "system" | "user" | "assistant"; content: string };

/** Groq's OpenAI-compatible chat API. temperature 0: we want the same grounded answer every time. */
export async function complete(messages: Message[], opts: { json?: boolean; maxTokens?: number } = {}): Promise<string> {
  if (!config.groqApiKey) throw new LlmError("GROQ_API_KEY missing", "The server has no Groq API key configured. Add GROQ_API_KEY to .env.");

  const res = await fetch(`${config.groqBaseUrl}/chat/completions`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${config.groqApiKey}` },
    body: JSON.stringify({
      model: config.groqModel,
      messages,
      temperature: 0,
      max_tokens: opts.maxTokens ?? 1200,
      ...(opts.json ? { response_format: { type: "json_object" } } : {}),
    }),
    signal: AbortSignal.timeout(60_000),
  }).catch((err) => {
    throw new LlmError(`LLM request failed: ${err.message}`, "The answer service didn't respond. Please try again.");
  });

  if (res.status === 429) throw new LlmError("LLM rate limited", "The free AI quota is busy right now. Wait a minute and ask again.");
  if (res.status === 401) throw new LlmError("LLM auth failed", "The server's Groq API key was rejected. Check GROQ_API_KEY in .env.");
  if (!res.ok) throw new LlmError(`LLM HTTP ${res.status}`, "The answer service returned an error. Please try again.");

  const data = (await res.json()) as { choices?: { message?: { content?: string } }[] };
  const content = data.choices?.[0]?.message?.content;
  if (!content) throw new LlmError("LLM returned no content", "The answer service returned an empty reply. Please try again.");
  return content;
}
