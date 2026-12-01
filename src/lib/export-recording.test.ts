import assert from "node:assert/strict";
import test from "node:test";
import { supportedRecordingTypes } from "./export-recording";

test("keeps compatible formats available for fallback with audio", () => {
  assert.deepEqual(
    supportedRecordingTypes((mime) => mime === "video/mp4" || mime === "video/webm;codecs=vp8,opus", true),
    ["video/mp4", "video/webm;codecs=vp8,opus"],
  );
});

test("prefers H.264 MP4, then VP9 before VP8", () => {
  const formats = supportedRecordingTypes(() => true, true);
  assert.equal(formats[0], "video/mp4;codecs=avc1.640028,mp4a.40.2");
  assert.ok(
    formats.indexOf("video/webm;codecs=vp9,opus") <
      formats.indexOf("video/webm;codecs=vp8,opus"),
  );
});

test("does not use audio-specific codecs for silent streams", () => {
  const formats = supportedRecordingTypes(() => true, false);
  assert.ok(formats.includes("video/webm;codecs=vp8"));
  assert.ok(formats.every((format) => !format.includes("opus")));
});
