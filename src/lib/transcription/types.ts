export type TrimPreset = "off" | "natural" | "tight";

export type TranscriptionJobData = {
  jobId: string;
  userId: string;
  sourceKey: string;
  sourceName: string;
  mode: "transcribe" | "translate";
  wordsPerCaption: number;
  trimPreset: TrimPreset;
};

export type TimingSource = "word" | "estimated";

export type TranscriptionResult = {
  captions: Array<{
    id: string;
    start: number;
    end: number;
    text: string;
    words: Array<{ word: string; start: number; end: number }>;
  }>;
  captionCount: number;
  mode: TranscriptionJobData["mode"];
  sourceKey: string;
  elapsedMs: number;
  timingSource: TimingSource;
  denoiseApplied?: boolean;
  denoiseStatus?: string;
  motionGraphics?: Array<{
    id: string;
    type: "intro-reveal" | "lower-third" | "keyword-highlight" | "scene-accent" | "outro-card";
    preset: "clean-reveal" | "minimal-underline" | "lower-third-slide" | "scene-hit" | "outro-reveal";
    start: number;
    end: number;
    text: string;
    position: "top-left" | "top-center" | "top-right" | "center" | "bottom-left" | "bottom-center" | "bottom-right";
    accentColor: string;
  }>;
  motionSource?: "ai" | "deterministic";
  motionIntensity?: "minimal" | "balanced" | "dynamic";
};

export type TranscriptionProgress = {
  stage: string;
  progress: number;
};
