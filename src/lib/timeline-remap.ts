import type { WordItem } from "@/lib/transcription/parse-words";

export type KeepRange = readonly [start: number, end: number];

export function remapWords(
  words: WordItem[],
  keepRanges: KeepRange[],
  speed = 1,
): WordItem[] {
  if (!Number.isFinite(speed) || speed <= 0) {
    throw new RangeError("speed must be a positive finite number.");
  }

  for (const [start, end] of keepRanges) {
    if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end < start) {
      throw new RangeError("keepRanges must contain valid non-negative time ranges.");
    }
  }

  const remapped: WordItem[] = [];

  for (const word of words) {
    if (
      !Number.isFinite(word.start) ||
      !Number.isFinite(word.end) ||
      word.start < 0 ||
      word.end < word.start
    ) {
      throw new RangeError("words must contain valid non-negative time ranges.");
    }

    let timelineOffset = 0;
    let mappedStart: number | undefined;
    let mappedEnd: number | undefined;

    for (let index = 0; index < keepRanges.length; index += 1) {
      const [rangeStart, rangeEnd] = keepRanges[index];
      if (word.start === word.end) {
        const isLastRange = index === keepRanges.length - 1;
        const insideRange = word.start >= rangeStart &&
          (word.start < rangeEnd || (isLastRange && word.start === rangeEnd));
        if (insideRange) {
          const point = timelineOffset + (word.start - rangeStart) / speed;
          mappedStart ??= point;
          mappedEnd = point;
        }
      } else {
        const clippedStart = Math.max(word.start, rangeStart);
        const clippedEnd = Math.min(word.end, rangeEnd);
        if (clippedStart < clippedEnd) {
          const start = timelineOffset + (clippedStart - rangeStart) / speed;
          const end = timelineOffset + (clippedEnd - rangeStart) / speed;
          mappedStart ??= start;
          mappedEnd = end;
        }
      }

      timelineOffset += (rangeEnd - rangeStart) / speed;
    }

    if (mappedStart !== undefined && mappedEnd !== undefined) {
      remapped.push({ ...word, start: mappedStart, end: mappedEnd });
    }
  }

  return remapped;
}
