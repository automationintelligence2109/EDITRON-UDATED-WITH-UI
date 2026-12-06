import { createServer, type IncomingMessage, type Server, type ServerResponse } from "http";
import { spawn } from "child_process";
import { createReadStream, createWriteStream } from "fs";
import { mkdtemp, rm, stat } from "fs/promises";
import path from "path";
import { tmpdir } from "os";
import { Readable, Transform } from "stream";
import { pipeline } from "stream/promises";
import { randomUUID } from "crypto";
import {
  DeleteObjectCommand,
  GetObjectCommand,
  PutObjectCommand,
} from "@aws-sdk/client-s3";
import { UnrecoverableError, Worker } from "bullmq";
import { chromium, type Browser } from "@playwright/test";
import "dotenv/config";
import { db, ExportJobStatus } from "@/lib/db";
import { validateServerEnv } from "@/lib/env";
import { EXPORT_QUEUE_NAME } from "@/lib/export/queue";
import {
  getFinalizationProgress,
  getMediaContentType,
  isAllowedExternalBrollUrl,
  mapBrollAssetUrls,
  parseMediaRange,
  exportRequestSchema,
  type BrowserExportPayload,
  type ExportJobData,
} from "@/lib/export/types";
import { isBrollImage } from "@/lib/broll";
import { getR2Client, getUserR2Prefix } from "@/lib/r2";
import { createQueueRedisConnection } from "@/lib/redis";

const env = validateServerEnv();
const concurrencySetting = Number.parseInt(env.EXPORT_WORKER_CONCURRENCY || "1", 10);
const concurrency = Number.isInteger(concurrencySetting) && concurrencySetting > 0
  ? Math.min(concurrencySetting, 2)
  : 1;
const MAX_SOURCE_BYTES = 150 * 1024 * 1024;
const MAX_BROLL_BYTES = 100 * 1024 * 1024;
const MAX_RENDER_BYTES = 1_500 * 1024 * 1024;

type LocalAsset = { path: string; contentType: string; size: number };

async function downloadR2Asset(
  key: string,
  destination: string,
  maxBytes: number,
): Promise<LocalAsset> {
  const { client, bucket } = getR2Client();
  const object = await client.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
  if (!object.Body) throw new Error("R2 object is empty.");
  if (!(object.Body instanceof Readable)) {
    throw new Error("R2 returned an unsupported media stream.");
  }
  if (object.ContentLength !== undefined && object.ContentLength > maxBytes) {
    throw new Error("R2 media exceeds the export size limit.");
  }
  await pipeline(object.Body, createWriteStream(destination, { flags: "wx" }));
  const fileStats = await stat(destination);
  if (fileStats.size > maxBytes) throw new Error("R2 media exceeds the export size limit.");
  return {
    path: destination,
    contentType: object.ContentType || getMediaContentType(key),
    size: fileStats.size,
  };
}

async function downloadExternalAsset(
  sourceUrl: string,
  destination: string,
  expectedImage: boolean,
): Promise<LocalAsset> {
  let url = new URL(sourceUrl);
  for (let redirectCount = 0; redirectCount <= 5; redirectCount++) {
    if (!isAllowedExternalBrollUrl(url.toString())) {
      throw new Error("B-roll download redirected to an unsupported host.");
    }

    const response = await fetch(url, {
      redirect: "manual",
      signal: AbortSignal.timeout(60_000),
    });
    if ([301, 302, 303, 307, 308].includes(response.status)) {
      const location = response.headers.get("location");
      if (!location || redirectCount === 5) {
        throw new Error("B-roll download exceeded the redirect limit.");
      }
      url = new URL(location, url);
      continue;
    }
    if (!response.ok || !response.body) {
      throw new Error(`B-roll download failed with HTTP ${response.status}.`);
    }

    const contentType = response.headers.get("content-type")?.split(";")[0]?.trim() ||
      (expectedImage ? "image/jpeg" : "video/mp4");
    if (expectedImage ? !contentType.startsWith("image/") : !contentType.startsWith("video/")) {
      throw new Error("B-roll provider returned an unsupported media type.");
    }
    const contentLength = Number(response.headers.get("content-length"));
    if (Number.isFinite(contentLength) && contentLength > MAX_BROLL_BYTES) {
      throw new Error("B-roll media exceeds the export size limit.");
    }

    let receivedBytes = 0;
    const limit = new Transform({
      transform(chunk: Buffer, _encoding, callback) {
        receivedBytes += chunk.length;
        if (receivedBytes > MAX_BROLL_BYTES) {
          callback(new Error("B-roll media exceeds the export size limit."));
          return;
        }
        callback(null, chunk);
      },
    });
    await pipeline(
      Readable.fromWeb(response.body as import("node:stream/web").ReadableStream),
      limit,
      createWriteStream(destination, { flags: "wx" }),
    );
    return { path: destination, contentType, size: receivedBytes };
  }
  throw new Error("B-roll download failed.");
}

function sendLocalAsset(
  request: IncomingMessage,
  response: ServerResponse,
  asset: LocalAsset,
): void {
  response.setHeader("Accept-Ranges", "bytes");
  response.setHeader("Content-Type", asset.contentType);
  response.setHeader("Access-Control-Allow-Origin", "*");
  response.setHeader("Access-Control-Expose-Headers", "Content-Length, Content-Range, Accept-Ranges");
  const rangeHeader = request.headers.range;
  if (!rangeHeader) {
    response.statusCode = 200;
    response.setHeader("Content-Length", asset.size);
    if (request.method === "HEAD") {
      response.end();
      return;
    }
    createReadStream(asset.path).pipe(response);
    return;
  }

  const range = parseMediaRange(rangeHeader, asset.size);
  if (!range) {
    response.statusCode = 416;
    response.setHeader("Content-Range", `bytes */${asset.size}`);
    response.end();
    return;
  }
  response.statusCode = 206;
  response.setHeader("Content-Range", `bytes ${range.start}-${range.end}/${asset.size}`);
  response.setHeader("Content-Length", range.end - range.start + 1);
  if (request.method === "HEAD") {
    response.end();
    return;
  }
  createReadStream(asset.path, { start: range.start, end: range.end }).pipe(response);
}

function startLocalAssetServer(
  assets: Map<string, LocalAsset>,
  resultPath: string,
  uploadToken: string,
): Promise<{ server: Server; baseUrl: string }> {
  const server = createServer((request, response) => {
    response.setHeader("Access-Control-Allow-Origin", "*");
    response.setHeader("Access-Control-Allow-Methods", "GET, HEAD, PUT, OPTIONS");
    response.setHeader("Access-Control-Allow-Headers", "Content-Type");
    if (request.method === "OPTIONS") {
      response.statusCode = 204;
      response.end();
      return;
    }

    let pathname: string;
    let searchParams: URLSearchParams;
    try {
      const url = new URL(request.url || "/", "http://127.0.0.1");
      pathname = url.pathname;
      searchParams = url.searchParams;
    } catch {
      response.statusCode = 400;
      response.end();
      return;
    }

    if (request.method === "PUT" && pathname === "/result" &&
      searchParams.get("token") === uploadToken) {
      let receivedBytes = 0;
      const limit = new Transform({
        transform(chunk: Buffer, _encoding, callback) {
          receivedBytes += chunk.length;
          if (receivedBytes > MAX_RENDER_BYTES) {
            callback(new Error("Rendered video exceeds the export size limit."));
            return;
          }
          callback(null, chunk);
        },
      });
      void pipeline(request, limit, createWriteStream(resultPath, { flags: "wx" }))
        .then(() => {
          response.statusCode = 201;
          response.end();
        })
        .catch((error: unknown) => {
          console.error("[Export worker] Could not receive rendered video:", error);
          if (!response.headersSent) response.statusCode = 500;
          response.end();
        });
      return;
    }

    const assetMatch = /^\/media\/([a-z0-9-]+)$/.exec(pathname);
    const asset = assetMatch ? assets.get(assetMatch[1]) : undefined;
    if ((request.method === "GET" || request.method === "HEAD") && asset) {
      sendLocalAsset(request, response, asset);
      return;
    }
    response.statusCode = 404;
    response.end();
  });

  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      server.removeListener("error", reject);
      const address = server.address();
      if (!address || typeof address === "string") {
        reject(new Error("Could not start the export media server."));
        return;
      }
      resolve({ server, baseUrl: `http://127.0.0.1:${address.port}` });
    });
  });
}

async function transcodeToMp4(
  inputPath: string,
  sourcePath: string,
  outputPath: string,
  durationSeconds: number,
  jobId: string,
): Promise<void> {
  const ffmpeg = env.FFMPEG_PATH || "ffmpeg";
  await new Promise<void>((resolve, reject) => {
    const child = spawn(ffmpeg, [
      "-y",
      "-hide_banner",
      "-loglevel", "error",
      "-i", inputPath,
      "-i", sourcePath,
      "-map", "0:v:0",
      "-map", "1:a:0?",
      "-c:v", "libx264",
      "-r", "30",
      "-fps_mode", "cfr",
      "-preset", "veryfast",
      "-crf", "20",
      "-pix_fmt", "yuv420p",
      "-c:a", "aac",
      "-b:a", "192k",
      "-shortest",
      "-movflags", "+faststart",
      "-progress", "pipe:1",
      "-nostats",
      outputPath,
    ], { stdio: ["ignore", "pipe", "pipe"] });

    let stdoutBuffer = "";
    let stderrBuffer = "";
    let lastProgress = 70;
    let progressWrites = Promise.resolve();
    let progressWriteError: unknown;
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      stdoutBuffer += chunk;
      const lines = stdoutBuffer.split(/\r?\n/);
      stdoutBuffer = lines.pop() || "";
      for (const line of lines) {
        const progressMatch = /^out_time_ms=(\d+)$/.exec(line);
        if (!progressMatch) continue;
        const progress = getFinalizationProgress(Number(progressMatch[1]), durationSeconds);
        if (progress <= lastProgress) continue;
        lastProgress = progress;
        progressWrites = progressWrites.then(async () => {
          if (progressWriteError) return;
          try {
            await db.exportJob.update({
              where: { id: jobId },
              data: { stage: "finalizing", progress },
            });
          } catch (error) {
            progressWriteError = error;
          }
        });
      }
    });
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk: string) => {
      stderrBuffer = (stderrBuffer + chunk).slice(-4_000);
    });
    child.once("error", reject);
    child.once("close", (code) => {
      if (code !== 0) {
        reject(new Error(`FFmpeg failed with exit code ${code}: ${stderrBuffer.trim()}`));
        return;
      }
      void progressWrites.then(() => {
        if (progressWriteError) reject(progressWriteError);
        else resolve();
      }, reject);
    });
  });
}

async function renderWithBrowser(
  job: {
    id: string;
    sourceKey: string;
    quality: string;
    durationSeconds: number;
    payload: string;
    userId: string;
  },
  sourceAsset: LocalAsset,
  brollAssets: Map<string, LocalAsset>,
  outputWebmPath: string,
): Promise<void> {
  const parsedSnapshot = JSON.parse(job.payload);
  const request = exportRequestSchema.parse({
    sourceKey: job.sourceKey,
    quality: job.quality,
    durationSeconds: job.durationSeconds,
    snapshot: parsedSnapshot,
  });
  const assets = new Map<string, LocalAsset>([["source", sourceAsset]]);
  for (const [index, clip] of request.snapshot.brolls.entries()) {
    const asset = brollAssets.get(clip.id);
    if (!asset) throw new Error(`B-roll asset ${clip.id} is missing from this export.`);
    const assetId = `broll-${index}`;
    assets.set(assetId, asset);
  }

  const uploadToken = randomUUID();
  const { server, baseUrl } = await startLocalAssetServer(assets, outputWebmPath, uploadToken);
  const brollUrls = mapBrollAssetUrls(request.snapshot.brolls, baseUrl);
  const renderBaseUrl = env.EXPORT_RENDER_URL || "http://127.0.0.1:3000/export-render";
  if (!env.EXPORT_RENDER_SECRET) {
    await new Promise<void>((resolve, reject) => {
      server.close((error) => error ? reject(error) : resolve());
    });
    throw new Error("EXPORT_RENDER_SECRET is not configured.");
  }
  let browser: Browser | null = null;
  let browserClosePromise: Promise<void> | null = null;
  let timedOut = false;
  let timeoutId: ReturnType<typeof setTimeout> | null = null;
  const timeoutMs = Math.max(120_000, job.durationSeconds * 3_000 + 60_000);
  const timeoutError = new Error(
    `Export browser render exceeded its ${Math.ceil(timeoutMs / 1_000)}-second time limit.`,
  );
  const closeBrowser = (): Promise<void> => {
    if (!browser) return Promise.resolve();
    if (!browserClosePromise) browserClosePromise = browser.close();
    return browserClosePromise;
  };
  const timeoutPromise = new Promise<never>((_resolve, reject) => {
    timeoutId = setTimeout(() => {
      timedOut = true;
      void closeBrowser().catch((error: unknown) => {
        console.error("[Export worker] Could not close browser after render timeout:", error);
      });
      reject(timeoutError);
    }, timeoutMs);
  });

  try {
    const renderPromise = (async () => {
      browser = await chromium.launch({
        headless: true,
        executablePath: env.EXPORT_BROWSER_PATH || undefined,
        args: ["--no-sandbox", "--disable-dev-shm-usage"],
        timeout: timeoutMs,
      });
      if (timedOut) {
        await closeBrowser();
        throw timeoutError;
      }

      const page = await browser.newPage({ viewport: { width: 640, height: 360 } });
      await page.exposeFunction("reportEditronProgress", async (progress: number) => {
        const boundedProgress = Math.max(0, Math.min(70, Math.round(progress)));
        await db.exportJob.update({
          where: { id: job.id },
          data: { stage: "rendering", progress: boundedProgress },
        });
      });
      const pageUrl = new URL(renderBaseUrl);
      const renderUrl = pageUrl.toString();
      await page.route(renderUrl, (route) => route.continue({
        headers: {
          ...route.request().headers(),
          "x-editron-render-token": env.EXPORT_RENDER_SECRET || "",
        },
      }));
      await page.goto(renderUrl, { waitUntil: "domcontentloaded", timeout: 60_000 });
      await page.waitForFunction(
        () => window.editronExportReady === true,
        undefined,
        { timeout: timeoutMs },
      );

      const rendererPayload: BrowserExportPayload = {
        sourceUrl: `${baseUrl}/media/source`,
        brollUrls,
        segments: request.snapshot.segments,
        style: request.snapshot.style,
        brolls: request.snapshot.brolls,
        brollTransitionsEnabled: request.snapshot.brollTransitionsEnabled ?? true,
        quality: request.quality,
        durationSeconds: request.durationSeconds,
        resultUrl: `${baseUrl}/result?token=${uploadToken}`,
      };
      await Promise.race([
        page.evaluate(async (payload) => {
          if (!window.startEditronExport) throw new Error("Export renderer did not initialize.");
          await window.startEditronExport(payload);
        }, rendererPayload),
        timeoutPromise,
      ]);
    })();

    await Promise.race([renderPromise, timeoutPromise]);
  } finally {
    if (timeoutId !== null) clearTimeout(timeoutId);
    if (timedOut) {
      void closeBrowser().catch((error: unknown) => {
        console.error("[Export worker] Could not close timed-out browser:", error);
      });
    } else {
      await closeBrowser();
    }
    await new Promise<void>((resolve, reject) => {
      server.close((error) => error ? reject(error) : resolve());
    });
  }
}

async function processExport(jobId: string, userId: string): Promise<void> {
  const record = await db.exportJob.findUnique({ where: { id: jobId } });
  if (!record || record.userId !== userId) {
    throw new UnrecoverableError("The export job record is missing or invalid.");
  }
  const expectedPrefix = getUserR2Prefix(userId);
  if (!record.sourceKey.startsWith(`${expectedPrefix}source/`) || record.sourceKey.includes("..")) {
    throw new UnrecoverableError("The export source key is invalid.");
  }

  let temporaryDirectory: string | null = null;
  let outputKey: string | null = null;
  try {
    const request = exportRequestSchema.parse({
      sourceKey: record.sourceKey,
      quality: record.quality,
      durationSeconds: record.durationSeconds,
      snapshot: JSON.parse(record.payload),
    });
    const brollPrefix = `${expectedPrefix}broll/`;
    for (const clip of request.snapshot.brolls) {
      if (clip.sourceKey) {
        if (!clip.sourceKey.startsWith(brollPrefix) || clip.sourceKey.includes("..")) {
          throw new UnrecoverableError("A B-roll source key is invalid.");
        }
      } else if (clip.source === "user" || !isAllowedExternalBrollUrl(clip.previewUrl)) {
        throw new UnrecoverableError("A B-roll URL is not supported for server export.");
      }
    }

    await db.exportJob.update({
      where: { id: jobId },
      data: {
        status: ExportJobStatus.PROCESSING,
        stage: "preparing",
        progress: 1,
        attempts: { increment: 1 },
        error: null,
      },
    });

    temporaryDirectory = await mkdtemp(path.join(tmpdir(), "editron-export-"));
    const sourcePath = path.join(temporaryDirectory, "source.media");
    const sourceAsset = await downloadR2Asset(record.sourceKey, sourcePath, MAX_SOURCE_BYTES);
    const brollAssets = new Map<string, LocalAsset>();

    for (let index = 0; index < request.snapshot.brolls.length; index++) {
      const clip = request.snapshot.brolls[index];
      const destination = path.join(temporaryDirectory, `broll-${index}.media`);
      const asset = clip.sourceKey
        ? await downloadR2Asset(clip.sourceKey, destination, MAX_BROLL_BYTES)
        : await downloadExternalAsset(clip.previewUrl, destination, isBrollImage(clip));
      brollAssets.set(clip.id, asset);
      await db.exportJob.update({
        where: { id: jobId },
        data: {
          stage: "preparing",
          progress: Math.min(10, 2 + Math.floor(((index + 1) / Math.max(1, request.snapshot.brolls.length)) * 8)),
        },
      });
    }

    const webmPath = path.join(temporaryDirectory, "rendered.webm");
    await db.exportJob.update({
      where: { id: jobId },
      data: { stage: "rendering", progress: 10 },
    });
    await renderWithBrowser(record, sourceAsset, brollAssets, webmPath);

    const mp4Path = path.join(temporaryDirectory, "export.mp4");
    await db.exportJob.update({
      where: { id: jobId },
      data: { stage: "finalizing", progress: 71 },
    });
    await transcodeToMp4(webmPath, sourcePath, mp4Path, record.durationSeconds, jobId);

    const { client, bucket } = getR2Client();
    outputKey = `${expectedPrefix}exports/${jobId}.mp4`;
    const outputStats = await stat(mp4Path);
    await client.send(new PutObjectCommand({
      Bucket: bucket,
      Key: outputKey,
      Body: createReadStream(mp4Path),
      ContentLength: outputStats.size,
      ContentType: "video/mp4",
    }));
    await db.exportJob.update({
      where: { id: jobId },
      data: {
        status: ExportJobStatus.SUCCEEDED,
        stage: "complete",
        progress: 100,
        outputKey,
        error: null,
      },
    });
    console.log(`[Export worker] Job ${jobId} completed.`);
  } catch (error) {
    if (outputKey) {
      const { client, bucket } = getR2Client();
      await client.send(new DeleteObjectCommand({ Bucket: bucket, Key: outputKey })).catch((cleanupError) => {
        console.error("[Export worker] Could not remove incomplete R2 output:", cleanupError);
      });
    }
    throw error;
  } finally {
    if (temporaryDirectory) {
      await rm(temporaryDirectory, { recursive: true, force: true }).catch((error) => {
        console.error("[Export worker] Could not clean temporary files:", error);
      });
    }
  }
}

async function startWorker() {
  await db.$connect();
  const worker = new Worker<ExportJobData>(
    EXPORT_QUEUE_NAME,
    async (job) => {
      try {
        await processExport(job.data.jobId, job.data.userId);
      } catch (error) {
        const attempts = job.attemptsMade + 1;
        const terminal = error instanceof UnrecoverableError || attempts >= (job.opts.attempts ?? 1);
        const message = error instanceof UnrecoverableError
          ? error.message
          : "Video export failed. Please try again later.";
        await db.exportJob.update({
          where: { id: job.data.jobId },
          data: {
            status: terminal ? ExportJobStatus.FAILED : ExportJobStatus.QUEUED,
            stage: terminal ? "failed" : "queued",
            progress: 0,
            error: terminal ? message : null,
          },
        }).catch((updateError) => {
          console.error("[Export worker] Could not update failed job:", updateError);
        });
        console.error(`[Export worker] Job ${job.id || "unknown"} failed:`, error);
        if (error instanceof UnrecoverableError) throw error;
        throw error;
      }
    },
    { connection: createQueueRedisConnection(), concurrency },
  );

  worker.on("ready", () => {
    console.log(`[Export worker] Ready with concurrency ${concurrency}.`);
  });
  worker.on("failed", (job, error) => {
    console.error(`[Export worker] Job ${job?.id || "unknown"} failed:`, error);
  });
  worker.on("error", (error) => {
    console.error("[Export worker] Worker error:", error);
  });

  const shutdown = async () => {
    console.log("[Export worker] Shutting down.");
    await worker.close();
    await db.$disconnect();
  };
  process.once("SIGINT", () => void shutdown());
  process.once("SIGTERM", () => void shutdown());
}

startWorker().catch(async (error: unknown) => {
  console.error("[Export worker] Could not start:", error);
  await db.$disconnect();
  process.exitCode = 1;
});
