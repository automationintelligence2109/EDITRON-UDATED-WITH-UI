import type { TimingSource } from "./types";

export type WordItem = { word: string; start: number; end: number };
export type ParsedWords = {
  words: WordItem[];
  timingSource: TimingSource;
  language?: string;
};

type JsonRecord = Record<string, unknown>;

function asRecord(value: unknown): JsonRecord | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? value as JsonRecord
    : null;
}

function asFiniteNumber(value: unknown): number | null {
  if (typeof value !== "number" && typeof value !== "string") return null;
  if (typeof value === "string" && !value.trim()) return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function getWordText(item: JsonRecord): string {
  const value = typeof item.word === "string" ? item.word : item.text;
  return typeof value === "string" ? value.trim() : "";
}

function parseTimedWord(value: unknown): WordItem | null {
  const item = asRecord(value);
  if (!item) return null;

  const word = getWordText(item);
  const rawStart = asFiniteNumber(item.start);
  const rawEnd = asFiniteNumber(item.end);
  if (!word || rawStart === null || rawEnd === null) return null;

  const start = Math.max(0, rawStart);
  return { word, start, end: Math.max(start, rawEnd) };
}

function normalizeWords(words: WordItem[]): WordItem[] {
  const sorted = words.toSorted((left, right) => left.start - right.start);
  let previousEnd = 0;

  return sorted.map((word, index) => {
    const start = index === 0 ? word.start : Math.max(word.start, previousEnd);
    const end = Math.max(start, word.end);
    previousEnd = end;
    return { ...word, start, end };
  });
}

function spreadSegmentText(
  textValue: unknown,
  startValue: unknown,
  endValue: unknown,
): WordItem[] {
  if (typeof textValue !== "string") return [];
  const tokens = textValue.trim().split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return [];

  const rawStart = asFiniteNumber(startValue);
  const rawEnd = asFiniteNumber(endValue);
  if (rawStart === null || rawEnd === null) return [];

  const start = Math.max(0, rawStart);
  const end = Math.max(start, rawEnd);
  const step = (end - start) / tokens.length;

  return tokens.map((word, index) => ({
    word,
    start: start + step * index,
    end: start + step * (index + 1),
  }));
}

export function parseWords(output: unknown): ParsedWords {
  const outer = asRecord(output);
  const result = asRecord(outer?.output) ?? outer;
  const rawLanguage = result?.language ?? outer?.language;
  const language = typeof rawLanguage === "string" && rawLanguage.trim()
    ? rawLanguage.trim().toLowerCase()
    : undefined;
  const segments = Array.isArray(result?.segments)
    ? result.segments.map(asRecord).filter((segment): segment is JsonRecord => segment !== null)
    : [];

  const segmentWords = segments.flatMap((segment) =>
    Array.isArray(segment.words) ? segment.words.map(parseTimedWord).filter(
      (word): word is WordItem => word !== null,
    ) : [],
  );
  const flatWords = Array.isArray(result?.words)
    ? result.words.map(parseTimedWord).filter((word): word is WordItem => word !== null)
    : [];
  const timedWords = normalizeWords(segmentWords.length > 0 ? segmentWords : flatWords);
  if (timedWords.length > 0) {
    return {
      words: timedWords,
      timingSource: "word",
      ...(language ? { language } : {}),
    };
  }

  const estimatedWords = segments.flatMap((segment) =>
    spreadSegmentText(segment.text, segment.start, segment.end),
  );
  if (estimatedWords.length === 0 && typeof result?.text === "string") {
    estimatedWords.push(...spreadSegmentText(result.text, 0, 0));
  }

  return {
    words: normalizeWords(estimatedWords),
    timingSource: "estimated",
    ...(language ? { language } : {}),
  };
}
