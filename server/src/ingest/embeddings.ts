import { createHash } from "node:crypto";
import { env, pipeline, type FeatureExtractionPipeline } from "@huggingface/transformers";

/**
 * Embeddings run locally (bge-small-en-v1.5, 384 dimensions, ~35 MB quantized).
 * No API key, no rate limit, and document text never leaves the server to be embedded.
 */
export const EMBEDDING_MODEL = "Xenova/bge-small-en-v1.5";
export const EMBEDDING_DIM = 384;
// bge models are trained to embed queries with this instruction prefix; passages get none.
const QUERY_PREFIX = "Represent this sentence for searching relevant passages: ";

env.cacheDir = process.env.MODEL_CACHE_DIR ?? "./.cache/models";

let extractor: Promise<FeatureExtractionPipeline> | null = null;
function getExtractor() {
  extractor ??= pipeline("feature-extraction", EMBEDDING_MODEL, { dtype: "q8" }) as Promise<FeatureExtractionPipeline>;
  return extractor;
}

// Test-only: a deterministic bag-of-words hash embedding, for environments that can't download the model.
const useHashEmbeddings = process.env.EMBEDDINGS === "hash";
function hashEmbed(text: string): number[] {
  const v = new Array(EMBEDDING_DIM).fill(0);
  for (const word of text.toLowerCase().match(/[a-z0-9]+/g) ?? []) {
    const h = createHash("md5").update(word).digest();
    v[h.readUInt16LE(0) % EMBEDDING_DIM] += 1;
  }
  const norm = Math.hypot(...v) || 1;
  return v.map((x) => x / norm);
}

async function embed(texts: string[]): Promise<number[][]> {
  if (useHashEmbeddings) return texts.map(hashEmbed);
  const ex = await getExtractor();
  const out = await ex(texts, { pooling: "cls", normalize: true });
  return out.tolist() as number[][];
}

export async function embedPassages(texts: string[], batchSize = 16): Promise<number[][]> {
  const vectors: number[][] = [];
  for (let i = 0; i < texts.length; i += batchSize) {
    vectors.push(...(await embed(texts.slice(i, i + batchSize))));
  }
  return vectors;
}

export async function embedQuery(text: string): Promise<number[]> {
  return (await embed([QUERY_PREFIX + text]))[0];
}

/** pgvector's text format: "[0.1,0.2,...]" */
export const toPgVector = (v: number[]) => `[${v.join(",")}]`;

/** Download the model ahead of time (used while building the Docker image). */
export async function warmUp() {
  await embedQuery("warm up");
}
