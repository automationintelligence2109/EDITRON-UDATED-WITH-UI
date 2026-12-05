import assert from "node:assert/strict";
import test from "node:test";
import { parseWords } from "./parse-words";

test("parses real word timings nested inside segments", () => {
  const fixture = {
    segments: [{
      start: 325.13,
      end: 329.29,
      text: "I mean, there's been folks.",
      words: [
        { word: " I", start: 325.13, end: 325.13, speaker: "SPEAKER_00", probability: 0.95 },
        { word: " mean,", start: 325.13, end: 325.23, speaker: "SPEAKER_00", probability: 1 },
      ],
    }],
    language: "en",
    num_speakers: 1,
  };

  assert.deepEqual(parseWords(fixture), {
    words: [
      { word: "I", start: 325.13, end: 325.13 },
      { word: "mean,", start: 325.13, end: 325.23 },
    ],
    timingSource: "word",
    language: "en",
  });
});

test("parses real word timings from a flat words array", () => {
  const fixture = {
    words: [
      { word: "Hello", start: 0.1, end: 0.4 },
      { word: "there.", start: 0.42, end: 0.8 },
    ],
  };

  assert.deepEqual(parseWords(fixture), {
    words: [
      { word: "Hello", start: 0.1, end: 0.4 },
      { word: "there.", start: 0.42, end: 0.8 },
    ],
    timingSource: "word",
  });
});

test("estimates timings from segment-only output", () => {
  const fixture = {
    segments: [{ start: 1, end: 3, text: "hello there" }],
  };

  assert.deepEqual(parseWords(fixture), {
    words: [
      { word: "hello", start: 1, end: 2 },
      { word: "there", start: 2, end: 3 },
    ],
    timingSource: "estimated",
  });
});

test("sorts words, trims tokens, drops empty tokens, and clamps overlaps", () => {
  const fixture = {
    segments: [{
      words: [
        { word: " second ", start: 1, end: 1.6 },
        { word: " first ", start: 0, end: 1.2 },
        { word: "  ", start: 1.1, end: 1.2 },
        { word: "third", start: 1.7, end: 1.5 },
      ],
    }],
  };

  assert.deepEqual(parseWords(fixture), {
    words: [
      { word: "first", start: 0, end: 1.2 },
      { word: "second", start: 1.2, end: 1.6 },
      { word: "third", start: 1.7, end: 1.7 },
    ],
    timingSource: "word",
  });
});

test("returns no words for empty output and marks timing as estimated", () => {
  assert.deepEqual(parseWords({}), { words: [], timingSource: "estimated" });
});

test("preserves normalized language metadata from nested transcription output", () => {
  assert.deepEqual(
    parseWords({
      output: {
        words: [{ word: "Hello", start: 0, end: 0.3 }],
        language: "EN-us",
      },
    }),
    {
      words: [{ word: "Hello", start: 0, end: 0.3 }],
      timingSource: "word",
      language: "en-us",
    },
  );
});
