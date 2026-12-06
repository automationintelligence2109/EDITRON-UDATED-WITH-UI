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
};

export type TranscriptionProgress = {
  stage: string;
  progress: number;
};
