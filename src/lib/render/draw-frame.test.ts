import assert from "node:assert/strict";
import test from "node:test";
import { DEFAULT_STYLE, type CaptionSegment } from "../captions";
import type { BRollClip } from "../broll";
import { activeBrollTransitionAt } from "../broll-transitions";
import {
  drawCaptionOverlay,
  getFrameLayersAt,
  type DrawFrameProjectState,
} from "./draw-frame";

const segments: CaptionSegment[] = [
  { id: "caption-a", start: 1, end: 2, text: "First caption" },
  { id: "caption-b", start: 2.1, end: 3, text: "Second caption" },
  { id: "caption-hidden", start: 4, end: 5, text: "Hidden", hidden: true },
];

const broll: BRollClip = {
  id: "broll-a",
  windowId: "window-a",
  start: 5,
  end: 9,
  source: "pexels",
  previewUrl: "https://example.com/broll.mp4",
  thumbnail: "https://example.com/thumbnail.jpg",
  query: "test clip",
};

const state: DrawFrameProjectState = {
  segments,
  style: DEFAULT_STYLE,
  brolls: [broll],
  brollTransitionsEnabled: true,
  durationSeconds: 10,
};

test("selects visible captions using the editor's active-segment timing", () => {
  assert.equal(getFrameLayersAt(1, state).segment?.id, "caption-a");
  assert.equal(getFrameLayersAt(2.05, state).segment?.id, "caption-a");
  assert.equal(getFrameLayersAt(3, state).segment, null);
  assert.equal(getFrameLayersAt(4.5, state).segment, null);
});

test("selects B-roll on its half-open timeline interval", () => {
  assert.equal(getFrameLayersAt(5, state).broll?.id, "broll-a");
  assert.equal(getFrameLayersAt(8.999, state).broll?.id, "broll-a");
  assert.equal(getFrameLayersAt(9, state).broll, null);
});

test("selects active transitions unless transitions are disabled", () => {
  const transition = activeBrollTransitionAt([broll], broll.start, state.durationSeconds);
  assert.ok(transition);
  assert.equal(getFrameLayersAt(broll.start, state).transition?.key, transition.key);
  assert.equal(
    getFrameLayersAt(broll.start, { ...state, brollTransitionsEnabled: false }).transition,
    null,
  );
});

test("draws only the active caption over a transparent clear", () => {
  const operations: string[] = [];
  const ctx = {
    globalAlpha: 1,
    clearRect: () => operations.push("clear"),
    save: () => undefined,
    restore: () => undefined,
    measureText: (text: string) => ({ width: text.length * 10 }) as TextMetrics,
    translate: () => undefined,
    scale: () => undefined,
    fillText: (text: string) => operations.push(text),
  } as unknown as CanvasRenderingContext2D;

  drawCaptionOverlay(
    ctx,
    1.5,
    {
      ...state,
      segments: [{ id: "caption-overlay", start: 1, end: 2, text: "Hello 😀" }],
    },
    { width: 640, height: 360, scale: 1 },
  );

  assert.deepEqual(operations, ["clear", "Hello", "😀"]);
});
