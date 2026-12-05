import { execFile } from "child_process";
import { randomUUID } from "crypto";
import { createReadStream, createWriteStream } from "fs";
import { mkdtemp, rm, stat, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { extname, join } from "path";
import { promisify } from "util";
import { Readable } from "stream";
import { pipeline } from "stream/promises";
import {
  DeleteObjectCommand,
  GetObjectCommand,
  PutObjectCommand,
} from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import Replicate from "replicate";
import { getR2Client, getUserR2Prefix } from "@/lib/r2";
import { applyAutoEmojis } from "@/lib/emojis";
import { createReplicateFetch, isReplicateRateLimitError } from "@/lib/transcription/replicate-fetch";
import {
  makeFallbackMotionPlan,
  mergeMotionPlans,
  motionPlanSchema,
  parseMotionPlanText,
  type MotionPlan,
} from "@/lib/motion-graphics";
import { buildMotionPrompt } from "@/lib/motion-director-prompt";
import type { CaptionSegment } from "@/lib/captions";
import { parseWords, type WordItem } from "@/lib/transcription/parse-words";
import { remapWords, type KeepRange } from "@/lib/timeline-remap";
import type {
  TranscriptionJobData,
  TranscriptionProgress,
  TranscriptionResult,
} from "@/lib/transcription/types";

const execFileAsync = promisify(execFile);
const FFMPEG = process.env.FFMPEG_PATH || "ffmpeg";
const FFPROBE = process.env.FFPROBE_PATH || "ffprobe";
const PYTHON_BIN =
  process.env.PYTHON_BIN || (process.platform === "win32" ? "python" : "python3");
const MAX_DURATION_SECONDS = 30 * 60;
const MAX_PROCESSING_TIME_MS = 55 * 60 * 1000;
const MAX_JOB_TIME_MS = 60 * 60 * 1000;
const MAX_JOB_TIME_MESSAGE = "Video processing exceeded the 60-minute job limit.";
const REPLICATE_MODEL_INPUT_CONFIG = {
  audioField: "file_url",
  translateField: "translate",
} as const;
const INPUT_EXTENSIONS = new Set([
  ".mp4", ".mp3", ".wav", ".m4a", ".webm", ".mov", ".ogg", ".aac", ".mkv",
  ".m4v", ".3gp", ".avi",
]);

type WhisperCaption = { start: number; end: number; text: string; words: WordItem[] };

export class TranscriptionInputError extends Error {}
export class TranscriptionServiceError extends Error {}
export class TranscriptionTimeoutError extends Error {}

export type TranscriptionJobMetrics = {
  stageDurationsMs: Record<string, number>;
  replicateCalls: number;
  elapsedMs: number;
};

export async function getOrCreateCachedStep<T>(
  read: () => Promise<T | null>,
  write: (value: T) => Promise<void>,
  create: () => Promise<T>,
): Promise<T> {
  const cached = await read();
  if (cached !== null) return cached;

  const result = await create();
  await write(result);
  return result;
}

export function mergeTranscriptionJobMetrics(
  previousProgress: unknown,
  current: TranscriptionJobMetrics,
): TranscriptionJobMetrics {
  const saved = previousProgress && typeof previousProgress === "object"
    ? (previousProgress as Record<string, unknown>).transcriptionMetrics
    : null;
  const savedRecord = saved && typeof saved === "object"
    ? saved as Record<string, unknown>
    : {};
  const savedDurations = savedRecord.stageDurationsMs && typeof savedRecord.stageDurationsMs === "object"
    ? savedRecord.stageDurationsMs as Record<string, unknown>
    : {};
  const stageDurationsMs: Record<string, number> = {};
  for (const [stage, duration] of Object.entries(savedDurations)) {
    if (typeof duration === "number" && Number.isFinite(duration) && duration >= 0) {
      stageDurationsMs[stage] = duration;
    }
  }
  for (const [stage, duration] of Object.entries(current.stageDurationsMs)) {
    if (Number.isFinite(duration) && duration >= 0) {
      stageDurationsMs[stage] = (stageDurationsMs[stage] ?? 0) + duration;
    }
  }
  const savedCalls = typeof savedRecord.replicateCalls === "number" &&
    Number.isInteger(savedRecord.replicateCalls) && savedRecord.replicateCalls >= 0
    ? savedRecord.replicateCalls
    : 0;
  const savedElapsed = typeof savedRecord.elapsedMs === "number" &&
    Number.isFinite(savedRecord.elapsedMs) && savedRecord.elapsedMs >= 0
    ? savedRecord.elapsedMs
    : 0;
  return {
    stageDurationsMs,
    replicateCalls: savedCalls + current.replicateCalls,
    elapsedMs: savedElapsed + current.elapsedMs,
  };
}

export function isRetryableTranscriptionError(error: unknown): boolean {
  if (error instanceof TranscriptionServiceError) return true;

  const pending: unknown[] = [error];
  const visited = new Set<unknown>();
  while (pending.length > 0) {
    const current = pending.pop();
    if (!current || (typeof current !== "object" && typeof current !== "function") ||
      visited.has(current)) {
      continue;
    }
    visited.add(current);

    const record = current as Record<string, unknown>;
    const metadata = record.$metadata;
    const httpStatus = metadata && typeof metadata === "object"
      ? (metadata as Record<string, unknown>).httpStatusCode
      : undefined;
    const response = record.response;
    const responseStatus = response && typeof response === "object"
      ? (response as Record<string, unknown>).status
      : undefined;
    const status = record.status ?? record.statusCode ?? httpStatus ?? responseStatus;
    if (typeof status === "number" && status >= 500 && status <= 599) return true;

    const code = record.code;
    if (
      typeof code === "string" &&
      /^(ECONNRESET|ECONNREFUSED|ETIMEDOUT|EHOSTUNREACH|EHOSTDOWN|EAI_AGAIN|ENETUNREACH|EPIPE|UND_ERR_CONNECT_TIMEOUT|UND_ERR_SOCKET|P1001|P1002|P1017)$/.test(code)
    ) {
      return true;
    }
    if (record.cause) pending.push(record.cause);
  }
  return false;
}

function isReplicateModelVersion(
  value: string,
): value is `${string}/${string}` | `${string}/${string}:${string}` {
  const slash = value.indexOf("/");
  const colon = value.indexOf(":", slash + 1);
  return slash > 0 && colon > slash + 1 && colon < value.length - 1 && !/\s/.test(value);
}

function logTiming(label: string, startedAt: number) {
  console.log(`[Transcribe worker] ${label}: ${Date.now() - startedAt} ms`);
}

export function groupIntoCaptions(words: WordItem[], wordsPerCaption: number): WhisperCaption[] {
  if (!Number.isInteger(wordsPerCaption) || wordsPerCaption < 1) {
    throw new RangeError("wordsPerCaption must be a positive integer.");
  }

  const captions: WhisperCaption[] = [];
  let chunk: WordItem[] = [];

  const finishCaption = () => {
    if (chunk.length === 0) return;
    captions.push({
      start: chunk[0].start,
      end: chunk[chunk.length - 1].end,
      text: applyAutoEmojis(chunk.map((word) => word.word).join(" ")),
      words: chunk,
    });
    chunk = [];
  };

  for (let index = 0; index < words.length; index += 1) {
    const word = words[index];
    chunk.push(word);

    const nextWord = words[index + 1];
    const reachedWordLimit = chunk.length >= wordsPerCaption;
    const hasLongPause = nextWord !== undefined && nextWord.start - word.end > 0.35;
    const endsSentence = /[.!?]$/.test(word.word);
    if (reachedWordLimit || hasLongPause || endsSentence) finishCaption();
  }
  finishCaption();

  return captions;
}

async function generateAutomaticMotionPlan(
  segments: CaptionSegment[],
  duration: number,
  signal: AbortSignal,
  onReplicateCall: () => void,
): Promise<MotionPlan> {
  const fallback = makeFallbackMotionPlan(
    segments,
    duration,
    "dynamic",
  );
  const token = process.env.REPLICATE_API_TOKEN;
  const model = process.env.MOTION_GRAPHICS_MODEL || "openai/gpt-oss-20b";
  if (!token) return fallback;

  const prompt = buildMotionPrompt(segments, duration);

  try {
    const replicate = new Replicate({
      auth: token,
      fetch: createReplicateFetch((input, init) => fetch(input, {
        ...init,
        signal: init?.signal ? AbortSignal.any([init.signal, signal]) : signal,
      })),
    });
    onReplicateCall();
    const output = await replicate.run(model as `${string}/${string}` | `${string}/${string}:${string}`, {
      input: {
        prompt,
        max_tokens: 1800,
        temperature: 0.4,
        presence_penalty: 0,
        frequency_penalty: 0,
      },
    });
    const plan = parseMotionPlanText(output, duration, segments);
    if (plan.elements.length === 0) {
      console.warn(
        "[Transcribe worker] Motion AI returned no usable graphics; raw output:",
        JSON.stringify(output).slice(0, 400),
      );
      return fallback;
    }
    return mergeMotionPlans(plan, fallback, duration);
  } catch (error) {
    if (isReplicateRateLimitError(error)) {
      throw new TranscriptionServiceError("The transcription service is busy. Please wait a moment and try again.");
    }
    if (isRetryableTranscriptionError(error)) throw error;
    console.warn("[Transcribe worker] Automatic motion planning failed; using deterministic fallback.", error);
    return fallback;
  }
}

export function isMissingR2Object(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const record = error as Record<string, unknown>;
  const metadata = record.$metadata;
  const status = metadata && typeof metadata === "object"
    ? (metadata as Record<string, unknown>).httpStatusCode
    : undefined;
  return record.name === "NoSuchKey" || record.name === "NotFound" ||
    record.Code === "NoSuchKey" || status === 404;
}

export function parseCachedWords(value: unknown): ReturnType<typeof parseWords> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("The cached transcript is invalid.");
  }
  const cached = value as Record<string, unknown>;
  if (
    !Array.isArray(cached.words) ||
    (cached.timingSource !== "word" && cached.timingSource !== "estimated") ||
    (cached.language !== undefined && typeof cached.language !== "string")
  ) {
    throw new Error("The cached transcript is invalid.");
  }
  const words = cached.words.map((word) => {
    if (!word || typeof word !== "object" || Array.isArray(word)) {
      throw new Error("The cached transcript is invalid.");
    }
    const item = word as Record<string, unknown>;
    if (
      typeof item.word !== "string" ||
      !item.word.trim() ||
      typeof item.start !== "number" ||
      !Number.isFinite(item.start) ||
      typeof item.end !== "number" ||
      !Number.isFinite(item.end) ||
      item.start < 0 ||
      item.end < item.start
    ) {
      throw new Error("The cached transcript is invalid.");
    }
    return { word: item.word, start: item.start, end: item.end };
  });
  if (words.length === 0) throw new Error("The cached transcript is invalid.");
  return {
    words,
    timingSource: cached.timingSource,
    ...(typeof cached.language === "string" ? { language: cached.language } : {}),
  };
}

async function updateProgress(
  onProgress: (progress: TranscriptionProgress) => Promise<void>,
  stage: string,
  progress: number,
): Promise<void> {
  await onProgress({ stage, progress });
}

export async function processTranscriptionJob(
  job: TranscriptionJobData,
  onProgress: (progress: TranscriptionProgress) => Promise<void>,
  onMetrics?: (metrics: TranscriptionJobMetrics) => Promise<void>,
): Promise<TranscriptionResult> {
  const startedAt = Date.now();
  const metrics: TranscriptionJobMetrics = {
    stageDurationsMs: {},
    replicateCalls: 0,
    elapsedMs: 0,
  };
  const controller = new AbortController();
  const timeoutError = new TranscriptionTimeoutError(MAX_JOB_TIME_MESSAGE);
  const timeoutId = setTimeout(() => controller.abort(timeoutError), MAX_JOB_TIME_MS);
  timeoutId.unref();
  let currentStage = "starting";
  let stageStartedAt = startedAt;
  const setStage = (stage: string) => {
    metrics.stageDurationsMs[currentStage] =
      (metrics.stageDurationsMs[currentStage] ?? 0) + Date.now() - stageStartedAt;
    currentStage = stage;
    stageStartedAt = Date.now();
  };
  const assertJobActive = () => {
    if (!controller.signal.aborted && Date.now() - startedAt >= MAX_JOB_TIME_MS) {
      controller.abort(timeoutError);
    }
    if (controller.signal.aborted) {
      throw controller.signal.reason instanceof Error ? controller.signal.reason : timeoutError;
    }
  };
  const getCommandTimeout = () => {
    assertJobActive();
    const remaining = MAX_JOB_TIME_MS - (Date.now() - startedAt);
    if (remaining <= 0) {
      controller.abort(timeoutError);
      assertJobActive();
    }
    return Math.max(1, Math.min(MAX_PROCESSING_TIME_MS, remaining));
  };
  let tempDir: string | null = null;
  let inputPath = "";
  let cutOutputDir = "";
  let audioPath = "";
  let r2: ReturnType<typeof getR2Client> | null = null;
  let audioObjectKey: string | null = null;

  try {
    const extension = extname(job.sourceName).toLowerCase();
    if (!INPUT_EXTENSIONS.has(extension)) {
      throw new TranscriptionInputError("Unsupported file type.");
    }

    tempDir = await mkdtemp(join(tmpdir(), "editron-transcribe-"));
    if (!tempDir) throw new Error("Could not create temporary processing files.");
    inputPath = join(tempDir, `input${extension}`);
    cutOutputDir = join(tempDir, "cut");
    audioPath = join(tempDir, "audio.wav");

    r2 = getR2Client();
    setStage("downloading");
    await updateProgress(onProgress, "downloading", 5);
    const inputObject = await r2.client.send(new GetObjectCommand({
      Bucket: r2.bucket,
      Key: job.sourceKey,
    }), { abortSignal: controller.signal });
    if (!(inputObject.Body instanceof Readable)) {
      throw new Error("Could not read the uploaded video from storage.");
    }
    await pipeline(inputObject.Body, createWriteStream(inputPath, { flags: "wx" }), {
      signal: controller.signal,
    });

    const { stdout: durationOutput } = await execFileAsync(FFPROBE, [
      "-v", "error",
      "-show_entries", "format=duration",
      "-of", "default=noprint_wrappers=1:nokey=1",
      inputPath,
    ], {
      encoding: "utf8",
      timeout: Math.min(15_000, getCommandTimeout()),
      maxBuffer: 1024 * 1024,
      signal: controller.signal,
    });
    assertJobActive();
    const inputDuration = Number(durationOutput.trim());
    if (!Number.isFinite(inputDuration) || inputDuration <= 0) {
      throw new TranscriptionInputError("Could not read the media duration.");
    }
    if (inputDuration > MAX_DURATION_SECONDS) {
      throw new TranscriptionInputError("Videos and audio must be 30 minutes or shorter.");
    }

    const readCachedJson = async <T>(
      key: string,
      parse: (value: unknown) => T,
    ): Promise<T | null> => {
      try {
        const response = await r2!.client.send(new GetObjectCommand({
          Bucket: r2!.bucket,
          Key: key,
        }), { abortSignal: controller.signal });
        if (!response.Body) throw new Error(`R2 cache object ${key} has no body.`);
        return parse(JSON.parse(await response.Body.transformToString()) as unknown);
      } catch (error) {
        if (isMissingR2Object(error)) return null;
        throw error;
      }
    };
    const writeCachedJson = async (key: string, value: unknown): Promise<void> => {
      assertJobActive();
      await r2!.client.send(new PutObjectCommand({
        Bucket: r2!.bucket,
        Key: key,
        Body: JSON.stringify(value),
        ContentType: "application/json",
      }), { abortSignal: controller.signal });
    };
    const transcriptKey = `${getUserR2Prefix(job.userId)}transcription-cache/${job.jobId}/transcript.json`;
    setStage("transcribing");
    let transcriptCacheHit = false;
    const parsedWords = await getOrCreateCachedStep(
      async () => {
        const cached = await readCachedJson(transcriptKey, parseCachedWords);
        transcriptCacheHit = cached !== null;
        return cached;
      },
      (value) => writeCachedJson(transcriptKey, value),
      async () => {
        setStage("extracting_audio");
        await updateProgress(onProgress, "extracting_audio", 20);
        await execFileAsync(FFMPEG, [
          "-y",
          "-hide_banner",
          "-loglevel", "error",
          "-i", inputPath,
          "-map", "0:a:0",
          "-vn",
          "-sn",
          "-c:a", "pcm_s16le",
          "-ac", "1",
          "-ar", "16000",
          audioPath,
        ], {
          encoding: "utf8",
          maxBuffer: 10 * 1024 * 1024,
          timeout: getCommandTimeout(),
          signal: controller.signal,
        });
        assertJobActive();

        const audioInfo = await stat(audioPath);
        audioObjectKey = `${getUserR2Prefix(job.userId)}transcription-input/${job.jobId}.wav`;
        await r2!.client.send(new PutObjectCommand({
          Bucket: r2!.bucket,
          Key: audioObjectKey,
          Body: createReadStream(audioPath),
          ContentLength: audioInfo.size,
          ContentType: "audio/wav",
        }), { abortSignal: controller.signal });
        const audioUrl = await getSignedUrl(
          r2!.client,
          new GetObjectCommand({ Bucket: r2!.bucket, Key: audioObjectKey }),
          { expiresIn: 900 },
        );

        const replicateToken = process.env.REPLICATE_API_TOKEN;
        const replicateModelVersion = process.env.REPLICATE_MODEL_VERSION;
        if (!replicateToken) throw new Error("REPLICATE_API_TOKEN is not configured.");
        if (!replicateModelVersion || !isReplicateModelVersion(replicateModelVersion)) {
          throw new Error("REPLICATE_MODEL_VERSION is not configured.");
        }

        setStage("transcribing");
        await updateProgress(onProgress, "transcribing", 65);
        const replicate = new Replicate({
          auth: replicateToken,
          fetch: createReplicateFetch((input, init) => fetch(input, {
            ...init,
            signal: init?.signal ? AbortSignal.any([init.signal, controller.signal]) : controller.signal,
          })),
        });
        let output: unknown;
        try {
          assertJobActive();
          metrics.replicateCalls += 1;
          output = await replicate.run(replicateModelVersion, {
            input: {
              [REPLICATE_MODEL_INPUT_CONFIG.audioField]: audioUrl,
              [REPLICATE_MODEL_INPUT_CONFIG.translateField]: job.mode === "translate",
            },
          });
        } catch (error) {
          if (isReplicateRateLimitError(error)) {
            throw new TranscriptionServiceError("The transcription service is busy. Please wait a moment and try again.");
          }
          throw error;
        }
        assertJobActive();
        const result = parseWords(output);
        if (result.words.length === 0) {
          throw new TranscriptionInputError("No speech detected in this video.");
        }
        return result;
      },
    );
    assertJobActive();
    if (transcriptCacheHit) {
      await updateProgress(onProgress, "transcribing", 65);
    }
    if (parsedWords.timingSource === "estimated") {
      console.warn(
        "[Transcribe worker] Replicate returned no word-level timestamps; estimated word timings by evenly spreading segment timings.",
      );
    }
    const words = parsedWords.words;
    if (words.length === 0) {
      throw new TranscriptionInputError("No speech detected in this video.");
    }

    const wordsFilePath = join(tempDir, "transcript-words.json");
    await writeFile(wordsFilePath, JSON.stringify(words), {
      encoding: "utf8",
      flag: "wx",
    });

    setStage("cutting");
    await updateProgress(onProgress, "cutting", 72);
    const cutBridgePath = join(process.cwd(), "src", "backend", "cut_engine", "bridge.py");
    const trimPreset =
      job.trimPreset === "off" || job.trimPreset === "natural" || job.trimPreset === "tight"
        ? job.trimPreset
        : "natural";
    const { stdout: cutStdout } = await execFileAsync(
      PYTHON_BIN,
      [
        cutBridgePath,
        inputPath,
        cutOutputDir,
        "--words",
        wordsFilePath,
        "--preset",
        trimPreset,
        "--language",
        parsedWords.language ?? "",
      ],
      {
        env: { ...process.env, PYTHONUNBUFFERED: "1" },
        encoding: "utf8",
        maxBuffer: 10 * 1024 * 1024,
        timeout: getCommandTimeout(),
        signal: controller.signal,
      },
    );
    assertJobActive();

    let parsedCutResult: unknown;
    try {
      parsedCutResult = JSON.parse(cutStdout.trim().split("\n").pop() || "");
    } catch {
      throw new Error("The video processor returned invalid output.");
    }
    if (
      !parsedCutResult ||
      typeof parsedCutResult !== "object" ||
      Array.isArray(parsedCutResult)
    ) {
      throw new Error("The video processor returned invalid output.");
    }
    const cutResult = parsedCutResult as {
      success?: unknown;
      output_path?: unknown;
      error?: unknown;
      cut_plan?: { keep?: unknown };
      denoise?: {
        applied?: unknown;
        status?: unknown;
      };
    };
    if (cutResult.success !== true || typeof cutResult.output_path !== "string") {
      const errorMessage = typeof cutResult.error === "string" ? cutResult.error : "";
      throw new Error(errorMessage || "The video processor failed.");
    }
    if (!Array.isArray(cutResult.cut_plan?.keep)) {
      throw new Error("The video processor returned invalid keep ranges.");
    }
    const keepRanges: KeepRange[] = cutResult.cut_plan.keep.map((range: unknown) => {
      if (
        !Array.isArray(range) ||
        range.length !== 2 ||
        typeof range[0] !== "number" ||
        typeof range[1] !== "number" ||
        !Number.isFinite(range[0]) ||
        !Number.isFinite(range[1]) ||
        range[0] < 0 ||
        range[1] < range[0]
      ) {
        throw new Error("The video processor returned invalid keep ranges.");
      }
      return [range[0], range[1]];
    });
    const outputPath = cutResult.output_path;
    const { stdout: processedDurationOutput } = await execFileAsync(
      FFPROBE,
      [
        "-v", "error",
        "-show_entries", "format=duration",
        "-of", "default=noprint_wrappers=1:nokey=1",
        outputPath,
      ],
      {
        encoding: "utf8",
        timeout: Math.min(15_000, getCommandTimeout()),
        maxBuffer: 1024 * 1024,
        signal: controller.signal,
      },
    );
    assertJobActive();
    const motionDuration = Number(processedDurationOutput.trim());
    if (!Number.isFinite(motionDuration) || motionDuration <= 0) {
      throw new Error("Could not read the processed video duration.");
    }

    const denoiseApplied =
      typeof cutResult.denoise?.applied === "boolean"
        ? cutResult.denoise.applied
        : false;
    const denoiseStatus =
      typeof cutResult.denoise?.status === "string"
        ? cutResult.denoise.status
        : "unknown";
    if (denoiseApplied) {
      console.log("[Transcribe worker] DeepFilterNet noise reduction applied.");
    } else {
      console.warn(
        `[Transcribe worker] DeepFilterNet fallback used (${denoiseStatus}).`,
      );
    }

    const remappedWords = remapWords(words, keepRanges);
    if (remappedWords.length === 0) {
      throw new TranscriptionInputError("No speech remains after automatic trimming.");
    }
    const captions = groupIntoCaptions(remappedWords, job.wordsPerCaption).map((caption, index) => ({
      id: `${job.jobId}-${index}`,
      start: caption.start,
      end: caption.end,
      text: caption.text,
      words: caption.words,
    }));
    setStage("planning_motion");
    await updateProgress(onProgress, "planning_motion", 82);
    const motionPlanKey =
      `${getUserR2Prefix(job.userId)}transcription-cache/${job.jobId}/motion-plan.json`;
    const motionPlan = await getOrCreateCachedStep(
      () => readCachedJson(motionPlanKey, (value) => motionPlanSchema.parse(value)),
      (value) => writeCachedJson(motionPlanKey, value),
      () => generateAutomaticMotionPlan(
        captions,
        motionDuration,
        controller.signal,
        () => {
          metrics.replicateCalls += 1;
        },
      ),
    );
    assertJobActive();
    console.log(
      `[Transcribe worker] Motion plan: ${motionPlan.source}, ${motionPlan.elements.length} graphic(s).`,
    );
    setStage("saving_video");
    await updateProgress(onProgress, "saving_video", 92);
    const processedVideoInfo = await stat(outputPath);
    const resultSourceKey = `${getUserR2Prefix(job.userId)}source/${job.jobId}.mp4`;
    await r2.client.send(new PutObjectCommand({
      Bucket: r2.bucket,
      Key: resultSourceKey,
      Body: createReadStream(outputPath),
      ContentLength: processedVideoInfo.size,
      ContentType: "video/mp4",
    }), { abortSignal: controller.signal });
    assertJobActive();

    setStage("complete");
    await updateProgress(onProgress, "complete", 100);
    return {
      captions,
      captionCount: captions.length,
      mode: job.mode,
      sourceKey: resultSourceKey,
      elapsedMs: Date.now() - startedAt,
      timingSource: parsedWords.timingSource,
      denoiseApplied,
      denoiseStatus,
      motionGraphics: motionPlan.elements,
      motionSource: motionPlan.source,
      motionIntensity: "balanced",
    };
  } finally {
    clearTimeout(timeoutId);
    if (audioObjectKey && r2) {
      await r2.client.send(new DeleteObjectCommand({
        Bucket: r2.bucket,
        Key: audioObjectKey,
      })).catch((error) => {
        console.error("[Transcribe worker] Could not delete temporary audio:", error);
      });
    }
    if (tempDir) {
      await rm(tempDir, { recursive: true, force: true }).catch((error) => {
        console.error("[Transcribe worker] Could not remove temporary files:", error);
      });
    }
    metrics.stageDurationsMs[currentStage] =
      (metrics.stageDurationsMs[currentStage] ?? 0) + Date.now() - stageStartedAt;
    metrics.elapsedMs = Date.now() - startedAt;
    await onMetrics?.(metrics);
  }
}
