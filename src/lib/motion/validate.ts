import { z } from "zod";
import type { MotionElement, Pick, Template, Word } from "./types";

const pickSchema = z.object({
  word_start: z.number().int().nonnegative(),
  word_end: z.number().int().nonnegative(),
  template: z.enum(["keyword", "stat", "hook"]),
  confidence: z.number().finite().min(0).max(1),
});

const picksSchema = z.object({
  picks: z.array(z.unknown()),
});

const NUMBER_WORD_PATTERN =
  /(?:\p{N}|[₹%]|\b(?:zero|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred|thousand|million|billion|trillion|first|second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth|dozen|half|percent|lakh|lakhs|crore|crores)\b)/iu;

const MIN_ELEMENT_DURATION_S = 0.9;
const MAX_ELEMENT_DURATION_S = 2.2;
const ELEMENT_DURATION_PADDING_S = 0.4;
const MAX_PICKS = 6;
const HOOK_MIN_CONFIDENCE = 0.85;
const HOOK_MAX_START_S = 2.5;
const MAX_HOOKS = 1;
const STAT_MIN_GAP_S = 15;
const TIMING_TOLERANCE_S = 0.5;

function readNonNegativeEnv(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw.trim() === "") return fallback;

  const value = Number(raw);
  return Number.isFinite(value) && value >= 0 ? value : fallback;
}

function getMinimumConfidence(): number {
  return Math.min(1, readNonNegativeEnv("MOTION_MIN_CONFIDENCE", 0.7));
}

function getMinimumGap(): number {
  return readNonNegativeEnv("MOTION_MIN_GAP_S", 4);
}

function parsePicks(value: unknown): unknown[] {
  let parsed = value;
  if (typeof value === "string") {
    try {
      parsed = JSON.parse(value);
    } catch {
      return [];
    }
  }

  const result = picksSchema.safeParse(parsed);
  return result.success ? result.data.picks : [];
}

function hasExpectedWordCount(template: Template, wordCount: number): boolean {
  switch (template) {
    case "keyword":
      return wordCount >= 1 && wordCount <= 3;
    case "hook":
      return wordCount >= 2 && wordCount <= 6;
    case "stat":
      return wordCount >= 1 && wordCount <= 4;
  }
}

function conflictsWithMinimumGap(
  candidate: MotionElement,
  accepted: readonly { element: MotionElement; confidence: number }[],
  minimumGap: number,
): boolean {
  return accepted.some(({ element }) =>
    candidate.start < element.end + minimumGap &&
    candidate.end + minimumGap > element.start,
  );
}

export function validateMotionPicks(
  value: unknown,
  words: readonly Word[],
  cutDuration: number,
): MotionElement[] {
  if (!Number.isFinite(cutDuration) || cutDuration <= 0 || words.length === 0) {
    return [];
  }

  const lastWordEnd = words[words.length - 1].end;
  if (!Number.isFinite(lastWordEnd)) return [];
  if (lastWordEnd > cutDuration + TIMING_TOLERANCE_S) {
    console.warn(
      `[Motion] Last transcript word ends at ${lastWordEnd.toFixed(3)}s, ` +
      `more than ${TIMING_TOLERANCE_S}s beyond the ${cutDuration.toFixed(3)}s cut video; skipping graphics.`,
    );
    return [];
  }

  const budget = Math.max(0, Math.min(MAX_PICKS, Math.floor(cutDuration / 10)));
  if (budget === 0) return [];

  const minimumConfidence = getMinimumConfidence();
  const minimumGap = getMinimumGap();
  const candidates: Array<{ element: MotionElement; confidence: number }> = [];

  for (const rawPick of parsePicks(value)) {
    const result = pickSchema.safeParse(rawPick);
    if (!result.success) continue;

    const pick: Pick = result.data;
    if (pick.word_end < pick.word_start || pick.word_end >= words.length) continue;

    const selectedWords = words.slice(pick.word_start, pick.word_end + 1);
    if (selectedWords.some((word) =>
      !word.word.trim() ||
      !Number.isFinite(word.start) ||
      !Number.isFinite(word.end) ||
      word.start < 0 ||
      word.end < word.start,
    )) {
      continue;
    }

    const wordCount = selectedWords.length;
    if (!hasExpectedWordCount(pick.template, wordCount)) continue;

    const firstWord = selectedWords[0];
    const lastWord = selectedWords[wordCount - 1];
    if (pick.template === "stat" &&
      !selectedWords.some((word) => NUMBER_WORD_PATTERN.test(word.word))) {
      continue;
    }
    if (pick.confidence < minimumConfidence) continue;
    if (pick.template === "hook" &&
      (pick.confidence < HOOK_MIN_CONFIDENCE || firstWord.start >= HOOK_MAX_START_S)) {
      continue;
    }

    const duration = Math.max(
      MIN_ELEMENT_DURATION_S,
      Math.min(
        MAX_ELEMENT_DURATION_S,
        lastWord.end - firstWord.start + ELEMENT_DURATION_PADDING_S,
      ),
    );
    candidates.push({
      element: {
        id: `motion-${pick.template}-${pick.word_start}-${pick.word_end}`,
        template: pick.template,
        text: selectedWords.map((word) => word.word).join(" "),
        start: firstWord.start,
        end: firstWord.start + duration,
        position: pick.template === "hook" ? "top-center" : "top-left",
      },
      confidence: pick.confidence,
    });
  }

  candidates.sort((left, right) => right.confidence - left.confidence);

  const accepted: Array<{ element: MotionElement; confidence: number }> = [];
  for (const candidate of candidates) {
    if (accepted.length >= budget) break;
    if (conflictsWithMinimumGap(candidate.element, accepted, minimumGap)) continue;
    if (candidate.element.template === "hook" &&
      accepted.filter(({ element }) => element.template === "hook").length >= MAX_HOOKS) {
      continue;
    }
    if (candidate.element.template === "stat" &&
      accepted.some(({ element }) =>
        element.template === "stat" &&
        Math.abs(candidate.element.start - element.start) < STAT_MIN_GAP_S,
      )) {
      continue;
    }
    accepted.push(candidate);
  }

  return accepted
    .map(({ element }) => element)
    .sort((left, right) => left.start - right.start);
}
