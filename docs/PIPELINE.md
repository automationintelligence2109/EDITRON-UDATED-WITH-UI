# Editron pipeline

## End-to-end flow

1. The web app authenticates the user, checks the upload, and writes the original media to R2.
2. The transcription API creates a `TranscriptionJob` row and enqueues it on the `editron-transcriptions` BullMQ queue. The transcription worker downloads the input, calls Replicate for word timings, runs the Python/FFmpeg cut engine, and saves the processed MP4 and job result.
3. The editor loads the processed video and timed captions. Caption edits, trim changes, B-roll, and style settings are collected into an export snapshot.
4. The export API validates ownership and snapshot data, creates an `ExportJob` row, and adds a job to the `editron-exports` queue.
5. The export worker stages the already-processed source and B-roll, opens the protected internal renderer in Chromium, captures the editor's canvas output, converts it to MP4 with FFmpeg, and uploads the result to R2.
6. The status API maps the database's `SUCCEEDED` state to `completed` and signs separate inline-preview and attachment URLs from the saved output key. The editor saves the job ID per source, resumes polling when reopened, displays the finished video, and starts a browser download; a fallback link remains available. The browser controls the destination folder. Signed R2 URLs expire after one hour.

DeepFilterNet is used only during transcription cut processing to clean the source audio. The resulting processed MP4 is what the export worker uses; the export worker does not invoke DeepFilterNet. A retry of the cut stage can run denoising again.

The local in-memory transcription fallback is for development when PostgreSQL or Redis is not configured. It is rejected in production. Export jobs always require PostgreSQL and Redis.

## Job types and services

| Job | Queue | Worker | Database record |
| --- | --- | --- | --- |
| Transcription and cut processing | `editron-transcriptions` | `npm run worker:transcribe` | `TranscriptionJob` |
| Captioned MP4 export | `editron-exports` | `npm run worker:export` | `ExportJob` |

`docker compose up --build` starts PostgreSQL, Redis, the web app, and both workers. The production container runs `prisma migrate deploy` before starting the web server; in Docker deployments, `DATABASE_URL` must point to the intended PostgreSQL database. The workers wait for the web service health check, so its migrations finish before workers start. The export worker uses the same container image as the web service so it has FFmpeg, Python dependencies, and the matching Playwright Chromium browser.

## R2 keys and retention

Object names are scoped by a SHA-256 hash of the account identifier, not the raw user ID:

| Key prefix | Contents | Retention behavior |
| --- | --- | --- |
| `users/<user-hash>/transcription-input/` | Original upload and temporary extracted audio | Deleted by the transcription worker after success or terminal failure. A source may remain during retries or if the worker cannot reach R2 for cleanup. |
| `users/<user-hash>/transcription-cache/<job-id>/` | Cached transcript results used across retries | No automatic expiration policy. |
| `users/<user-hash>/source/` | Processed MP4 used by the editor and export | Kept in the bucket; there is no automatic expiration policy. |
| `users/<user-hash>/broll/` | Uploaded B-roll and generated thumbnails | Kept in the bucket; there is no automatic expiration policy. |
| `users/<user-hash>/exports/` | Final MP4 downloads | Kept in the bucket; there is no automatic expiration policy. |

Export-worker staging files and intermediate WebM/MP4 files live in a temporary directory on the worker and are removed after the job. Transcription and export database rows are not automatically purged. Configure a Cloudflare R2 lifecycle rule and a database cleanup policy if bounded long-term retention is required.

## Local setup and verification

1. Copy `.env.example` to `.env`. Set the R2 endpoint, access key, secret key, bucket name, Replicate token, and a private `EXPORT_RENDER_SECRET`. Set a local PostgreSQL password in `POSTGRES_PASSWORD`.
2. Run `docker compose up --build`.
3. Wait for `http://localhost:3000/api/health` to return `{"ok":true,"checks":{"database":"ok","redis":"ok","r2":"ok"}}`.
4. Open `http://localhost:3000`, upload a short test video, wait for captions, adjust the trim or a caption, and export an MP4. Confirm the download plays and its captions/trim match the editor.
5. Inspect logs with `docker compose logs -f web transcription-worker export-worker`. Stop with `Ctrl+C`; `docker compose down` stops containers but preserves the named PostgreSQL and Redis volumes. `docker compose down -v` also removes those local volumes.

## Debugging failed jobs

- Check `GET /api/health` first. The response exposes only `ok`/`error` statuses; server logs identify which dependency check failed without returning credentials.
- Use `docker compose logs -f web transcription-worker export-worker` to find API, migration, and worker errors. Worker logs include a job ID; the matching job row records its status, stage, attempts, and safe error message.
- A transcription failure: verify the Replicate token/model, that the transcription worker is running, and that FFmpeg/ffprobe and the Python cut-engine dependencies are available. Retryable failures remain queued for BullMQ retries; terminal failures mark the row failed and trigger input cleanup.
- An export failure: verify the export worker is running, the processed source/B-roll keys still exist in R2, `EXPORT_RENDER_SECRET` matches in the web and worker containers, and Chromium/FFmpeg can render in the worker image. The worker removes local staging files after either success or failure.
- If all services are healthy but a job is still queued, check Redis queue activity and worker readiness messages. If a job is failed, inspect the row by job ID and correlate it with the worker log; do not expose credentials or signed media URLs in shared logs.
