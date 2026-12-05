import assert from "node:assert/strict";
import test from "node:test";
import {
  getOrCreateCachedStep,
  groupIntoCaptions,
  isMissingR2Object,
  isRetryableTranscriptionError,
  mergeTranscriptionJobMetrics,
  parseCachedWords,
  TranscriptionServiceError,
} from "./processor";

test("a retry after a transient cut failure reuses the cached transcript", async () => {
  let transcriptCache: { text: string } | null = null;
  let transcriptionCalls = 0;
  let cutCalls = 0;
  const runAttempt = async () => {
    const transcript = await getOrCreateCachedStep(
      async () => transcriptCache,
      async (value) => {
        transcriptCache = value;
      },
      async () => {
        transcriptionCalls += 1;
        return { text: "cached transcript" };
      },
    );

    cutCalls += 1;
    if (cutCalls === 1) {
      throw Object.assign(new Error("temporary cut dependency failure"), {
        code: "ECONNRESET",
      });
    }
    return transcript;
  };

  await assert.rejects(runAttempt, isRetryableTranscriptionError);
  assert.deepEqual(await runAttempt(), { text: "cached transcript" });
  assert.equal(transcriptionCalls, 1);
  assert.equal(cutCalls, 2);
});

test("only transient errors are retryable", () => {
  assert.equal(isRetryableTranscriptionError(Object.assign(new Error("offline"), {
    code: "ETIMEDOUT",
  })), true);
  assert.equal(isRetryableTranscriptionError(Object.assign(new Error("server error"), {
    $metadata: { httpStatusCode: 503 },
  })), true);
  assert.equal(isRetryableTranscriptionError(new TranscriptionServiceError("rate limited")), true);
  assert.equal(isRetryableTranscriptionError(Object.assign(new Error("bad request"), {
    statusCode: 400,
  })), false);
  assert.equal(isRetryableTranscriptionError(new Error("permanent failure")), false);
});

test("recognizes missing R2 cache objects without hiding other errors", () => {
  assert.equal(isMissingR2Object({ name: "NoSuchKey" }), true);
  assert.equal(isMissingR2Object({ $metadata: { httpStatusCode: 404 } }), true);
  assert.equal(isMissingR2Object({ $metadata: { httpStatusCode: 403 } }), false);
});

test("validates transcript cache contents", () => {
  assert.deepEqual(parseCachedWords({
    words: [{ word: "Hello", start: 0, end: 0.5 }],
    timingSource: "estimated",
    language: "en",
  }), {
    words: [{ word: "Hello", start: 0, end: 0.5 }],
    timingSource: "estimated",
    language: "en",
  });
  assert.throws(() => parseCachedWords({
    words: [{ word: "bad", start: 2, end: 1 }],
    timingSource: "word",
  }), /cached transcript is invalid/);
});

test("aggregates stage timing and Replicate calls across attempts", () => {
  assert.deepEqual(mergeTranscriptionJobMetrics({
    transcriptionMetrics: {
      stageDurationsMs: { transcribing: 30, cutting: 20 },
      replicateCalls: 1,
      elapsedMs: 50,
    },
  }, {
    stageDurationsMs: { transcribing: 2, cutting: 10 },
    replicateCalls: 0,
    elapsedMs: 12,
  }), {
    stageDurationsMs: { transcribing: 32, cutting: 30 },
    replicateCalls: 1,
    elapsedMs: 62,
  });
});

test("starts captions at the word limit", () => {
  const words = [
    { word: "One", start: 0, end: 0.2 },
    { word: "two", start: 0.2, end: 0.4 },
    { word: "three", start: 0.4, end: 0.6 },
  ];

  assert.deepEqual(
    groupIntoCaptions(words, 2).map((caption) => caption.words.map((word) => word.word)),
    [["One", "two"], ["three"]],
  );
});

test("starts a caption after a gap greater than 0.35 seconds", () => {
  const words = [
    { word: "Before", start: 0, end: 0.2 },
    { word: "after", start: 0.551, end: 0.8 },
  ];

  assert.deepEqual(
    groupIntoCaptions(words, 5).map((caption) => caption.words.map((word) => word.word)),
    [["Before"], ["after"]],
  );
});

test("keeps a caption together when the gap is exactly 0.35 seconds", () => {
  const words = [
    { word: "Before", start: 0, end: 0.25 },
    { word: "after", start: 0.6, end: 0.8 },
  ];

  assert.equal(0.6 - 0.25, 0.35);
  assert.deepEqual(
    groupIntoCaptions(words, 5).map((caption) => caption.words.map((word) => word.word)),
    [["Before", "after"]],
  );
});

test("starts a caption after sentence-ending punctuation", () => {
  const words = [
    { word: "Done.", start: 0, end: 0.3 },
    { word: "Next", start: 0.3, end: 0.5 },
    { word: "question?", start: 0.5, end: 0.8 },
    { word: "Last!", start: 0.8, end: 1 },
  ];

  assert.deepEqual(
    groupIntoCaptions(words, 5).map((caption) => caption.words.map((word) => word.word)),
    [["Done."], ["Next", "question?"], ["Last!"]],
  );
});
