"use client";

import { useEffect, useRef } from "react";
import { isBrollImage } from "@/lib/broll";
import { getExportDimensions } from "@/lib/export-dimensions";
import { getFontFamily } from "@/lib/languages";
import type { BrowserExportPayload } from "@/lib/export/types";
import {
  assignBrollTransitions,
  BROLL_TRANSITIONS,
} from "@/lib/broll-transitions";
import {
  drawFrame,
  getFrameLayersAt,
  type DrawFrameProjectState,
  type FrameMediaSource,
} from "@/lib/render/draw-frame";

function waitForMedia(
  media: HTMLVideoElement | HTMLImageElement,
  eventName: "loadeddata" | "load",
  timeoutMs = 20_000,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const timeout = window.setTimeout(() => finish(new Error("Timed out loading export media.")), timeoutMs);
    const finish = (error?: Error) => {
      window.clearTimeout(timeout);
      media.removeEventListener(eventName, onLoad);
      media.removeEventListener("error", onError);
      if (error) reject(error);
      else resolve();
    };
    const onLoad = () => finish();
    const onError = () => finish(new Error("Could not load export media."));
    media.addEventListener(eventName, onLoad, { once: true });
    media.addEventListener("error", onError, { once: true });
  });
}

function addMediaElement<T extends HTMLVideoElement | HTMLImageElement>(element: T): T {
  Object.assign(element.style, {
    position: "fixed",
    left: "-10000px",
    top: "0",
    width: "640px",
    height: "360px",
  });
  document.body.appendChild(element);
  return element;
}

async function loadVideo(url: string, muted: boolean): Promise<HTMLVideoElement> {
  const video = addMediaElement(document.createElement("video"));
  video.crossOrigin = "anonymous";
  video.preload = "auto";
  video.playsInline = true;
  video.muted = muted;
  const ready = waitForMedia(video, "loadeddata");
  video.src = url;
  video.load();
  await ready;
  return video;
}

async function renderExport(
  canvas: HTMLCanvasElement,
  payload: BrowserExportPayload,
): Promise<void> {
  const sourceVideo = await loadVideo(payload.sourceUrl, true);
  const duration = sourceVideo.duration;
  if (!Number.isFinite(duration) || duration <= 0) {
    throw new Error("Cannot export a video without a valid duration.");
  }

  const fontWeight = payload.style.fontWeight ?? (payload.style.bold ? 800 : 500);
  const fontFaces = [
    `${payload.style.italic ? "italic" : "normal"} ${fontWeight} 16px ${getFontFamily(payload.style.fontFamily)}`,
    ...(payload.style.activeWordFontFamily
      ? [
          `${payload.style.activeWordFontStyle ?? "italic"} ${payload.style.activeWordFontWeight ?? 400} 16px ${getFontFamily(payload.style.activeWordFontFamily)}`,
        ]
      : []),
  ];
  try {
    const loadedFaces = await Promise.all(
      fontFaces.map((fontFace) => document.fonts.load(fontFace)),
    );
    await document.fonts.ready;
    const missingFontIndex = loadedFaces.findIndex((loaded) => loaded.length === 0);
    if (missingFontIndex !== -1) {
      throw new Error(`Font face was unavailable: ${fontFaces[missingFontIndex]}.`);
    }
  } catch (error) {
    const reason = error instanceof Error ? error.message : "Unknown browser font error.";
    throw new Error(`Export could not load a required caption font. ${reason}`);
  }

  const { width, height } = getExportDimensions(
    sourceVideo.videoWidth,
    sourceVideo.videoHeight,
    payload.quality,
  );
  canvas.width = width;
  canvas.height = height;
  canvas.style.width = "640px";
  canvas.style.height = `${640 * height / width}px`;
  const context = canvas.getContext("2d");
  if (!context) throw new Error("Canvas rendering is unavailable.");
  context.imageSmoothingEnabled = true;
  context.imageSmoothingQuality = "high";
  context.drawImage(sourceVideo, 0, 0, width, height);
  context.getImageData(0, 0, 1, 1);

  const projectState: DrawFrameProjectState = {
    segments: payload.segments,
    style: payload.style,
    brolls: payload.brolls,
    brollTransitionsEnabled: payload.brollTransitionsEnabled,
    durationSeconds: duration,
  };
  const brollVideos = new Map<string, HTMLVideoElement>();
  const brollImages = new Map<string, HTMLImageElement>();
  const transitionVideos = new Map<string, HTMLVideoElement>();

  for (const clip of payload.brolls) {
    const url = payload.brollUrls[clip.id];
    if (!url) throw new Error("A B-roll file is missing from this export.");
    if (isBrollImage(clip)) {
      const image = addMediaElement(document.createElement("img"));
      image.crossOrigin = "anonymous";
      const ready = waitForMedia(image, "load");
      image.src = url;
      await ready;
      brollImages.set(clip.id, image);
    } else {
      brollVideos.set(clip.id, await loadVideo(url, true));
    }
  }

  if (payload.brollTransitionsEnabled) {
    const transitionIds = new Set(
      payload.brolls.flatMap((clip) => {
        const assigned = assignBrollTransitions(clip);
        return [assigned.transitionIn, assigned.transitionOut].filter(
          (id): id is string => Boolean(id),
        );
      }),
    );
    for (const id of transitionIds) {
      const asset = BROLL_TRANSITIONS.find((item) => item.id === id);
      if (!asset) throw new Error(`Unknown B-roll transition: ${id}`);
      transitionVideos.set(id, await loadVideo(asset.src, true));
    }
  }

  const canvasStream = canvas.captureStream(30);
  const videoWithCapture = sourceVideo as HTMLVideoElement & {
    captureStream?: () => MediaStream;
  };
  const sourceStream = videoWithCapture.captureStream?.();
  for (const track of sourceStream?.getAudioTracks() ?? []) {
    canvasStream.addTrack(track);
  }

  const supportedTypes = [
    "video/webm;codecs=vp9,opus",
    "video/webm;codecs=vp8,opus",
    "video/webm",
  ];
  const mimeType = supportedTypes.find((type) => MediaRecorder.isTypeSupported(type));
  if (!mimeType) throw new Error("The export browser has no supported MediaRecorder format.");

  const recorder = new MediaRecorder(canvasStream, {
    mimeType,
    videoBitsPerSecond: payload.quality === "4k" ? 40_000_000
      : payload.quality === "1080p" ? 14_000_000
        : payload.quality === "720p" ? 8_000_000 : 3_500_000,
    audioBitsPerSecond: 192_000,
  });
  const chunks: Blob[] = [];
  let recordingError: Error | null = null;
  let animationFrame = 0;
  let previousBrollId: string | null = null;
  let previousTransitionKey: string | null = null;
  let previousTransitionId: string | null = null;
  let lastReportedProgress = -1;
  const verifiedCanvasSources = new Set<string>();
  const finish = () => {
    if (recorder.state !== "inactive") recorder.stop();
  };

  recorder.ondataavailable = (event) => {
    if (event.data.size) chunks.push(event.data);
  };
  recorder.onerror = () => {
    recordingError = new Error("The export browser could not record the rendered video.");
    finish();
  };
  const recordedBlob = new Promise<Blob>((resolve, reject) => {
    recorder.onstop = () => {
      if (recordingError) reject(recordingError);
      else resolve(new Blob(chunks, { type: recorder.mimeType || mimeType }));
    };
  });

  sourceVideo.currentTime = 0;
  recorder.start(100);
  await sourceVideo.play();

  const drawNextFrame = () => {
    if (sourceVideo.ended || sourceVideo.paused) {
      if (!sourceVideo.ended && sourceVideo.currentTime < duration - 0.1) {
        recordingError = new Error("Export stopped before the end of the video.");
      }
      finish();
      return;
    }

    const time = sourceVideo.currentTime;
    const layers = getFrameLayersAt(time, projectState);
    const activeBroll = layers.broll;
    const activeTransition = layers.transition;
    const brollVideo = activeBroll ? brollVideos.get(activeBroll.id) : undefined;
    const brollImage = activeBroll ? brollImages.get(activeBroll.id) : undefined;
    const transitionVideo = activeTransition
      ? transitionVideos.get(activeTransition.asset.id)
      : undefined;

    if (activeBroll?.id !== previousBrollId) {
      if (previousBrollId) brollVideos.get(previousBrollId)?.pause();
      if (brollVideo) {
        brollVideo.currentTime = activeBroll?.trimStart ?? 0;
        void brollVideo.play().catch(() => undefined);
      }
      previousBrollId = activeBroll?.id ?? null;
    }
    if (brollVideo && activeBroll) {
      const trimEnd = activeBroll.trimEnd ?? brollVideo.duration;
      if (brollVideo.ended || (Number.isFinite(trimEnd) && brollVideo.currentTime >= trimEnd)) {
        brollVideo.currentTime = activeBroll.trimStart ?? 0;
        void brollVideo.play().catch(() => undefined);
      }
    }

    if (activeTransition?.key !== previousTransitionKey) {
      if (previousTransitionId) transitionVideos.get(previousTransitionId)?.pause();
      if (activeTransition && transitionVideo) {
        transitionVideo.currentTime = Math.min(
          activeTransition.progress * activeTransition.asset.duration,
          Math.max(0, activeTransition.asset.duration - 0.001),
        );
        transitionVideo.playbackRate =
          activeTransition.asset.duration / (activeTransition.end - activeTransition.start);
        void transitionVideo.play().catch(() => undefined);
      }
      previousTransitionKey = activeTransition?.key ?? null;
      previousTransitionId = activeTransition?.asset.id ?? null;
    }

    const brollSource = brollImage && brollImage.complete && brollImage.naturalWidth > 0
      ? { source: brollImage, width: brollImage.naturalWidth, height: brollImage.naturalHeight }
      : brollVideo && brollVideo.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA
        ? { source: brollVideo, width: brollVideo.videoWidth, height: brollVideo.videoHeight }
        : null;
    const transitionSource = transitionVideo &&
      transitionVideo.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA
      ? {
          source: transitionVideo,
          width: transitionVideo.videoWidth,
          height: transitionVideo.videoHeight,
        }
      : null;
    const brollFrames = new Map<string, FrameMediaSource>();
    if (activeBroll && brollSource) brollFrames.set(activeBroll.id, brollSource);
    const transitionFrames = new Map<string, FrameMediaSource>();
    if (activeTransition && transitionSource) {
      transitionFrames.set(activeTransition.asset.id, transitionSource);
    }

    drawFrame(
      context,
      time,
      projectState,
      {
        video: { source: sourceVideo, width: sourceVideo.videoWidth, height: sourceVideo.videoHeight },
        brolls: brollFrames,
        transitions: transitionFrames,
      },
      { width, height, scale: width / 640 },
    );

    if (activeBroll && brollSource && !verifiedCanvasSources.has(activeBroll.id)) {
      context.getImageData(0, 0, 1, 1);
      verifiedCanvasSources.add(activeBroll.id);
    }
    if (activeTransition && transitionSource && !verifiedCanvasSources.has(activeTransition.key)) {
      context.getImageData(0, 0, 1, 1);
      verifiedCanvasSources.add(activeTransition.key);
    }

    const progress = Math.min(70, Math.round((time / duration) * 70));
    if (progress > lastReportedProgress) {
      lastReportedProgress = progress;
      void window.reportEditronProgress?.(progress).catch((error: unknown) => {
        recordingError = error instanceof Error ? error : new Error("Could not update export progress.");
        finish();
      });
    }

    if (time >= duration - 0.02) {
      finish();
      return;
    }
    animationFrame = requestAnimationFrame(renderSafely);
  };

  function renderSafely(): void {
    try {
      drawNextFrame();
    } catch (error) {
      recordingError = error instanceof Error ? error : new Error("Could not render the video.");
      finish();
    }
  }

  try {
    renderSafely();
    const blob = await recordedBlob;
    if (blob.size === 0) throw new Error("The export browser produced an empty video.");

    const response = await fetch(payload.resultUrl, {
      method: "PUT",
      headers: { "Content-Type": "video/webm" },
      body: blob,
    });
    if (!response.ok) throw new Error("Could not transfer the rendered video to the export worker.");
    await window.reportEditronProgress?.(70);
  } finally {
    cancelAnimationFrame(animationFrame);
    sourceVideo.pause();
    for (const video of [...brollVideos.values(), ...transitionVideos.values()]) video.pause();
    for (const track of canvasStream.getTracks()) track.stop();
    for (const track of sourceStream?.getTracks() ?? []) track.stop();
    for (const element of document.querySelectorAll("video, img")) {
      if ((element instanceof HTMLVideoElement || element instanceof HTMLImageElement) &&
        element.parentElement === document.body && element.style.left === "-10000px") {
        element.remove();
      }
    }
  }
}

export function ExportRenderer() {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    window.startEditronExport = (payload) => renderExport(canvas, payload);
    window.editronExportReady = true;
    return () => {
      window.startEditronExport = undefined;
      window.editronExportReady = false;
    };
  }, []);

  return <canvas ref={canvasRef} aria-hidden="true" />;
}
