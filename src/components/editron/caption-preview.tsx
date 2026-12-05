"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { getFontFamily } from "@/lib/languages";
import {
  activeSegmentIndex,
  getCaptionPositionBase,
  type CaptionSegment,
  type CaptionStyle,
} from "@/lib/captions";
import { activeBrollAt, isBrollImage, type BRollClip } from "@/lib/broll";
import { activeBrollTransitionAt } from "@/lib/broll-transitions";
import { cn } from "@/lib/utils";
import { isInterruptedPlayback } from "@/lib/media-playback";
import {
  drawFrame,
  type DrawFrameProjectState,
  type FrameMediaSource,
} from "@/lib/render/draw-frame";

type Props = {
  videoUrl: string | null;
  isAudio: boolean;
  segments: CaptionSegment[];
  currentTime: number;
  duration?: number;
  brollTransitionsEnabled?: boolean;
  style: CaptionStyle;
  videoRef: React.RefObject<HTMLVideoElement | null>;
  aspectRatio?: number;
  onTimeUpdate?: (t: number) => void;
  onLoadedMetadata?: (duration: number) => void;
  onVideoDimensions?: (width: number, height: number) => void;
  brolls?: BRollClip[];
  onChangeStyle?: (patch: Partial<CaptionStyle>) => void;
};

function playMedia(video: HTMLVideoElement, label: string) {
  video.play().catch((error: unknown) => {
    if (isInterruptedPlayback(error, video)) return;
    console.error(`[CaptionPreview] ${label} playback failed`, error);
  });
}

function getFrameSource(
  source: HTMLVideoElement | HTMLImageElement | null,
): FrameMediaSource | null {
  if (!source) return null;
  if (source instanceof HTMLVideoElement) {
    if (source.readyState < HTMLMediaElement.HAVE_CURRENT_DATA || !source.videoWidth || !source.videoHeight) {
      return null;
    }
    return { source, width: source.videoWidth, height: source.videoHeight };
  }
  if (!source.complete || !source.naturalWidth || !source.naturalHeight) return null;
  return { source, width: source.naturalWidth, height: source.naturalHeight };
}

export function CaptionPreview({
  videoUrl,
  isAudio,
  segments,
  currentTime,
  duration = 0,
  brollTransitionsEnabled = true,
  style,
  videoRef,
  aspectRatio = 16 / 9,
  onTimeUpdate,
  onLoadedMetadata,
  onVideoDimensions,
  brolls = [],
  onChangeStyle,
}: Props) {
  const containerRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const captionDragRef = useRef<number | null>(null);
  const activeBrollVideoRef = useRef<HTMLVideoElement>(null);
  const activeBrollImageRef = useRef<HTMLImageElement>(null);
  const transitionVideoRef = useRef<HTMLVideoElement>(null);
  const [previewSize, setPreviewSize] = useState({ width: 0, height: 0 });
  const [fontRevision, setFontRevision] = useState(0);
  const [mediaRevision, setMediaRevision] = useState(0);
  const [isPlaying, setIsPlaying] = useState(false);

  const activeBroll = useMemo(() => activeBrollAt(brolls, currentTime), [brolls, currentTime]);
  const activeTransition = useMemo(
    () => brollTransitionsEnabled
      ? activeBrollTransitionAt(brolls, currentTime, duration)
      : null,
    [brolls, currentTime, duration, brollTransitionsEnabled],
  );
  const activeSegmentIndexAtTime = activeSegmentIndex(segments, currentTime);
  const activeSegment = activeSegmentIndexAtTime >= 0
    ? segments[activeSegmentIndexAtTime]
    : null;

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const resizeObserver = new ResizeObserver(() => {
      setPreviewSize({ width: container.clientWidth, height: container.clientHeight });
    });
    resizeObserver.observe(container);
    setPreviewSize({ width: container.clientWidth, height: container.clientHeight });
    return () => resizeObserver.disconnect();
  }, [aspectRatio, videoUrl]);

  useEffect(() => {
    let isCurrent = true;
    const weight = style.fontWeight ?? (style.bold ? 800 : 500);
    const fontFaces = [
      `${weight} 16px ${getFontFamily(style.fontFamily)}`,
      ...(style.activeWordFontFamily
        ? [`italic ${style.activeWordFontWeight ?? 400} 16px ${getFontFamily(style.activeWordFontFamily)}`]
        : []),
    ];

    void Promise.all(fontFaces.map((fontFace) => document.fonts.load(fontFace)))
      .then(() => document.fonts.ready)
      .then(() => {
        if (isCurrent) setFontRevision((revision) => revision + 1);
      })
      .catch((error: unknown) => {
        console.error("[CaptionPreview] Caption font loading failed", error);
      });

    return () => {
      isCurrent = false;
    };
  }, [
    style.activeWordFontFamily,
    style.activeWordFontWeight,
    style.bold,
    style.fontFamily,
    style.fontWeight,
  ]);

  useEffect(() => {
    const canvas = canvasRef.current;
    const container = containerRef.current;
    const video = videoRef.current;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !container || !ctx) return;

    const pixelRatio = window.devicePixelRatio || 1;
    const width = Math.max(1, Math.round(container.clientWidth * pixelRatio));
    const height = Math.max(1, Math.round(container.clientHeight * pixelRatio));
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width;
      canvas.height = height;
    }
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";

    const projectState: DrawFrameProjectState = {
      segments,
      style,
      brolls,
      brollTransitionsEnabled,
      durationSeconds: duration,
    };
    const render = () => {
      const brollSource = activeBroll && isBrollImage(activeBroll)
        ? getFrameSource(activeBrollImageRef.current)
        : getFrameSource(activeBrollVideoRef.current);
      const transitionSource = getFrameSource(transitionVideoRef.current);
      const videoSource = getFrameSource(video);
      drawFrame(
        ctx,
        currentTime,
        projectState,
        {
          video: videoSource,
          brolls: brollSource && activeBroll
            ? new Map([[activeBroll.id, brollSource]])
            : new Map(),
          transitions: transitionSource && activeTransition
            ? new Map([[activeTransition.asset.id, transitionSource]])
            : new Map(),
        },
        { width, height, scale: width / Math.max(1, container.clientWidth) },
      );
    };

    let animationFrame = 0;
    const renderContinuously = () => {
      render();
      if (video && !video.paused && !video.ended) {
        animationFrame = requestAnimationFrame(renderContinuously);
      }
    };
    renderContinuously();

    return () => cancelAnimationFrame(animationFrame);
  }, [
    activeBroll,
    activeTransition,
    brollTransitionsEnabled,
    brolls,
    currentTime,
    duration,
    fontRevision,
    isPlaying,
    mediaRevision,
    previewSize,
    segments,
    style,
    videoRef,
  ]);

  useEffect(() => {
    const brollVideo = activeBrollVideoRef.current;
    if (!activeBroll || isBrollImage(activeBroll) || !brollVideo) return;
    if (brollVideo.readyState >= HTMLMediaElement.HAVE_METADATA) {
      brollVideo.currentTime = activeBroll.trimStart ?? 0;
    }
    if (isPlaying) playMedia(brollVideo, "B-roll");
    else brollVideo.pause();
  }, [activeBroll, isPlaying]);

  useEffect(() => {
    const transitionVideo = transitionVideoRef.current;
    if (!activeTransition || !transitionVideo || transitionVideo.readyState < 1) return;
    transitionVideo.currentTime = Math.min(
      activeTransition.progress * activeTransition.asset.duration,
      Math.max(0, activeTransition.asset.duration - 0.001),
    );
    transitionVideo.playbackRate =
      activeTransition.asset.duration / (activeTransition.end - activeTransition.start);
    if (isPlaying) playMedia(transitionVideo, "Transition");
    else transitionVideo.pause();
  }, [activeTransition?.key, activeTransition?.start, activeTransition?.end]);

  const isTall = aspectRatio < 1;
  const isSquare = aspectRatio >= 0.95 && aspectRatio <= 1.05;
  const containerStyle: React.CSSProperties = isAudio
    ? { aspectRatio: "16 / 9" }
    : { aspectRatio: `${aspectRatio}` };
  const wrapperClass = cn(
    "mx-auto overflow-hidden rounded-xl border border-[#2a2a2a] bg-black relative",
    isTall
      ? "h-[75vh] max-h-[640px] w-auto max-w-full"
      : isSquare
        ? "h-[70vh] max-h-[560px] w-auto max-w-full"
        : "w-full",
  );

  const handlePointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    if (!activeSegment || !event.isPrimary || (event.pointerType === "mouse" && event.button !== 0)) return;
    event.preventDefault();
    captionDragRef.current = event.pointerId;
    event.currentTarget.setPointerCapture(event.pointerId);
  };

  const handlePointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    if (captionDragRef.current !== event.pointerId || !containerRef.current) return;
    const rect = containerRef.current.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const xPercent = Math.max(0, Math.min(100, ((event.clientX - rect.left) / rect.width) * 100));
    const yPercent = Math.max(0, Math.min(100, ((event.clientY - rect.top) / rect.height) * 100));
    onChangeStyle?.({
      posX: xPercent - 50,
      posY: yPercent - getCaptionPositionBase(style.position),
    });
  };

  const finishCaptionDrag = () => {
    captionDragRef.current = null;
  };

  return (
    <div
      ref={containerRef}
      className={wrapperClass}
      style={containerStyle}
    >
      <div className="relative size-full overflow-hidden bg-black">
        {videoUrl && (
          <video
            ref={videoRef}
            src={videoUrl}
            className="absolute inset-0 z-0 size-full object-contain opacity-0"
            onTimeUpdate={(event) => onTimeUpdate?.(event.currentTarget.currentTime)}
            onSeeking={(event) => {
              const time = event.currentTarget.currentTime;
              const transition = activeBrollTransitionAt(brolls, time, event.currentTarget.duration);
              const transitionVideo = transitionVideoRef.current;
              if (!transition || !transitionVideo || transitionVideo.readyState < 1) return;
              transitionVideo.currentTime = Math.min(
                transition.progress * transition.asset.duration,
                Math.max(0, transition.asset.duration - 0.001),
              );
            }}
            onPlay={() => {
              setIsPlaying(true);
              const transitionVideo = transitionVideoRef.current;
              if (transitionVideo) playMedia(transitionVideo, "Transition");
              const brollVideo = activeBrollVideoRef.current;
              if (brollVideo) playMedia(brollVideo, "B-roll");
            }}
            onPause={() => {
              setIsPlaying(false);
              transitionVideoRef.current?.pause();
              activeBrollVideoRef.current?.pause();
            }}
            onSeeked={(event) => onTimeUpdate?.(event.currentTarget.currentTime)}
            onLoadedMetadata={(event) => {
              const video = event.currentTarget;
              onLoadedMetadata?.(video.duration);
              if (video.videoWidth > 0 && video.videoHeight > 0) {
                onVideoDimensions?.(video.videoWidth, video.videoHeight);
              }
            }}
            onLoadedData={() => setMediaRevision((revision) => revision + 1)}
            playsInline
          />
        )}

        {activeBroll && (isBrollImage(activeBroll) ? (
          <img
            key={activeBroll.id}
            ref={activeBrollImageRef}
            src={activeBroll.previewUrl}
            alt=""
            className="absolute inset-0 z-10 size-full object-cover opacity-0"
            onLoad={() => setMediaRevision((revision) => revision + 1)}
          />
        ) : activeBroll ? (
          <video
            key={activeBroll.id}
            ref={activeBrollVideoRef}
            src={activeBroll.previewUrl}
            className="absolute inset-0 z-10 size-full object-cover opacity-0"
            muted
            playsInline
            onTimeUpdate={(event) => {
              const video = event.currentTarget;
              const start = activeBroll.trimStart ?? 0;
              const end = activeBroll.trimEnd ?? video.duration;
              if (video.currentTime < start || video.currentTime >= end) {
                video.currentTime = start;
              }
              setMediaRevision((revision) => revision + 1);
            }}
            onLoadedMetadata={(event) => {
              if (activeBroll.trimStart !== undefined) {
                event.currentTarget.currentTime = activeBroll.trimStart;
              }
              setMediaRevision((revision) => revision + 1);
            }}
            onLoadedData={() => setMediaRevision((revision) => revision + 1)}
            onEnded={(event) => {
              const video = event.currentTarget;
              video.currentTime = activeBroll.trimStart ?? 0;
              playMedia(video, "B-roll");
            }}
          />
        ) : null)}

        {activeTransition && (
          <video
            key={activeTransition.key}
            ref={transitionVideoRef}
            src={activeTransition.asset.src}
            className="pointer-events-none absolute inset-0 z-10 size-full object-cover opacity-0"
            muted
            playsInline
            preload="auto"
            onLoadedMetadata={(event) => {
              const video = event.currentTarget;
              video.currentTime = Math.min(
                activeTransition.progress * activeTransition.asset.duration,
                Math.max(0, activeTransition.asset.duration - 0.001),
              );
              video.playbackRate =
                activeTransition.asset.duration / (activeTransition.end - activeTransition.start);
              if (isPlaying) playMedia(video, "Transition");
            }}
            onLoadedData={() => setMediaRevision((revision) => revision + 1)}
            onTimeUpdate={() => setMediaRevision((revision) => revision + 1)}
          />
        )}

        <canvas
          ref={canvasRef}
          aria-hidden="true"
          className="absolute inset-0 z-20 size-full"
        />

        {activeSegment && (
          <div
            onPointerDown={handlePointerDown}
            onPointerMove={handlePointerMove}
            onPointerUp={finishCaptionDrag}
            onPointerCancel={finishCaptionDrag}
            onLostPointerCapture={finishCaptionDrag}
            className="absolute z-30 w-[88%] -translate-x-1/2 -translate-y-1/2 touch-none select-none cursor-move"
            style={{
              left: `${style.posX + 50}%`,
              top: `${style.posY + getCaptionPositionBase(style.position)}%`,
              height: `${Math.max(28, style.fontSize * 1.2)}px`,
            }}
            aria-label="Drag captions to reposition"
          />
        )}

        {!videoUrl && (
          <div
            className="absolute inset-0 z-0 grid place-items-center"
            style={{
              background: isAudio
                ? "linear-gradient(135deg, #1A1A1A 0%, #2a2a2a 60%, #FF6B1A 200%)"
                : "linear-gradient(135deg, #1A1A1A 0%, #2a2a2a 100%)",
            }}
          >
            <div className="text-center text-white/80">
              <p className="text-sm font-medium">No media loaded</p>
              <p className="mt-1 text-xs text-white/60">Upload a file to preview it</p>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
