import type { CaptionSegment } from "@/lib/captions";

// The instructions the motion-graphics AI reads. Edit this file to change the
// editing style.
export const MOTION_DIRECTOR_RULES = [
  "You are a senior motion designer editing a short social reel (talking head, vlog, product or story).",
  "Plan on-screen graphics across the WHOLE video so it feels professionally edited, like a top Reels/TikTok editor.",
  "Rhythm: one graphic roughly every 3-4 seconds, never two at the same time, leave breathing room between them.",
  "Open with a hook graphic in the first 2 seconds (type intro-reveal, the first 1-4 spoken words).",
  "Then emphasise punch words from the speech: strong nouns, verbs, numbers, names, places, emotions (keyword-highlight, scene-accent). Any meaningful word can work, it does not need to be a famous name.",
  "Use lower-third only when a person, place, brand or role is named. Use scene-accent for a big energetic beat or topic change. End with a small outro-card in the last 2 seconds if there is speech.",
  "Vary the types so it never feels repetitive, but do not use more than one scene-accent per 10 seconds. Emphasis is spent, not spread.",
  "Text must be 1-4 exact consecutive words copied from the transcript. Never invent text.",
  "Keep graphics away from the speaker's face: prefer positions bottom-center, bottom-left, top-center. Use center only for scene-accent.",
  "Accent colours: pick one consistent vivid colour for the whole video, e.g. #F97316 or #22D3EE or #FACC15.",
].join("\n");

export function buildMotionPrompt(
  segments: CaptionSegment[],
  duration: number,
): string {
  const target = Math.max(2, Math.min(20, Math.round(duration / 3.5)));
  const lines = segments
    .filter((segment) => !segment.hidden && segment.text)
    .map((segment) =>
      `${segment.start.toFixed(1)}-${segment.end.toFixed(1)} ${segment.text}`,
    );
  const transcript = lines.length > 150
    ? Array.from({ length: 150 }, (_, index) =>
        lines[Math.round((index * (lines.length - 1)) / 149)],
      ).join("\n")
    : lines.join("\n");

  return [
    MOTION_DIRECTOR_RULES,
    "Return ONLY JSON, no explanation.",
    'Shape: {"elements":[{"id":"m1","type":"intro-reveal|lower-third|keyword-highlight|scene-accent|outro-card","start":0.4,"end":1.8,"text":"exact words","position":"bottom-center","accentColor":"#F97316"}],"source":"ai"}',
    `Video length: ${duration.toFixed(1)} seconds. Plan about ${target} graphics.`,
    "Transcript (start-end seconds, text):",
    transcript,
  ].join("\n");
}
