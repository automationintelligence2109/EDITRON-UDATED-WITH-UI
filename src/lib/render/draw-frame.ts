import { getFontFamily } from "../languages";
import {
  getActiveWordIndex,
  getCaptionPositionBase,
  getCaptionWordRenderState,
  getCaptionWords,
  getEaseOutProgress,
  layoutCaptionWords,
  activeSegmentIndex,
  type CaptionSegment,
  type CaptionStyle,
} from "../captions";
import { activeBrollAt, type BRollClip } from "../broll";
import {
  activeBrollTransitionAt,
  type ActiveBrollTransition,
} from "../broll-transitions";

export type DrawFrameProjectState = {
  segments: CaptionSegment[];
  style: CaptionStyle;
  brolls: BRollClip[];
  brollTransitionsEnabled: boolean;
  durationSeconds: number;
};

export type FrameMediaSource = {
  source: CanvasImageSource;
  width: number;
  height: number;
};

export type DrawFrameMedia = {
  video: FrameMediaSource | null;
  brolls: ReadonlyMap<string, FrameMediaSource>;
  transitions: ReadonlyMap<string, FrameMediaSource>;
};

export type DrawFrameOutputSize = {
  width: number;
  height: number;
  scale: number;
};

export type FrameLayers = {
  segment: CaptionSegment | null;
  broll: BRollClip | null;
  transition: ActiveBrollTransition | null;
};

export function getFrameLayersAt(
  timeSeconds: number,
  projectState: DrawFrameProjectState,
): FrameLayers {
  const segmentIndex = activeSegmentIndex(projectState.segments, timeSeconds);
  return {
    segment: segmentIndex >= 0 ? projectState.segments[segmentIndex] : null,
    broll: activeBrollAt(projectState.brolls, timeSeconds),
    transition: projectState.brollTransitionsEnabled
      ? activeBrollTransitionAt(
          projectState.brolls,
          timeSeconds,
          projectState.durationSeconds,
        )
      : null,
  };
}

export function drawFrame(
  ctx: CanvasRenderingContext2D,
  timeSeconds: number,
  projectState: DrawFrameProjectState,
  mediaFrames: DrawFrameMedia,
  outputSize: DrawFrameOutputSize,
): void {
  const { width, height, scale } = outputSize;
  const layers = getFrameLayersAt(timeSeconds, projectState);

  ctx.clearRect(0, 0, width, height);
  ctx.fillStyle = "#000000";
  ctx.fillRect(0, 0, width, height);

  const brollFrame = layers.broll
    ? mediaFrames.brolls.get(layers.broll.id)
    : undefined;
  const videoFrame = brollFrame ?? mediaFrames.video;
  if (videoFrame) {
    drawCover(
      ctx,
      videoFrame.source,
      videoFrame.width,
      videoFrame.height,
      width,
      height,
    );
  }

  const transitionFrame = layers.transition
    ? mediaFrames.transitions.get(layers.transition.asset.id)
    : undefined;
  if (layers.transition && transitionFrame) {
    ctx.save();
    ctx.globalCompositeOperation = "screen";
    drawCover(
      ctx,
      transitionFrame.source,
      transitionFrame.width,
      transitionFrame.height,
      width,
      height,
    );
    ctx.restore();
  }

  if (layers.segment) {
    drawCaption(ctx, layers.segment, width, height, projectState.style, scale, timeSeconds);
  }
}

export function drawCaptionOverlay(
  ctx: CanvasRenderingContext2D,
  timeSeconds: number,
  projectState: DrawFrameProjectState,
  outputSize: DrawFrameOutputSize,
): void {
  const { width, height, scale } = outputSize;
  ctx.clearRect(0, 0, width, height);

  const segmentIndex = activeSegmentIndex(projectState.segments, timeSeconds);
  if (segmentIndex >= 0) {
    drawCaption(
      ctx,
      projectState.segments[segmentIndex],
      width,
      height,
      projectState.style,
      scale,
      timeSeconds,
    );
  }
}

function drawCover(
  ctx: CanvasRenderingContext2D,
  source: CanvasImageSource,
  sourceWidth: number,
  sourceHeight: number,
  width: number,
  height: number,
): void {
  const coverScale = Math.max(width / sourceWidth, height / sourceHeight);
  const x = (width - sourceWidth * coverScale) / 2;
  const y = (height - sourceHeight * coverScale) / 2;
  ctx.drawImage(source, x, y, sourceWidth * coverScale, sourceHeight * coverScale);
}

function drawCaption(
  ctx: CanvasRenderingContext2D,
  segment: CaptionSegment,
  width: number,
  height: number,
  style: CaptionStyle,
  scale: number,
  timeSeconds: number,
): void {
  const fontSize = style.fontSize * scale;
  const maxWidth = width * 0.88;
  const words = getCaptionWords(segment);
  if (!words.length) return;

  ctx.save();
  const letterSpacing =
    (style.letterSpacingUnit === "em"
      ? style.letterSpacing * style.fontSize
      : style.letterSpacing) * scale;
  const activeWordIndex = getActiveWordIndex(words, timeSeconds);
  const fontForWord = (index: number) => {
    const activeWordFontFamily = style.animationType === "slide-up" &&
      index === activeWordIndex &&
      style.activeWordFontFamily;
    return {
      family: activeWordFontFamily
        ? getFontFamily(activeWordFontFamily)
        : getFontFamily(style.fontFamily),
      weight: activeWordFontFamily
        ? style.activeWordFontWeight ?? 400
        : style.fontWeight ?? (style.bold ? 800 : 500),
      italic: activeWordFontFamily
        ? style.activeWordFontStyle ?? "italic"
        : style.italic ? "italic" : "normal",
    };
  };
  const configureFont = (index: number) => {
    const currentFont = fontForWord(index);
    ctx.font = `${currentFont.italic} ${currentFont.weight} ${fontSize}px ${currentFont.family}`;
    if ("letterSpacing" in ctx) ctx.letterSpacing = `${letterSpacing}px`;
  };
  const layout = layoutCaptionWords(
    words,
    maxWidth,
    fontSize,
    (word, index) => {
      configureFont(index);
      return ctx.measureText(style.uppercase ? word.toUpperCase() : word).width;
    },
    (() => {
      configureFont(-1);
      return ctx.measureText(" ").width;
    })(),
  );
  if (!layout.words.length) {
    ctx.restore();
    return;
  }

  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  const centerX = width * (0.5 + style.posX / 100);
  const centerY = height * ((getCaptionPositionBase(style.position) + style.posY) / 100);
  ctx.translate(centerX, centerY);

  if (style.bgOpacity > 0) {
    ctx.fillStyle = hexWithOpacity(style.bgColor, style.bgOpacity / 100);
    const paddingX = 8 * scale;
    const paddingY = 4 * scale;
    fillRoundedRect(
      ctx,
      -layout.width / 2 - paddingX,
      -layout.height / 2 - paddingY,
      layout.width + paddingX * 2,
      layout.height + paddingY * 2,
      6 * scale,
    );
  }

  if (style.animationType === "glass-pill" && activeWordIndex >= 0) {
    const target = layout.words.find((word) => word.index === activeWordIndex);
    const previous = activeWordIndex > 0
      ? layout.words.find((word) => word.index === activeWordIndex - 1)
      : target;
    if (target && previous) {
      const progress = activeWordIndex > 0
        ? getEaseOutProgress(timeSeconds - words[activeWordIndex].start, 0.16)
        : 1;
      const interpolate = (from: number, to: number) => from + (to - from) * progress;
      const pillX = interpolate(previous.centerX, target.centerX);
      const pillY = interpolate(previous.centerY, target.centerY);
      const pillWordWidth = interpolate(previous.width, target.width);
      const paddingX = (style.pillPaddingX ?? 8) * scale;
      const paddingY = (style.pillPaddingY ?? 4) * scale;
      const pillWidth = pillWordWidth + paddingX * 2;
      const pillHeight = fontSize * 1.1 + paddingY * 2;
      const pillRadius = (style.pillBorderRadius ?? 8) * scale;

      ctx.save();
      ctx.shadowColor = "rgba(0,0,0,0.25)";
      ctx.shadowBlur = 20 * scale;
      ctx.shadowOffsetY = 4 * scale;
      ctx.fillStyle = style.pillColor ?? "rgba(20,20,22,0.72)";
      ctx.beginPath();
      ctx.roundRect(
        pillX - pillWidth / 2,
        pillY - pillHeight / 2,
        pillWidth,
        pillHeight,
        pillRadius,
      );
      ctx.fill();
      if (style.pillBorder) {
        ctx.strokeStyle = style.pillBorder;
        ctx.lineWidth = scale;
        ctx.stroke();
      }
      ctx.restore();
    }
  }

  layout.words.forEach((placement) => {
    const word = words[placement.index];
    const wordState = getCaptionWordRenderState(
      style.animationType,
      word,
      placement.index,
      activeWordIndex,
      timeSeconds,
      style.inactiveOpacity,
    );
    const currentFont = fontForWord(placement.index);
    const displayWord = style.uppercase ? word.word.toUpperCase() : word.word;

    ctx.save();
    ctx.globalAlpha *= wordState.opacity;
    ctx.filter = wordState.blur > 0 ? `blur(${wordState.blur * scale}px)` : "none";
    ctx.fillStyle = style.textColor;
    ctx.shadowColor = style.shadowColor ?? "rgba(0,0,0,0.6)";
    ctx.shadowBlur = (style.shadowBlur ?? 8) * scale;
    ctx.shadowOffsetX = (style.shadowOffsetX ?? 0) * scale;
    ctx.shadowOffsetY = (style.shadowOffsetY ?? 2) * scale;
    ctx.font = `${currentFont.italic} ${currentFont.weight} ${fontSize}px ${currentFont.family}`;
    ctx.translate(placement.centerX, placement.centerY + wordState.translateY * scale);
    ctx.scale(wordState.scale, wordState.scale);
    ctx.fillText(displayWord, 0, 0);
    ctx.restore();

    if (style.animationType === "underline" && wordState.underlineProgress > 0) {
      const underlineHeight = 3 * scale;
      const underlineWidth = placement.width * wordState.underlineProgress;
      const underlineX = placement.centerX - placement.width / 2;
      const underlineY = placement.centerY + fontSize * 0.68;
      ctx.save();
      ctx.shadowColor = "transparent";
      ctx.beginPath();
      ctx.rect(underlineX, underlineY - underlineHeight / 2, underlineWidth, underlineHeight);
      ctx.clip();
      ctx.fillStyle = style.accentColor ?? "#818CF8";
      ctx.beginPath();
      ctx.roundRect(
        underlineX,
        underlineY - underlineHeight / 2,
        placement.width,
        underlineHeight,
        underlineHeight / 2,
      );
      ctx.fill();
      ctx.restore();
    }
  });

  ctx.restore();
}

function fillRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  width: number,
  height: number,
  radius: number,
): void {
  ctx.beginPath();
  ctx.roundRect(x, y, width, height, radius);
  ctx.fill();
}

function hexWithOpacity(hex: string, opacity: number): string {
  const value = hex.replace("#", "");
  const normalized = value.length === 3
    ? value.split("").map((char) => char + char).join("")
    : value;
  const red = parseInt(normalized.slice(0, 2), 16);
  const green = parseInt(normalized.slice(2, 4), 16);
  const blue = parseInt(normalized.slice(4, 6), 16);
  return `rgba(${red}, ${green}, ${blue}, ${Math.max(0, Math.min(1, opacity))})`;
}
