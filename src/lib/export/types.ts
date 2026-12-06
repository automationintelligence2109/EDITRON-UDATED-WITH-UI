import { z } from "zod";
import type { BRollClip } from "@/lib/broll";
import type { CaptionSegment, CaptionStyle } from "@/lib/captions";
import { projectSnapshotSchema } from "@/lib/project-state";

export const EXPORT_QUALITIES = ["480p", "720p", "1080p", "4k"] as const;

export const exportRequestSchema = z.object({
  sourceKey: z.string().min(1).max(1_000),
  quality: z.enum(EXPORT_QUALITIES),
  durationSeconds: z.number().finite().positive().max(7_200),
  snapshot: projectSnapshotSchema,
});

export type ExportRequest = z.infer<typeof exportRequestSchema>;

export function mapBrollAssetUrls(
  clips: readonly { id: string }[],
  baseUrl: string,
): Record<string, string> {
  return Object.fromEntries(
    clips.map((clip, index) => [clip.id, `${baseUrl}/media/broll-${index}`]),
  );
}

export const exportStatusSchema = z.object({
  status: z.enum(["queued", "processing", "completed", "failed"]),
  stage: z.string(),
  progress: z.number().int().min(0).max(100),
  error: z.string().nullable(),
  result: z.object({
    videoUrl: z.string().url(),
    downloadUrl: z.string().url(),
  }).nullable(),
}).superRefine((status, context) => {
  if (status.status === "completed" && !status.result) {
    context.addIssue({
      code: "custom",
      message: "A completed export must include its result URLs.",
      path: ["result"],
    });
  }
});

export const exportQueuedSchema = z.object({
  jobId: z.string().uuid(),
  status: z.literal("QUEUED"),
});

export type BrowserExportPayload = {
  sourceUrl: string;
  brollUrls: Record<string, string>;
  segments: CaptionSegment[];
  style: CaptionStyle;
  brolls: BRollClip[];
  brollTransitionsEnabled: boolean;
  quality: (typeof EXPORT_QUALITIES)[number];
  durationSeconds: number;
  resultUrl: string;
};

declare global {
  interface Window {
    editronExportReady?: boolean;
    startEditronExport?: (payload: BrowserExportPayload) => Promise<void>;
    reportEditronProgress?: (progress: number) => Promise<void>;
  }
}

export type ExportJobData = {
  jobId: string;
  userId: string;
};

const ALLOWED_BROLL_HOSTS = [
  "pexels.com",
  "pixabay.com",
  "vimeocdn.com",
];

export function isAllowedExternalBrollUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === "https:" &&
      !url.username &&
      !url.password &&
      (url.port === "" || url.port === "443") &&
      ALLOWED_BROLL_HOSTS.some((host) =>
        url.hostname === host || url.hostname.endsWith(`.${host}`),
      );
  } catch {
    return false;
  }
}

export function parseMediaRange(
  header: string | null,
  size: number,
): { start: number; end: number } | null {
  if (!header || !Number.isSafeInteger(size) || size <= 0) return null;
  const match = /^bytes=(\d*)-(\d*)$/.exec(header);
  if (!match || (!match[1] && !match[2])) return null;

  const start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]));
  const end = match[1] && match[2] ? Number(match[2]) : size - 1;
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || end < start || start >= size) {
    return null;
  }
  return { start, end: Math.min(end, size - 1) };
}

export function getFinalizationProgress(outTimeMs: number, durationSeconds: number): number {
  if (!Number.isFinite(outTimeMs) || !Number.isFinite(durationSeconds) || durationSeconds <= 0) {
    return 70;
  }
  return Math.max(70, Math.min(99, 70 + Math.floor((outTimeMs / (durationSeconds * 1_000_000)) * 29)));
}

export function getMediaContentType(key: string, fallback = "application/octet-stream"): string {
  const extension = key.toLowerCase().split(".").pop();
  const contentTypes: Record<string, string> = {
    mp4: "video/mp4",
    m4v: "video/mp4",
    mov: "video/quicktime",
    webm: "video/webm",
    jpg: "image/jpeg",
    jpeg: "image/jpeg",
    png: "image/png",
  };
  return extension ? contentTypes[extension] ?? fallback : fallback;
}
