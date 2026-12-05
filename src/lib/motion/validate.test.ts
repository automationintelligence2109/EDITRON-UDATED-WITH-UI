import assert from "node:assert/strict";
import test from "node:test";
import { validateMotionPicks } from "./validate";
import type { Word } from "./types";

function makeWords(
  tokens: string[],
  startAt = 0,
  step = 1,
): Word[] {
  return tokens.map((word, index) => ({
    word,
    start: startAt + index * step,
    end: startAt + index * step + 0.4,
  }));
}

function pick(
  word_start: number,
  word_end: number,
  template: "keyword" | "stat" | "hook" = "keyword",
  confidence = 0.9,
) {
  return { word_start, word_end, template, confidence };
}

test("returns an empty plan for malformed JSON, garbage, and empty picks", () => {
  const words = makeWords(["A", "useful", "phrase"]);

  assert.deepEqual(validateMotionPicks("{not json", words, 30), []);
  assert.deepEqual(validateMotionPicks({ garbage: true }, words, 30), []);
  assert.deepEqual(validateMotionPicks('{"picks":[]}', words, 30), []);
});

test("silently drops malformed picks while deriving text and timing from words", () => {
  const words = makeWords(["This", "is", "the", "claim"], 1);
  const result = validateMotionPicks({
    picks: [
      null,
      { ...pick(0, 1), confidence: "high" },
      pick(1, 3),
      pick(0, 3),
      pick(0, 1),
    ],
  }, words, 30);

  assert.equal(result.length, 1);
  assert.equal(result[0].text, "is the claim");
  assert.equal(result[0].start, 2);
  assert.equal(result[0].end, 4.2);
});

test("enforces pick budget from cut duration and caps it at six", () => {
  const shortWords = makeWords(["first", "second"], 0, 5);
  const mediumWords = makeWords(Array.from({ length: 8 }, (_, index) => `word${index}`), 0, 4.5);
  const longWords = makeWords(Array.from({ length: 12 }, (_, index) => `word${index}`), 0, 8);

  assert.equal(validateMotionPicks({ picks: [pick(0, 0)] }, shortWords, 9.9).length, 0);
  assert.equal(validateMotionPicks({ picks: [pick(0, 0), pick(1, 1)] }, shortWords, 12).length, 1);
  assert.equal(validateMotionPicks({
    picks: mediumWords.map((_, index) => pick(index, index)),
  }, mediumWords, 33).length, 3);
  assert.equal(validateMotionPicks({
    picks: longWords.map((_, index) => pick(index, index)),
  }, longWords, 100).length, 6);
});

test("uses the minimum confidence setting and defaults to 0.7", () => {
  const previous = process.env.MOTION_MIN_CONFIDENCE;
  delete process.env.MOTION_MIN_CONFIDENCE;
  try {
    const words = makeWords(["strong", "phrase"]);
    assert.equal(validateMotionPicks({ picks: [pick(0, 0, "keyword", 0.69)] }, words, 20).length, 0);
    assert.equal(validateMotionPicks({ picks: [pick(0, 0, "keyword", 0.7)] }, words, 20).length, 1);
    process.env.MOTION_MIN_CONFIDENCE = "0.8";
    assert.equal(validateMotionPicks({ picks: [pick(0, 0, "keyword", 0.79)] }, words, 20).length, 0);
  } finally {
    if (previous === undefined) delete process.env.MOTION_MIN_CONFIDENCE;
    else process.env.MOTION_MIN_CONFIDENCE = previous;
  }
});

test("uses the minimum gap and keeps the higher-confidence pick on conflict", () => {
  const previous = process.env.MOTION_MIN_GAP_S;
  delete process.env.MOTION_MIN_GAP_S;
  try {
    const words = makeWords(["first", "phrase", "second", "phrase"], 0, 2);
    const result = validateMotionPicks({
      picks: [
        pick(0, 1, "keyword", 0.8),
        pick(2, 3, "keyword", 0.95),
      ],
    }, words, 30);

    assert.equal(result.length, 1);
    assert.equal(result[0].text, "second phrase");
    process.env.MOTION_MIN_GAP_S = "1";
    assert.equal(validateMotionPicks({
      picks: [pick(0, 1), pick(2, 3)],
    }, words, 30).length, 2);
  } finally {
    if (previous === undefined) delete process.env.MOTION_MIN_GAP_S;
    else process.env.MOTION_MIN_GAP_S = previous;
  }
});

test("enforces template word counts and numeric content for stats", () => {
  const words = makeWords([
    "alpha", "beta", "gamma", "delta",
    "one", "two", "three", "four", "five", "six",
  ], 0, 4);
  const previous = process.env.MOTION_MIN_GAP_S;
  process.env.MOTION_MIN_GAP_S = "0";
  try {
    const result = validateMotionPicks({
      picks: [
        pick(0, 3),
        pick(0, 0, "hook"),
        pick(0, 6, "hook"),
        pick(0, 2),
        pick(0, 1, "stat"),
        pick(4, 7, "stat"),
        pick(4, 8, "stat"),
      ],
    }, words, 40);

    assert.deepEqual(result.map((element) => element.text), ["alpha beta gamma", "one two three four"]);

    const acceptedStats = [
      ["5", "lakh"],
      ["₹500"],
      ["20%"],
      ["percent"],
      ["lakhs"],
      ["crore"],
      ["crores"],
      ["thousand"],
      ["million"],
      ["billion"],
      ["०९"],
      ["౦౯"],
    ];
    for (const statWords of acceptedStats) {
      assert.equal(
        validateMotionPicks(
          { picks: [pick(0, statWords.length - 1, "stat")] },
          makeWords(statWords),
          20,
        ).length,
        1,
        `expected ${statWords.join(" ")} to pass stat validation`,
      );
    }
    assert.deepEqual(validateMotionPicks({
      picks: [pick(0, 1, "stat")],
    }, makeWords(["business", "growth"]), 20), []);
  } finally {
    if (previous === undefined) delete process.env.MOTION_MIN_GAP_S;
    else process.env.MOTION_MIN_GAP_S = previous;
  }
});

test("requires hooks to be strong and spoken before 2.5 seconds, with at most one", () => {
  const words: Word[] = [
    { word: "A", start: 0.2, end: 0.3 },
    { word: "hook", start: 0.3, end: 0.5 },
    { word: "Another", start: 2.2, end: 2.3 },
    { word: "opening", start: 2.3, end: 2.5 },
    { word: "Late", start: 2.5, end: 2.7 },
    { word: "hook", start: 2.7, end: 2.9 },
  ];
  const previous = process.env.MOTION_MIN_GAP_S;
  process.env.MOTION_MIN_GAP_S = "0";
  try {
    const result = validateMotionPicks({
      picks: [
        pick(0, 1, "hook", 0.84),
        pick(0, 1, "hook", 0.95),
        pick(2, 3, "hook", 0.99),
        pick(4, 5, "hook", 1),
      ],
    }, words, 30);

    assert.equal(result.length, 1);
    assert.equal(result[0].template, "hook");
    assert.equal(result[0].text, "Another opening");
    assert.equal(result[0].position, "top-center");
  } finally {
    if (previous === undefined) delete process.env.MOTION_MIN_GAP_S;
    else process.env.MOTION_MIN_GAP_S = previous;
  }
});

test("allows a one-word keyword but requires hooks to contain two words", () => {
  const words = makeWords(["Keyword", "Hook", "words"]);
  const previous = process.env.MOTION_MIN_GAP_S;
  process.env.MOTION_MIN_GAP_S = "0";
  try {
    const result = validateMotionPicks({
      picks: [pick(0, 0), pick(1, 1, "hook"), pick(1, 2, "hook")],
    }, words, 30);

    assert.deepEqual(result.map((element) => element.text), ["Keyword", "Hook words"]);
  } finally {
    if (previous === undefined) delete process.env.MOTION_MIN_GAP_S;
    else process.env.MOTION_MIN_GAP_S = previous;
  }
});

test("enforces no more than one stat in any 15-second window", () => {
  const words = makeWords(["10", "x", "20", "x"], 0, 6);
  const result = validateMotionPicks({
    picks: [
      pick(0, 0, "stat", 0.8),
      pick(2, 2, "stat", 0.95),
    ],
  }, words, 30);

  assert.deepEqual(result.map((element) => element.text), ["20"]);
});

test("rejects out-of-range and reversed word indices", () => {
  const words = makeWords(["first", "second"]);
  assert.deepEqual(validateMotionPicks({
    picks: [pick(0, 2), pick(1, 0), pick(2, 2)],
  }, words, 20), []);
});

test("clamps element duration to 0.9-2.2 seconds", () => {
  const words: Word[] = [
    { word: "short", start: 0, end: 0.1 },
    { word: "long", start: 5, end: 9 },
  ];
  const result = validateMotionPicks({
    picks: [pick(0, 0), pick(1, 1)],
  }, words, 30);

  assert.deepEqual(result.map((element) => element.end - element.start), [0.9, 2.2]);
});

test("warns and returns no picks when the transcript exceeds cut duration by over 0.5 seconds", () => {
  const originalWarn = console.warn;
  const warnings: string[] = [];
  console.warn = (message?: unknown) => warnings.push(String(message));
  try {
    const result = validateMotionPicks(
      { picks: [pick(0, 0)] },
      [{ word: "late", start: 10, end: 10.51 }],
      10,
    );

    assert.deepEqual(result, []);
    assert.equal(warnings.length, 1);
    assert.match(warnings[0], /more than 0\.5s beyond/);
  } finally {
    console.warn = originalWarn;
  }
});

test("accepts transcript timing within the 0.5-second sanity tolerance", () => {
  const result = validateMotionPicks(
    { picks: [pick(0, 0)] },
    [{ word: "near", start: 9.8, end: 10.5 }],
    10,
  );

  assert.equal(result.length, 1);
});
