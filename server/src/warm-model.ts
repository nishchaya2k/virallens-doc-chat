// Run at Docker build time so the embedding model is baked into the image
// and the server starts without downloading anything.
import { warmUp } from "./ingest/embeddings.js";

await warmUp();
console.log("embedding model cached");
