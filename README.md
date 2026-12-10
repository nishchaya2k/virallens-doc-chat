# DocChat — chat with your documents

Sign up, upload your documents, and ask questions in plain language. Every answer cites the
document and page it came from, and the app says so when the answer isn't in your documents.

> Work in progress. The full write-up (how it works, decisions, trade-offs, risks) is coming.

## Run it

You need Docker and a free Groq API key from https://console.groq.com.

```bash
cp .env.example .env      # then paste your GROQ_API_KEY into .env
docker compose up --build
```

Open http://localhost:3000.

### Local development (without Docker for the apps)

```bash
docker compose up db                 # Postgres + pgvector on :5432
cd server && npm install && npm run dev   # API on :4000
cd web && npm install && npm run dev      # web on :3000
```
