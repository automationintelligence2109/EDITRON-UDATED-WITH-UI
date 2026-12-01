import { z } from "zod";
import type { CaptionSegment } from "./captions";

export const MAX_MOTION_GRAPHICS = 24;

export const MOTION_INTENSITIES = ["minimal", "balanced", "dynamic"] as const;
export type MotionIntensity = (typeof MOTION_INTENSITIES)[number];

export const MOTION_TYPES = [
  "intro-reveal",
  "lower-third",
  "keyword-highlight",
  "scene-accent",
  "outro-card",
] as const;
export type MotionGraphicType = (typeof MOTION_TYPES)[number];

export const MOTION_POSITIONS = [
  "top-left",
  "top-center",
  "top-right",
  "center",
  "bottom-left",
  "bottom-center",
  "bottom-right",
] as const;
export type MotionPosition = (typeof MOTION_POSITIONS)[number];

export const MOTION_PRESETS = [
  "clean-reveal",
  "minimal-underline",
  "lower-third-slide",
  "scene-hit",
  "outro-reveal",
] as const;
export type MotionPreset = (typeof MOTION_PRESETS)[number];

export type MotionGraphic = {
  id: string;
  type: MotionGraphicType;
  preset: MotionPreset;
  start: number;
  end: number;
  text: string;
  position: MotionPosition;
  accentColor: string;
};

export const motionGraphicSchema = z.object({
  id: z.string().trim().min(1).max(200),
  type: z.enum(MOTION_TYPES),
  preset: z.enum(MOTION_PRESETS),
  start: z.number().finite().min(0),
  end: z.number().finite().min(0),
  text: z.string().trim().max(500),
  position: z.enum(MOTION_POSITIONS),
  accentColor: z.string().trim().regex(/^#[0-9A-Fa-f]{6}$/),
});

export const motionPlanSchema = z.object({
  elements: z.array(motionGraphicSchema).max(40),
  source: z.enum(["ai", "deterministic"]),
});

export type MotionPlan = z.infer<typeof motionPlanSchema>;

export function getMotionPreset(
  type: MotionGraphicType,
): MotionPreset {
  switch (type) {
    case "intro-reveal":
      return "clean-reveal";
    case "lower-third":
      return "lower-third-slide";
    case "keyword-highlight":
      return "minimal-underline";
    case "scene-accent":
      return "scene-hit";
    case "outro-card":
      return "outro-reveal";
  }
}

export function makeFallbackMotionPlan(
  segments: CaptionSegment[],
  duration: number,
  intensity: MotionIntensity,
  accentColor = "#F97316",
): MotionPlan {
  if (!Number.isFinite(duration) || duration <= 0) {
    return { elements: [], source: "deterministic" };
  }

  const gap = intensity === "dynamic" ? 3.5 : intensity === "balanced" ? 5 : 8;
  const words = segments
    .filter((segment) => !segment.hidden && segment.text)
    .flatMap((segment) => {
      const parts = segment.text.split(/\s+/).filter(Boolean);
      return parts.map((part, index) => {
        const timed = segment.words?.length === parts.length
          ? segment.words[index]
          : undefined;
        const span = (segment.end - segment.start) / Math.max(1, parts.length);
        const start = timed?.start ?? segment.start + span * index;
        const end = timed?.end ?? start + span;
        return { text: part.replace(/^[^\p{L}\p{N}%₹$€£]+|[^\p{L}\p{N}%₹$€£]+$/gu, ""), start, end };
      });
    })
    .filter((word) => word.text.length > 0 && word.start < duration);

  const elements: MotionGraphic[] = [];
  let nextAllowed = 0.3;
  for (let index = 0; index < words.length; index++) {
    const word = words[index];
    if (word.start < nextAllowed) continue;
    const isNumber = /[\d%₹$€£]/.test(word.text);
    if (word.text.length < 5 && !isNumber) continue;
    const end = Math.min(duration, Math.max(word.end, word.start + 1.2));
    elements.push({
      id: `motion-fallback-${elements.length}`,
      type: "keyword-highlight",
      preset: "minimal-underline",
      start: word.start,
      end,
      text: word.text,
      position: "bottom-center",
      accentColor,
    });
    nextAllowed = word.start + gap;
  }

  return { elements: elements.slice(0, MAX_MOTION_GRAPHICS), source: "deterministic" };
}

export function mergeMotionPlans(
  primary: MotionPlan,
  extra: MotionPlan,
  duration: number,
): MotionPlan {
  const kept = [...primary.elements];
  for (const element of extra.elements) {
    const clashes = kept.some(
      (other) => element.start < other.end + 0.5 && element.end > other.start - 0.5,
    );
    if (!clashes) kept.push(element);
  }
  const merged = sanitizeMotionPlan({ elements: kept, source: primary.source }, duration);
  return merged;
}

export function sanitizeMotionPlan(
  value: unknown,
  duration: number,
): MotionPlan {
  const candidate = motionPlanSchema.safeParse(value);
  if (!candidate.success) {
    return { elements: [], source: "deterministic" };
  }

  const seen = new Set<string>();
  const elements = candidate.data.elements
    .filter((element) => {
      if (element.end <= element.start) return false;
      if (element.start >= duration) return false;
      if (seen.has(element.id)) return false;
      seen.add(element.id);
      return true;
    })
    .map((element) => ({
      ...element,
      start: Math.max(0, Math.min(duration, element.start)),
      end: Math.max(0, Math.min(duration, element.end)),
      text: element.text.slice(0, 500),
    }))
    .filter((element) => element.end > element.start)
    .sort((left, right) => left.start - right.start)
    .reduce<MotionGraphic[]>((kept, element) => {
      const previous = kept[kept.length - 1];
      if (previous && element.start < previous.end) {
        if (element.start - previous.start < 0.8) return kept;
        previous.end = element.start - 0.05;
      }
      kept.push(element);
      return kept;
    }, [])
    .slice(0, MAX_MOTION_GRAPHICS);

  return { elements, source: candidate.data.source };
}

export function parseMotionPlanText(
  output: unknown,
  duration: number,
  allowedSegments?: readonly CaptionSegment[],
): MotionPlan {
  let text = "";
  if (typeof output === "string") {
    text = output;
  } else if (Array.isArray(output)) {
    text = output.map((item) => String(item)).join("");
  } else if (output && typeof output === "object" && "text" in output) {
    text = String((output as { text: unknown }).text);
  }

  const candidates: string[] = [text.trim()];
  const first = text.indexOf("{");
  const last = text.lastIndexOf("}");
  if (first >= 0 && last > first) {
    candidates.push(text.slice(first, last + 1));
  }

  for (const candidate of candidates) {
    try {
      const parsed = JSON.parse(candidate);
      if (!parsed || typeof parsed !== "object") continue;

      const rawElements = Array.isArray((parsed as { elements?: unknown }).elements)
        ? (parsed as { elements: unknown[] }).elements
        : [];
      const normalized = rawElements
        .slice(0, MAX_MOTION_GRAPHICS)
        .map((raw, index) => {
          if (!raw || typeof raw !== "object") return null;
          const item = raw as Record<string, unknown>;
          const type = MOTION_TYPES.includes(item.type as MotionGraphicType)
            ? item.type as MotionGraphicType
            : null;
          const preset = MOTION_PRESETS.includes(item.preset as MotionPreset)
            ? item.preset as MotionPreset
            : type === "keyword-highlight"
              ? "minimal-underline"
              : type === "lower-third"
                ? "lower-third-slide"
                : type === "intro-reveal"
                  ? "clean-reveal"
                  : type === "outro-card"
                    ? "outro-reveal"
                    : "scene-hit";
          const position = MOTION_POSITIONS.includes(item.position as MotionPosition)
            ? item.position as MotionPosition
            : "bottom-left";
          const textValue = typeof item.text === "string"
            ? item.text.trim()
            : "";
          let start = Number(item.start);
          let end = Number(item.end);
          if (!Number.isFinite(start)) start = 0;
          if (!Number.isFinite(end) || end <= start) end = start + 1.5;
          const accentColor = typeof item.accentColor === "string" &&
            /^#[0-9A-Fa-f]{6}$/.test(item.accentColor)
            ? item.accentColor
            : "#F97316";
          if (!type || !textValue) {
            return null;
          }
          const words = textValue.trim().split(/\s+/).filter(Boolean);
          if (words.length < 1 || words.length > 5) {
            return null;
          }
          if (allowedSegments?.length) {
            const normalizeText = (value: string) =>
              value.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}%₹$€£]+/gu, " ").replace(/\s+/g, " ").trim();
            const candidateMatches: Array<{
              start: number;
              end: number;
              distance: number;
            }> = [];
            for (const segment of allowedSegments) {
              const segmentWords = normalizeText(segment.text).split(" ").filter(Boolean);
              const itemWords = normalizeText(textValue).split(" ").filter(Boolean);
              if (itemWords.length === 0) continue;

              let matchIndex = -1;
              for (let index = 0; index + itemWords.length <= segmentWords.length; index++) {
                if (segmentWords
                  .slice(index, index + itemWords.length)
                  .join(" ") === itemWords.join(" ")) {
                  matchIndex = index;
                  break;
                }
              }
              if (matchIndex < 0) continue;

              if (segment.words?.length) {
                const normalizedTimedWords = segment.words.map((word) =>
                  normalizeText(word.word),
                );
                let timedMatch = -1;
                for (let index = 0; index + itemWords.length <= normalizedTimedWords.length; index++) {
                  if (normalizedTimedWords
                    .slice(index, index + itemWords.length)
                    .join(" ") === itemWords.join(" ")) {
                    timedMatch = index;
                    break;
                  }
                }
                if (timedMatch >= 0) {
                  const firstWord = segment.words[timedMatch];
                  const lastWord = segment.words[timedMatch + itemWords.length - 1];
                  const matchedTiming = {
                    start: firstWord.start,
                    end: lastWord.end,
                  };
                  candidateMatches.push({
                    ...matchedTiming,
                    distance: Math.abs(matchedTiming.start - start),
                  });
                } else {
                  const segmentWordCount = Math.max(1, segmentWords.length);
                  const windowStart = segment.start +
                    ((segment.end - segment.start) * matchIndex) / segmentWordCount;
                  const windowEnd = segment.start +
                    ((segment.end - segment.start) * (matchIndex + itemWords.length)) / segmentWordCount;
                  candidateMatches.push({
                    start: windowStart,
                    end: windowEnd,
                    distance: Math.abs(windowStart - start),
                  });
                }
              } else {
                const segmentWordCount = Math.max(1, segmentWords.length);
                const windowStart = segment.start +
                  ((segment.end - segment.start) * matchIndex) / segmentWordCount;
                const windowEnd = segment.start +
                  ((segment.end - segment.start) * (matchIndex + itemWords.length)) / segmentWordCount;
                candidateMatches.push({
                  start: windowStart,
                  end: windowEnd,
                  distance: Math.abs(windowStart - start),
                });
              }
            }
            if (!candidateMatches.length) {
              return null;
            }
            candidateMatches.sort((left, right) => left.distance - right.distance);
            const matchedTiming = candidateMatches[0];
            start = matchedTiming.start;
            end = matchedTiming.end;
          }
          return {
            id: typeof item.id === "string" && item.id.trim()
              ? item.id.trim()
              : `ai-motion-${index + 1}`,
            type,
            preset,
            start,
            end,
            text: textValue.slice(0, 500),
            position,
            accentColor,
          };
        })
        .filter((element): element is NonNullable<typeof element> => element !== null);

      if (normalized.length > 0) {
        return sanitizeMotionPlan(
          { elements: normalized, source: "ai" },
          duration,
        );
      }
    } catch {
      continue;
    }
  }

  return { elements: [], source: "ai" };
}
