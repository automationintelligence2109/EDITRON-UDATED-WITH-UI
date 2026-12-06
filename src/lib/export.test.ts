import assert from "node:assert/strict";
import test from "node:test";
import { DEFAULT_STYLE } from "@/lib/captions";
import {
  exportRequestSchema,
  exportQueuedSchema,
  exportStatusSchema,
  getFinalizationProgress,
  getMediaContentType,
  isAllowedExternalBrollUrl,
  mapBrollAssetUrls,
  parseMediaRange,
} from "./export/types";

test("maps each B-roll clip to a unique local asset URL", () => {
  const urls = mapBrollAssetUrls([
    { id: "clip-one" },
    { id: "clip-two" },
    { id: "clip-three" },
  ], "http://127.0.0.1:3000");

  assert.deepEqual(urls, {
    "clip-one": "http://127.0.0.1:3000/media/broll-0",
    "clip-two": "http://127.0.0.1:3000/media/broll-1",
    "clip-three": "http://127.0.0.1:3000/media/broll-2",
  });
  assert.equal(new Set(Object.values(urls)).size, 3);
});

test("external B-roll allows HTTPS assets from supported providers", () => {
  assert.equal(isAllowedExternalBrollUrl("https://videos.pexels.com/video.mp4"), true);
  assert.equal(isAllowedExternalBrollUrl("https://cdn.pixabay.com/video.mp4"), true);
  assert.equal(isAllowedExternalBrollUrl("https://i.vimeocdn.com/image.jpg"), true);
});

test("external B-roll rejects non-HTTPS and untrusted hosts", () => {
  assert.equal(isAllowedExternalBrollUrl("http://videos.pexels.com/video.mp4"), false);
  assert.equal(isAllowedExternalBrollUrl("https://pexels.com.example.net/video.mp4"), false);
  assert.equal(isAllowedExternalBrollUrl("https://127.0.0.1/video.mp4"), false);
});

test("export requests require bounded duration and supported quality", () => {
  const request = {
    sourceKey: "users/hash/source/video.mp4",
    quality: "1080p",
    durationSeconds: 30,
    snapshot: {
      sourceName: "video.mp4",
      isAudio: false,
      segments: [],
      style: DEFAULT_STYLE,
      brolls: [],
      aspectRatio: 16 / 9,
      wordsPerCaption: 5,
      autoEmojiEnabled: true,
    },
  };
  assert.equal(exportRequestSchema.safeParse(request).success, true);
  assert.equal(exportRequestSchema.safeParse({ ...request, durationSeconds: 7_201 }).success, false);
  assert.equal(exportRequestSchema.safeParse({ ...request, quality: "8k" }).success, false);
});

test("export API responses validate job and completed download shapes", () => {
  assert.equal(exportQueuedSchema.safeParse({
    jobId: "7b0e22c2-2c2d-4c65-a53e-b9e06f395b1e",
    status: "QUEUED",
  }).success, true);
  assert.equal(exportStatusSchema.safeParse({
    status: "completed",
    stage: "complete",
    progress: 100,
    error: null,
    result: {
      videoUrl: "https://example.com/preview.mp4",
      downloadUrl: "https://example.com/export.mp4",
    },
  }).success, true);
  assert.equal(exportStatusSchema.safeParse({
    status: "completed",
    stage: "complete",
    progress: 100,
    error: null,
    result: null,
  }).success, false);
});

test("local media byte ranges are bounded by the asset size", () => {
  assert.deepEqual(parseMediaRange("bytes=10-20", 30), { start: 10, end: 20 });
  assert.deepEqual(parseMediaRange("bytes=-5", 30), { start: 25, end: 29 });
  assert.equal(parseMediaRange("bytes=30-", 30), null);
});

test("FFmpeg finalization progress stays between render and completion", () => {
  assert.equal(getFinalizationProgress(0, 10), 70);
  assert.equal(getFinalizationProgress(5_000_000, 10), 84);
  assert.equal(getFinalizationProgress(20_000_000, 10), 99);
});

test("media content types fall back safely for unknown file extensions", () => {
  assert.equal(getMediaContentType("video.mp4"), "video/mp4");
  assert.equal(getMediaContentType("image.png"), "image/png");
  assert.equal(getMediaContentType("asset.unknown"), "application/octet-stream");
});
