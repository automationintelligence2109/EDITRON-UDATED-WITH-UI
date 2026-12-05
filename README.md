
# Editron

Editron is a browser-based video captioning and editing app. It transcribes uploaded media, aligns captions, and provides an editor for captions, B-roll, and export. Transcription jobs can run through a Redis/BullMQ worker and store media in Cloudflare R2.

## Setup with Docker Compose

Docker Compose runs PostgreSQL, Redis, the web app, and both workers. The app also needs a Cloudflare R2 bucket and a Replicate API token.

1. Copy `.env.example` to `.env`, then set `R2_ENDPOINT`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_BUCKET_NAME`, `REPLICATE_API_TOKEN`, and a private `EXPORT_RENDER_SECRET`. Keep the pinned `REPLICATE_MODEL_VERSION` or replace it with a supported version. `POSTGRES_PASSWORD` is a local-only example; replace it if the environment is shared.
2. Start the complete stack:

   ```sh
   docker compose up --build
   ```

   The web container applies Prisma migrations before serving. Open <http://localhost:3000>; check <http://localhost:3000/api/health> for dependency status.
3. Stop the services with `Ctrl+C`. Named Docker volumes preserve local PostgreSQL and Redis data.

For development without Docker, install Node.js 22+, Python 3.11+, FFmpeg/ffprobe, PostgreSQL, and Redis. Run `npm ci`, `python -m pip install -r requirements.txt`, `npm run db:generate`, and `npm run db:migrate`, then run `npm run dev`, `npm run worker:transcribe`, and `npm run worker:export` in separate terminals. The in-memory transcription fallback is development-only.

## Environment variables

Set these in `.env` for worker-backed transcription:

| Variable | Purpose |
| --- | --- |
| `DATABASE_URL` | PostgreSQL connection string used by Prisma |
| `REDIS_URL` | Redis connection string used for queued jobs |
| `R2_ENDPOINT` | Cloudflare R2 S3-compatible endpoint |
| `R2_ACCESS_KEY_ID` | R2 access key ID |
| `R2_SECRET_ACCESS_KEY` | R2 secret access key |
| `R2_BUCKET_NAME` | Bucket for uploaded source media |
| `REPLICATE_API_TOKEN` | Replicate API token used by processing |
| `REPLICATE_MODEL_VERSION` | Pinned Replicate model version that returns word timestamps |
| `EXPORT_RENDER_SECRET` | Private token shared by the web renderer and export worker |

For Google sign-in, also configure `AUTH_ENABLED=true`, `NEXT_PUBLIC_AUTH_ENABLED=true`, `NEXTAUTH_URL`, `NEXTAUTH_SECRET`, `GOOGLE_CLIENT_ID`, and `GOOGLE_CLIENT_SECRET`.

Optional settings include `PYTHON_BIN`, `FFMPEG_PATH`, `FFPROBE_PATH`, `TRANSCRIPTION_WORKER_CONCURRENCY`, `EXPORT_WORKER_CONCURRENCY`, `MAX_TRANSCRIPTIONS_PER_HOUR`, and `MOTION_GRAPHICS_MODEL`. B-roll search can use `PEXELS_API_KEY` and/or `PIXABAY_API_KEY`; the hook-title endpoint can use `GROQ_API_KEY`, `GEMINI_API_KEY`, or `ANTHROPIC_API_KEY`. See `.env.example` for defaults and the full set of supported settings.

## Running and testing

- Web app: `npm run dev`
- Transcription worker: `npm run worker:transcribe` (run separately from the web app)
- Export worker: `npm run worker:export` (run separately from the web app)
- Apply migrations in development: `npm run db:migrate`
- Apply existing migrations in deployment: `npm run db:migrate:deploy`
- Type-check: `npx tsc --noEmit`
- Lint: `npx eslint .`
- Tests:

  ```sh
  npx tsx --test src/lib/*.test.ts src/lib/transcription/*.test.ts
  ```
