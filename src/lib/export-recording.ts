export function supportedRecordingTypes(
  isTypeSupported: (mime: string) => boolean,
  hasAudio: boolean,
): string[] {
  // MP4 (H.264) plays everywhere; VP9 is clearly sharper than VP8 at the same bitrate.
  const candidates = hasAudio
    ? [
        "video/mp4;codecs=avc1.640028,mp4a.40.2",
        "video/mp4",
        "video/webm;codecs=vp9,opus",
        "video/webm;codecs=vp8,opus",
        "video/webm",
      ]
    : [
        "video/mp4;codecs=avc1.640028",
        "video/mp4",
        "video/webm;codecs=vp9",
        "video/webm;codecs=vp8",
        "video/webm",
      ];
  return candidates.filter(isTypeSupported);
}

export class RecordingError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RecordingError";
  }
}
