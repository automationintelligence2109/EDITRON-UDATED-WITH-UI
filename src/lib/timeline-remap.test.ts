import assert from "node:assert/strict";
import test from "node:test";
import { remapWords } from "./timeline-remap";

test("keeps original timestamps when the full source timeline is kept", () => {
  const words = [
    { word: "Hello", start: 0.25, end: 0.5 },
    { word: "there.", start: 0.6, end: 1 },
  ];

  assert.deepEqual(remapWords(words, [[0, 2]]), words);
});

test("shifts a word that follows a removed range", () => {
  assert.deepEqual(
    remapWords([{ word: "after", start: 2.25, end: 2.5 }], [[0, 1], [2, 4]]),
    [{ word: "after", start: 1.25, end: 1.5 }],
  );
});

test("keeps a word before a removed range unchanged", () => {
  assert.deepEqual(
    remapWords([{ word: "before", start: 1, end: 1.5 }], [[0, 2]]),
    [{ word: "before", start: 1, end: 1.5 }],
  );
});

test("clamps the portion of a word retained after a cut at its start", () => {
  assert.deepEqual(
    remapWords([{ word: "hello", start: 1, end: 2 }], [[1.5, 4]]),
    [{ word: "hello", start: 0, end: 0.5 }],
  );
});

test("clamps the portion of a word retained before a cut at its end", () => {
  assert.deepEqual(
    remapWords([{ word: "hello", start: 1, end: 2 }], [[0, 1.5]]),
    [{ word: "hello", start: 1, end: 1.5 }],
  );
});

test("drops words fully inside removed ranges", () => {
  assert.deepEqual(
    remapWords([{ word: "removed", start: 2, end: 3 }], [[0, 2], [3, 5]]),
    [],
  );
});

test("collapses a cut inside a word onto the joined kept timeline", () => {
  assert.deepEqual(
    remapWords(
      [{ word: "hello", start: 1, end: 3 }],
      [[0, 1.5], [2.5, 4]],
    ),
    [{ word: "hello", start: 1, end: 2 }],
  );
});

test("accounts for preceding kept ranges when remapping multiple ranges", () => {
  assert.deepEqual(
    remapWords([
      { word: "first", start: 1, end: 1.5 },
      { word: "second", start: 4.5, end: 5.5 },
    ], [[0, 2], [4, 6]]),
    [
      { word: "first", start: 1, end: 1.5 },
      { word: "second", start: 2.5, end: 3.5 },
    ],
  );
});

test("maps words on keep-range boundaries without duplicating them", () => {
  assert.deepEqual(
    remapWords([
      { word: "before", start: 1.5, end: 2 },
      { word: "after", start: 2, end: 2.5 },
    ], [[0, 2], [2, 4]]),
    [
      { word: "before", start: 1.5, end: 2 },
      { word: "after", start: 2, end: 2.5 },
    ],
  );
});

test("scales cut-timeline timestamps by the playback speed", () => {
  assert.deepEqual(
    remapWords([{ word: "quick", start: 1, end: 2 }], [[0, 4]], 2),
    [{ word: "quick", start: 0.5, end: 1 }],
  );
});

test("rejects invalid playback speeds", () => {
  assert.throws(() => remapWords([], [], 0), RangeError);
});
