import cookieParser from "cookie-parser";
import express, { type NextFunction, type Request, type Response } from "express";
import { authRouter } from "./auth.js";
import { chatRouter } from "./chat/routes.js";
import { config } from "./config.js";
import { migrate } from "./db.js";
import { documentsRouter } from "./documents.js";
import { failInterruptedJobs } from "./ingest/pipeline.js";

const app = express();
app.disable("x-powered-by");
app.use(express.json({ limit: "100kb" }));
app.use(cookieParser());
// Responses carry private data: no browser, proxy or CDN (e.g. Vercel in front of us) may store them.
app.use((_req, res, next) => {
  res.set("Cache-Control", "no-store");
  next();
});

app.get("/api/health", (_req, res) => res.json({ ok: true }));
app.use("/api/auth", authRouter);
app.use("/api/documents", documentsRouter);
app.use("/api/chat", chatRouter);

// Express 5 forwards rejected promises here. Never leak internals to the client.
app.use((err: Error, _req: Request, res: Response, _next: NextFunction) => {
  console.error(err);
  res.status(500).json({ error: "Something went wrong" });
});

await migrate();
await failInterruptedJobs();
app.listen(config.port, () => {
  console.log(`API listening on :${config.port}`);
  // Show whether a key was found without ever printing it.
  console.log(
    config.groqApiKey
      ? `Groq API key loaded (ends in …${config.groqApiKey.slice(-4)})`
      : "WARNING: GROQ_API_KEY is not set. Chat will not work. Put it in .env next to docker-compose.yml.",
  );
});
