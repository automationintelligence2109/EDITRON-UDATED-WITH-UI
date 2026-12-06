"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { motion, useReducedMotion } from "framer-motion";
import Image from "next/image";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { toast } from "@/hooks/use-toast";
import type { TrimPreset } from "@/lib/transcription/types";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Upload,
  FileAudio,
  FileVideo,
  Sparkles,
  Loader2,
  Trash2,
  Download,
  Play,
  Pause,
  Wand2,
  Film,
  Type as TypeIcon,
  Settings2,
  CheckCircle2,
  AlertCircle,
  Video,
  Clapperboard,
  Anchor,
  AudioLines,
  Pencil,
  Maximize,
  Volume2,
  VolumeX,
} from "lucide-react";
import {
  DEFAULT_STYLE,
  CINEMATIC_PRESETS,
  downloadFile,
  formatClock,
  generateSRT,
  generateTXT,
  generateVTT,
  type CaptionSegment,
  type CaptionStyle,
} from "@/lib/captions";
import { CaptionPreview } from "./caption-preview";
import { ProcessingOrb } from "./processing-orb";
import { StylePanel } from "./style-panel";
import { SegmentCard } from "./segment-card";
import {
  fetchBrollSuggestions,
  limitBrollWindows,
  type BRollClip,
  buildBrollWindows,
} from "@/lib/broll";
import {
  assignBrollTransitions,
  cycleBrollTransitions,
} from "@/lib/broll-transitions";
import { createProject, getProject, updateProject } from "@/lib/recent-projects";
import type { ProjectSnapshot } from "@/lib/project-state";
import { LiquidMetalButton } from "./liquid-metal-button";
import { cn } from "@/lib/utils";
import { applyAutoEmojis } from "@/lib/emojis";
import type { ExportQuality } from "@/lib/export-dimensions";
import { isInterruptedPlayback } from "@/lib/media-playback";
import { hasUnsavedWorkspaceWork } from "@/lib/workspace-session";
import { brollBelongsToSegment, regroupCaptions } from "@/lib/caption-regroup";
import { exportQueuedSchema, exportStatusSchema } from "@/lib/export/types";

type Stage = "idle" | "uploading" | "queued" | "transcribing" | "timing" | "done" | "error";

const STAGE_LABELS: Record<Stage, string> = {
  idle: "Idle",
  uploading: "Uploading file…",
  queued: "Waiting for a video worker…",
  transcribing: "Processing video…",
  timing: "Aligning word timings…",
  done: "Edit done",
  error: "Something went wrong",
};

const PROCESSING_MESSAGES = ["Cooking up your edit", "Making some magic", "Crafting your edit"];

function ProcessingMessage() {
  const [messageIndex, setMessageIndex] = useState(0);

  useEffect(() => {
    const timer = window.setInterval(() => {
      setMessageIndex((index) => (index + 1) % PROCESSING_MESSAGES.length);
    }, 5000);
    return () => window.clearInterval(timer);
  }, []);

  return (
    <>
      <span className="sr-only">Your edit is processing.</span>
      <p className="mt-3 text-sm font-medium text-zinc-300" aria-hidden="true">
        {PROCESSING_MESSAGES[messageIndex]}…
      </p>
    </>
  );
}

const ACCEPTED = "video/*,audio/*,.mp4,.mp3,.wav,.m4a,.webm,.mov,.ogg,.aac,.mkv,.m4v,.3gp,.avi";

export function CaptionStudio({
  initialFile = null,
  projectId = null,
  onSavedProjectChange,
  onUnsavedWorkChange,
}: {
  initialFile?: File | null;
  projectId?: string | null;
  onSavedProjectChange?: (projectId: string | null) => void;
  onUnsavedWorkChange?: (hasUnsavedWork: boolean) => void;
}) {
  const reduceMotion = useReducedMotion();
  const [file, setFile] = useState<File | null>(null);
  const [videoUrl, setVideoUrl] = useState<string | null>(null);
  const [sourceName, setSourceName] = useState("");
  const [sourceKey, setSourceKey] = useState<string | null>(null);
  const [savedProjectId, setSavedProjectId] = useState<string | null>(null);
  const [projectLoadState, setProjectLoadState] = useState<"loading" | "ready" | "error">(
    projectId ? "loading" : "ready",
  );
  const [projectSaveState, setProjectSaveState] = useState<"idle" | "saving" | "saved" | "error">("idle");
  const [saveRetry, setSaveRetry] = useState(0);
  const [isAudio, setIsAudio] = useState(false);
  const [stage, setStage] = useState<Stage>("idle");
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [segments, setSegments] = useState<CaptionSegment[]>([]);
  const [timingSource, setTimingSource] = useState<"word" | "estimated" | null>(null);
  const [style, setStyle] = useState<CaptionStyle>(DEFAULT_STYLE);
  const [brolls, setBrolls] = useState<BRollClip[]>([]);
  const [brollTransitionsEnabled, setBrollTransitionsEnabled] = useState(true);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [aspectRatio, setAspectRatio] = useState<number>(16 / 9);
  const [isMuted, setIsMuted] = useState(false);
  const [isPlaying, setIsPlaying] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editText, setEditText] = useState("");
  const [activeTab, setActiveTab] = useState<"captions" | "style">("style");

  const [suggestions, setSuggestions] = useState<Record<string, any>>({});
  const skipSuggestionsRef = useRef(false);
  const suggestionsRequestRef = useRef(0);
  const pendingSuggestedSegmentIdsRef = useRef<Set<string>>(new Set());
  const skipAutosaveRef = useRef(false);
  const projectIdRef = useRef<string | null>(null);
  const sourceKeyRef = useRef<string | null>(null);
  const saveQueueRef = useRef<Promise<void>>(Promise.resolve());
  const saveRevisionRef = useRef(0);
  const projectSnapshotRef = useRef<ProjectSnapshot | null>(null);

  const fetchSuggestions = async (requestId: number) => {
    if (!segments.length) return;

    const MIN_GAP = 5.0;
    const MAX_GAP = 15.0;
    const finalWindows: any[] = [];

    const STOP_WORDS = new Set([
      "the", "a", "an", "this", "that", "and", "or", "but", "in", "on", "at", "to", "from", "by", "of", "with", "is", "are", "was", "were", "be", "been", "being", "it", "i", "you", "he", "she", "we", "they", "my", "your", "his", "her", "its", "our", "their", "can", "could", "will", "would", "should", "may", "might", "must", "do", "does", "did", "have", "has", "had"
    ]);

    const cleanQuery = (text: string) => {
      const words = text.toLowerCase().split(/\\s+/);
      const filtered = words.filter(w => !STOP_WORDS.has(w) && w.length > 1);
      return filtered.length > 0 ? filtered.join(" ") : text;
    };

    const calculateScore = (text: string) => {
      const words = text.toLowerCase().split(/\\s+/);
      if (words.length < 2) return 0.1;
      if (words.length > 12) return 0.3;

      let score = 0;
      words.forEach(w => {
        if (!STOP_WORDS.has(w) && w.length > 3) score += 1;
      });

      return score / words.length;
    };

    let currentSearchStart = 0;

    while (currentSearchStart < (segments[segments.length - 1]?.end || 0)) {
      const windowEnd = currentSearchStart + MAX_GAP;
      const candidates = segments.filter(s => s.start >= currentSearchStart && s.start <= windowEnd);

      if (candidates.length > 0) {
        let bestSeg = candidates[0];
        let maxScore = -1;

        candidates.forEach(s => {
          const score = calculateScore(s.text);
          if (score > maxScore) {
            maxScore = score;
            bestSeg = s;
          }
        });

        if (maxScore > 0.2) {
          finalWindows.push({
            id: `auto-${bestSeg.id}`,
            start: bestSeg.start,
            end: bestSeg.end,
            query: cleanQuery(bestSeg.text)
          });
          currentSearchStart = bestSeg.end + MIN_GAP;
        } else {
          currentSearchStart += 5.0;
        }
      } else {
        currentSearchStart += 5.0;
      }
    }

    if (finalWindows.length === 0 && segments.length > 0) {
      finalWindows.push({
        id: `auto-${segments[0].id}`,
        start: segments[0].start,
        end: segments[0].end,
        query: cleanQuery(segments[0].text)
      });
    }

    const searchWindows = limitBrollWindows(finalWindows);
    pendingSuggestedSegmentIdsRef.current = new Set(
      searchWindows.map((window) => window.id.slice("auto-".length)),
    );
    try {
      const results = await fetchBrollSuggestions(searchWindows);
      if (requestId !== suggestionsRequestRef.current) return;
      if (results.length) {
        const map: Record<string, any> = {};
        results.forEach(r => {
          map[r.windowId] = { ...r, currentIndex: 0 };
        });
        setSuggestions(map);

        const autoAssignments: BRollClip[] = [];
        results.forEach(r => {
          if (r.windowId.startsWith("auto-") && r.clips?.[0]) {
            const clip = r.clips[0];
            const seg = segments.find(s => s.id === r.windowId.replace("auto-", ""));
            if (seg) {
              autoAssignments.push(assignBrollTransitions({
                id: `${seg.id}-${clip.id}`,
                windowId: r.windowId,
                segmentId: seg.id,
                start: seg.start,
                end: Math.max(seg.end, seg.start + 3),
                source: clip.source,
                previewUrl: clip.previewUrl,
                thumbnail: clip.thumbnail,
                query: r.query,
                durationHint: clip.durationHint,
              }));
            }
          }
        });

        if (autoAssignments.length > 0) {
          setBrolls(prev =>
            cycleBrollTransitions(
              [...prev, ...autoAssignments].sort((a, b) => a.start - b.start)
            )
          );
        }
      }
    } catch (error) {
      if (requestId !== suggestionsRequestRef.current) return;
      const message = error instanceof Error ? error.message : "Could not load B-roll suggestions.";
      console.error("B-roll fetch failed", error);
      toast({
        title: "B-roll suggestions unavailable",
        description: message,
        variant: "destructive",
      });
    } finally {
      if (requestId === suggestionsRequestRef.current) {
        pendingSuggestedSegmentIdsRef.current.clear();
      }
    }
  };

  useEffect(() => {
    if (stage !== "done" || !segments.length) return;
    if (skipSuggestionsRef.current) {
      skipSuggestionsRef.current = false;
      return;
    }
    const requestId = ++suggestionsRequestRef.current;
    void fetchSuggestions(requestId);
    return () => {
      suggestionsRequestRef.current += 1;
      pendingSuggestedSegmentIdsRef.current.clear();
    };
  }, [stage]);

  const [wordsPerCaption, setWordsPerCaption] = useState(5);
  const [wordsPerCaptionInput, setWordsPerCaptionInput] = useState("5");
  const [trimPreset, setTrimPreset] = useState<TrimPreset>("natural");
  const [pendingBrollOperations, setPendingBrollOperations] = useState(0);
  const [isExportingVideo, setIsExportingVideo] = useState(false);
  const [exportQuality, setExportQuality] = useState<ExportQuality>("1080p");
  const [exportProgress, setExportProgress] = useState(0);
  const [exportMsg, setExportMsg] = useState<string | null>(null);
  const [exportDownloadUrl, setExportDownloadUrl] = useState<string | null>(null);
  const [exportVideoUrl, setExportVideoUrl] = useState<string | null>(null);
  const exportStorageKey = sourceKey ? `editron-export-job:${sourceKey}` : null;

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const previewRef = useRef<HTMLDivElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const exportPollControllerRef = useRef<AbortController | null>(null);
  const loadedInitialFileRef = useRef<File | null>(null);
  const generationRequestIdRef = useRef(0);
  const generationAbortControllerRef = useRef<AbortController | null>(null);
  const [dragOver, setDragOver] = useState(false);

  const watchExport = useCallback(async (jobId: string, storageKey: string): Promise<void> => {
    exportPollControllerRef.current?.abort();
    const controller = new AbortController();
    exportPollControllerRef.current = controller;
    setIsExportingVideo(true);
    setExportMsg("Export queued. Waiting for a worker…");

    try {
      while (!controller.signal.aborted) {
        await new Promise<void>((resolve) => window.setTimeout(resolve, 1_000));
        const statusResponse = await fetch(`/api/exports/${jobId}`, {
          cache: "no-store",
          signal: controller.signal,
        });
        const responseBody: unknown = await statusResponse.json();
        if (!statusResponse.ok) {
          const responseError = responseBody && typeof responseBody === "object" &&
            "error" in responseBody && typeof responseBody.error === "string"
            ? responseBody.error
            : "Could not check export progress.";
          throw new Error(responseError);
        }

        const parsedStatus = exportStatusSchema.safeParse(responseBody);
        if (!parsedStatus.success) {
          throw new Error("The export worker returned an invalid status.");
        }

        const status = parsedStatus.data;
        setExportProgress(status.progress);
        if (status.status === "failed") {
          try {
            if (window.localStorage.getItem(storageKey) === jobId) {
              window.localStorage.removeItem(storageKey);
            }
          } catch (error) {
            console.error("[CaptionStudio] Could not clear failed export state:", error);
          }
          setExportMsg(`Export failed. ${status.error || "Video export failed. Please try again."}`);
          return;
        }
        if (status.status === "completed") {
          if (!status.result) {
            throw new Error("The completed MP4 result is not available.");
          }

          setExportVideoUrl(status.result.videoUrl);
          setExportDownloadUrl(status.result.downloadUrl);
          const downloadMarkerKey = `${storageKey}:downloaded:${jobId}`;
          let downloadAlreadyStarted = false;
          try {
            downloadAlreadyStarted = window.localStorage.getItem(downloadMarkerKey) === "true";
            if (!downloadAlreadyStarted) {
              window.localStorage.setItem(downloadMarkerKey, "true");
            }
          } catch (error) {
            console.error("[CaptionStudio] Could not persist export download state:", error);
          }

          if (!downloadAlreadyStarted) {
            const link = document.createElement("a");
            link.href = status.result.downloadUrl;
            link.download = "editron-captioned-video.mp4";
            link.rel = "noopener";
            document.body.appendChild(link);
            link.click();
            link.remove();
            setExportMsg("MP4 ready. Download started; use the button below if it does not appear in Downloads.");
          } else {
            setExportMsg("MP4 ready. Use Download MP4 to save it to your Downloads folder.");
          }
          return;
        }

        setExportMsg(status.stage === "preparing" ? "Preparing export media…"
          : status.stage === "rendering" ? "Rendering captions and B-roll…"
            : status.stage === "finalizing" ? "Finishing your MP4…"
              : "Waiting for an export worker…");
      }
    } catch (error) {
      if (controller.signal.aborted) return;
      console.error("[CaptionStudio] Could not monitor server export:", error);
      const message = error instanceof Error ? error.message : "Could not check export progress.";
      setExportMsg(`Export failed to connect. ${message} The server may still be rendering; reopen this project to check again.`);
    } finally {
      if (exportPollControllerRef.current === controller) {
        exportPollControllerRef.current = null;
        setIsExportingVideo(false);
      }
    }
  }, []);

  useEffect(() => {
    if (!sourceKey || !exportStorageKey) return;
    let jobId: string | null;
    try {
      jobId = window.localStorage.getItem(exportStorageKey);
    } catch (error) {
      console.error("[CaptionStudio] Could not restore export state:", error);
      return;
    }
    if (!jobId) return;

    const parsedJob = exportQueuedSchema.safeParse({ jobId, status: "QUEUED" });
    if (!parsedJob.success) {
      console.error("[CaptionStudio] Saved export job ID is invalid.");
      try {
        window.localStorage.removeItem(exportStorageKey);
      } catch (error) {
        console.error("[CaptionStudio] Could not clear invalid export state:", error);
      }
      return;
    }

    const timerId = window.setTimeout(() => {
      void watchExport(parsedJob.data.jobId, exportStorageKey);
    }, 0);
    return () => {
      window.clearTimeout(timerId);
      exportPollControllerRef.current?.abort();
    };
  }, [sourceKey, exportStorageKey, watchExport]);

  const projectSnapshot = useMemo<ProjectSnapshot>(() => ({
    sourceName,
    isAudio,
    segments,
    style,
    brolls,
    aspectRatio,
    wordsPerCaption,
    autoEmojiEnabled: true,
    brollTransitionsEnabled,
  }), [
    sourceName,
    isAudio,
    segments,
    style,
    brolls,
    aspectRatio,
    wordsPerCaption,
    brollTransitionsEnabled,
  ]);

  useEffect(() => {
    projectSnapshotRef.current = projectSnapshot;
  }, [projectSnapshot]);

  useEffect(() => {
    if (
      projectLoadState !== "ready" ||
      segments.length === 0 ||
      (!savedProjectId && !sourceKey)
    ) {
      return;
    }
    if (skipAutosaveRef.current) {
      skipAutosaveRef.current = false;
      return;
    }

    const revision = ++saveRevisionRef.current;
    setProjectSaveState("saving");
    const timer = window.setTimeout(() => {
      const expectedSourceKey = sourceKey;
      saveQueueRef.current = saveQueueRef.current
        .catch(() => undefined)
        .then(async () => {
          const snapshot = projectSnapshotRef.current;
          if (!snapshot) return;

          const currentProjectId = projectIdRef.current;
          if (currentProjectId) {
            setProjectSaveState("saving");
            await updateProject(currentProjectId, {
              name: snapshot.sourceName.replace(/\.[^.]+$/, "") || "Untitled project",
              snapshot,
            });
          } else {
            const currentSourceKey = sourceKeyRef.current;
            if (!currentSourceKey || currentSourceKey !== expectedSourceKey) return;
            setProjectSaveState("saving");
            const createdProject = await createProject({
              name: snapshot.sourceName.replace(/\.[^.]+$/, "") || "Untitled project",
              sourceKey: currentSourceKey,
              snapshot,
            });
            if (sourceKeyRef.current !== currentSourceKey) return;
            skipAutosaveRef.current = revision === saveRevisionRef.current;
            projectIdRef.current = createdProject.id;
            setSavedProjectId(createdProject.id);
            onSavedProjectChange?.(createdProject.id);
          }

          if (revision === saveRevisionRef.current) setProjectSaveState("saved");
        })
        .catch((error: unknown) => {
          console.error("[CaptionStudio] Project autosave failed:", error);
          if (revision !== saveRevisionRef.current) return;
          setProjectSaveState("error");
          toast({
            title: "Project could not be saved",
            description: error instanceof Error ? error.message : "Try editing again to retry saving.",
            variant: "destructive",
          });
        });
    }, 800);

    return () => window.clearTimeout(timer);
  }, [
    projectLoadState,
    sourceName,
    sourceKey,
    savedProjectId,
    isAudio,
    segments,
    style,
    brolls,
    aspectRatio,
    wordsPerCaption,
    brollTransitionsEnabled,
    onSavedProjectChange,
    saveRetry,
  ]);

  useEffect(() => {
    const hasUnsavedWork = hasUnsavedWorkspaceWork(
      stage, !!file, !!savedProjectId, projectSaveState,
    );
    onUnsavedWorkChange?.(hasUnsavedWork);
    if (!hasUnsavedWork) return;
    const warnBeforeLeaving = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", warnBeforeLeaving);
    return () => window.removeEventListener("beforeunload", warnBeforeLeaving);
  }, [stage, file, savedProjectId, projectSaveState, onUnsavedWorkChange]);

  const handleFile = useCallback(
    (f: File | null) => {
      if (!f) return;
      if (hasUnsavedWorkspaceWork(stage, !!file, !!savedProjectId, projectSaveState) &&
          !window.confirm("Replacing this file will discard unsaved work. Continue?")) return;
      saveRevisionRef.current += 1;
      generationRequestIdRef.current += 1;
      generationAbortControllerRef.current?.abort();
      generationAbortControllerRef.current = null;
      videoRef.current?.pause();
      if (videoUrl) URL.revokeObjectURL(videoUrl);
      const url = URL.createObjectURL(f);
      setFile(f);
      setSourceName(f.name);
      setSourceKey(null);
      sourceKeyRef.current = null;
      setSavedProjectId(null);
      onSavedProjectChange?.(null);
      projectIdRef.current = null;
      setProjectSaveState("idle");
      setVideoUrl(url);
      // Some phones and browsers report an empty type, so fall back to the extension.
      setIsAudio(
        f.type
          ? !f.type.startsWith("video/")
          : /\.(mp3|wav|m4a|ogg|aac)$/i.test(f.name),
      );
      setBrollTransitionsEnabled(true);
      setStyle(DEFAULT_STYLE);
      setSegments([]);
      setTimingSource(null);
      setBrolls([]);
      setCurrentTime(0);
      setDuration(0);
      setIsPlaying(false);
      setStage("idle");
      setErrorMsg(null);
      setExportMsg(null);
      setExportDownloadUrl(null);
      setExportVideoUrl(null);
      setExportProgress(0);
      setIsExportingVideo(false);
      setAspectRatio(16 / 9);
    },
    [videoUrl, onSavedProjectChange, stage, file, savedProjectId, projectSaveState]
  );

  useEffect(() => {
    if (initialFile && loadedInitialFileRef.current !== initialFile) {
      loadedInitialFileRef.current = initialFile;
      handleFile(initialFile);
    }
  }, [handleFile, initialFile]);

  useEffect(() => {
    if (!projectId) return;

    let isCurrent = true;
    getProject(projectId)
      .then(({ project, videoUrl: savedVideoUrl }) => {
        if (!isCurrent) return;

        const snapshot = project.snapshot;
        skipSuggestionsRef.current = true;
        skipAutosaveRef.current = true;
        setErrorMsg(null);
        setExportMsg(null);
        setExportDownloadUrl(null);
        setExportVideoUrl(null);
        setExportProgress(0);
        setIsExportingVideo(false);
        setSavedProjectId(project.id);
        projectIdRef.current = project.id;
        setSourceKey(project.sourceKey);
        sourceKeyRef.current = project.sourceKey;
        setSourceName(snapshot.sourceName);
        setIsAudio(snapshot.isAudio);
        setSegments(snapshot.segments);
        setTimingSource(null);
        setStyle(snapshot.style);
        setBrolls(
          cycleBrollTransitions(
            [...snapshot.brolls].sort((a, b) => a.start - b.start)
          )
        );
        setAspectRatio(snapshot.aspectRatio);
        setWordsPerCaption(snapshot.wordsPerCaption);
        setWordsPerCaptionInput(String(snapshot.wordsPerCaption));
        setBrollTransitionsEnabled(snapshot.brollTransitionsEnabled ?? true);
        setVideoUrl(savedVideoUrl);
        setStage("done");
        setProjectLoadState("ready");
        setProjectSaveState("saved");
      })
      .catch((error: unknown) => {
        if (!isCurrent) return;
        const message = error instanceof Error ? error.message : "Could not load this project.";
        setErrorMsg(message);
        setStage("error");
        setProjectLoadState("error");
      });

    return () => {
      isCurrent = false;
    };
  }, [projectId]);

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;

    const handlePlay = () => setIsPlaying(true);
    const handlePause = () => setIsPlaying(false);

    video.addEventListener("play", handlePlay);
    video.addEventListener("pause", handlePause);

    return () => {
      video.removeEventListener("play", handlePlay);
      video.removeEventListener("pause", handlePause);
    };
  }, [videoUrl]);

  useEffect(() => {
    let frameId: number;
    const updateTime = () => {
      if (videoRef.current && !videoRef.current.paused) {
        setCurrentTime(videoRef.current.currentTime);
      }
      frameId = requestAnimationFrame(updateTime);
    };
    updateTime();
    return () => cancelAnimationFrame(frameId);
  }, []);

  const onDrop = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setDragOver(false);
    const f = e.dataTransfer.files?.[0] || null;
    handleFile(f);
  };

  const generate = async () => {
    if (
      stage === "uploading" ||
      stage === "queued" ||
      stage === "transcribing" ||
      stage === "timing"
    ) return;
    if (stage === "done") return;
    if (!file) {
      setErrorMsg("Upload a file first.");
      setStage("error");
      return;
    }
    const requestId = ++generationRequestIdRef.current;
    const abortController = new AbortController();
    generationAbortControllerRef.current = abortController;
    videoRef.current?.pause();
    setErrorMsg(null);
    setStage("uploading");

    try {
      const fd = new FormData();
      fd.append("file", file);
      fd.append("words_per_caption", String(wordsPerCaption));
      fd.append("trim_preset", trimPreset);

      const enqueueResponse = await fetch("/api/transcribe", {
        method: "POST",
        body: fd,
        signal: abortController.signal,
      });
      const enqueueData = await enqueueResponse.json();

      if (!enqueueResponse.ok || !enqueueData.success || typeof enqueueData.jobId !== "string") {
        throw new Error(enqueueData.error || "Could not queue this video.");
      }

      if (requestId !== generationRequestIdRef.current) return;
      setStage("queued");

      let data: any;
      while (true) {
        const statusResponse = await fetch(
          `/api/transcribe/${encodeURIComponent(enqueueData.jobId)}`,
          { cache: "no-store", signal: abortController.signal },
        );
        const statusData = await statusResponse.json();
        if (!statusResponse.ok) {
          throw new Error(statusData.error || "Could not check video processing status.");
        }
        if (requestId !== generationRequestIdRef.current) return;

        if (statusData.status === "FAILED") {
          throw new Error(statusData.error || "Video processing failed.");
        }
        if (statusData.status === "SUCCEEDED") {
          if (!statusData.result) throw new Error("The video result was empty.");
          data = statusData.result;
          break;
        }
        if (statusData.status !== "QUEUED" && statusData.status !== "PROCESSING") {
          throw new Error("The video processing status was invalid.");
        }
        setStage(statusData.status === "QUEUED" ? "queued" : "transcribing");
        await new Promise((resolve) => setTimeout(resolve, 2_000));
      }

      if (requestId !== generationRequestIdRef.current) return;
      if (typeof data.tightenedVideoUrl === "string") setVideoUrl(data.tightenedVideoUrl);
      if (typeof data.sourceKey !== "string" || !data.sourceKey) {
        throw new Error("The processed video was not saved to project storage.");
      }
      setSourceKey(data.sourceKey);
      sourceKeyRef.current = data.sourceKey;

      setStage("timing");
      await new Promise((r) => setTimeout(r, 250));

      const rawSegs: CaptionSegment[] = (data.captions || []).map(
        (c: {
          id?: string;
          start: number;
          end: number;
          text: string;
          words?: CaptionSegment["words"];
        }, i: number) => ({
          id: c.id || `seg-${i}-${Math.random().toString(36).slice(2, 8)}`,
          start: c.start,
          end: c.end,
          text: applyAutoEmojis(c.text),
          words: c.words,
        })
      );

      if (rawSegs.length === 0) {
        throw new Error("No captions generated. Try a different file with clearer speech.");
      }

      setSegments(rawSegs);
      setTimingSource(
        data.timingSource === "word" || data.timingSource === "estimated"
          ? data.timingSource
          : null,
      );
      setStage("done");
      toast({
        title: "Edit done!",
        description: "Your video is edited and ready in the studio.",
      });
    } catch (err: unknown) {
      if (requestId !== generationRequestIdRef.current) return;
      const msg = err instanceof Error ? err.message : "Transcription failed.";
      setErrorMsg(msg);
      setStage("error");
      toast({
        title: "Transcription failed",
        description: msg,
        variant: "destructive",
      });
    } finally {
      if (requestId === generationRequestIdRef.current) {
        generationAbortControllerRef.current = null;
      }
    }
  };

  const updateSegment = (id: string, patch: Partial<CaptionSegment>) => {
    setSegments((prev) => prev.map((s) => {
      if (s.id === id) {
        let finalText = patch.text ?? s.text;
        if (patch.text) {
          finalText = applyAutoEmojis(finalText);
        }
        return { ...s, ...patch, text: finalText };
      }
      return s;
    }));
  };

  const assignClip = (segmentId: string, clip: any) => {
    setBrolls((prev) => {
      const windowId = clip.windowId;
      if (!windowId) return prev;

      const previousClip = prev.find((b) => b.windowId === windowId);
      const withoutThisWindow = prev.filter((b) => b.windowId !== windowId);
      const seg = segments.find(s => s.id === segmentId);
      const start = seg?.start || 0;

      const duration = Math.max(3, Math.min(4, 6));

      return cycleBrollTransitions([
        ...withoutThisWindow,
        assignBrollTransitions({
          ...clip,
          id: `${segmentId}-${clip.id}`,
          windowId: windowId,
          segmentId,
          start: start,
          end: start + duration,
          transitionOrder: previousClip?.transitionOrder ?? clip.transitionOrder,
        }),
      ].sort((a, b) => a.start - b.start));
    });
  };

  const fetchAndAssignBroll = async (segmentId: string, text: string) => {
    try {
      const res = await fetch("/api/broll", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          windows: [{
            id: `direct-${segmentId}`,
            start: 0,
            end: 6,
            query: text
          }]
        }),
      });

      const data = await res.json().catch(() => null);

      if (!res.ok || !data?.success) {
        throw new Error(
          data?.error || `B-roll request failed with status ${res.status}`
        );
      }

      if (!data.success || !data.results || data.results.length === 0) {
        toast({ title: "No clips found", description: `Could not find B-roll for "${text}"`, variant: "destructive" });
        return;
      }

      const bestClip = data.results[0].clips?.[0];
      if (!bestClip) {
        toast({ title: "No clips found", description: "The search returned no visual matches.", variant: "destructive" });
        return;
      }

      const seg = segments.find(s => s.id === segmentId);
      const start = seg?.start || 0;
      const duration = Math.max(3, Math.min(4, 6));

      setBrolls((prev) => {
        const windowId = `direct-${segmentId}`;
        const previousClip = prev.find((b) => b.windowId === windowId);
        const withoutThisWindow = prev.filter((b) => b.windowId !== windowId);
        return cycleBrollTransitions([
          ...withoutThisWindow,
          assignBrollTransitions({
            id: `${segmentId}-${bestClip.id}`,
            windowId: windowId,
            segmentId,
            start: start,
            end: start + duration,
            source: bestClip.source,
            previewUrl: bestClip.previewUrl,
            thumbnail: bestClip.thumbnail,
            query: text,
            durationHint: bestClip.durationHint,
            transitionOrder: previousClip?.transitionOrder,
          }),
        ].sort((a, b) => a.start - b.start));
      });

      toast({ title: "B-roll added", description: `Added clip for "${text}"` });
    } catch (e) {
      const message = e instanceof Error ? e.message : "Unknown B-roll error";
      console.error("Direct B-roll error:", message);
      toast({ title: "Error", description: message, variant: "destructive" });
    }
  };

  const removeClip = (windowId: string) => {
    setBrolls((prev) => prev.filter((b) => b.windowId !== windowId));
  };

  const regenerateClip = async (clip: BRollClip) => {
    const windowId = clip.windowId;
    const query = clip.query;
    let s = suggestions[windowId];

    if (!s || !s.clips || s.clips.length === 0) {
      try {
        const res = await fetch("/api/broll", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            windows: [{
              id: windowId,
              start: clip.start,
              end: clip.end,
              query: query
            }]
          }),
        });
        const data = await res.json();
        if (!data.success || !data.results?.[0]?.clips?.length) {
          toast({ title: "No clips available", description: "Could not find alternative clips.", variant: "destructive" });
          return;
        }

        const newClips = data.results[0].clips;
        const currentClipId = clip.id.includes('-') ? clip.id.split('-').pop() : clip.id;
        const filteredClips = newClips.filter(c => c.id !== currentClipId);

        if (filteredClips.length === 0) {
          toast({ title: "Same clip found", description: "API returned the same clip.", variant: "destructive" });
          return;
        }

        const suggestionResult = {
          windowId,
          start: clip.start,
          end: clip.end,
          query: query,
          clips: newClips,
          currentIndex: 0
        };
        setSuggestions(prev => ({ ...prev, [windowId]: suggestionResult }));
        s = suggestionResult;
      } catch (e) {
        console.error("Regen error:", e);
        toast({ title: "Error", description: "Failed to regenerate clip.", variant: "destructive" });
        return;
      }
    }

    const nextIndex = (s.currentIndex + 1) % s.clips.length;
    const selectedClip = s.clips[nextIndex];

    setSuggestions(prev => ({
      ...prev,
      [windowId]: {
        ...s,
        currentIndex: nextIndex
      }
    }));

    setBrolls((prev) => {
      const previousClip = prev.find((b) => b.windowId === windowId);
      const withoutThisWindow = prev.filter((b) => b.windowId !== windowId);
      const duration = Math.max(3, Math.min(clip.end - clip.start, 4));
      return cycleBrollTransitions([
        ...withoutThisWindow,
        assignBrollTransitions({
          id: `${windowId}-${selectedClip.id}`,
          windowId: windowId,
          segmentId: clip.segmentId,
          start: clip.start,
          end: clip.start + duration,
          source: selectedClip.source,
          previewUrl: selectedClip.previewUrl,
          thumbnail: selectedClip.thumbnail,
          query: query,
          durationHint: selectedClip.durationHint,
          transitionOrder: previousClip?.transitionOrder,
        }),
      ].sort((a, b) => a.start - b.start));
    });

    toast({ title: "B-roll cycled", description: `Switched to clip ${nextIndex + 1} of ${s.clips.length}` });
  };

  const commitEdit = (id: string) => {
    updateSegment(id, { text: editText.trim() || " " });
    setEditingId(null);
    setEditText("");
  };

  const seekTo = (t: number, play = false) => {
    const video = videoRef.current;
    if (video) {
      video.currentTime = t;
      setCurrentTime(t);
      if (play && video.paused) {
        video.play().catch((error: unknown) => {
          if (!isInterruptedPlayback(error, video)) {
            console.error("[CaptionStudio] Playback failed:", error);
            toast({ title: "Playback failed", description: "Please try playing the video again.", variant: "destructive" });
          }
        });
      }
    }
  };

  const togglePlay = () => {
    const video = videoRef.current;
    if (!video) return;
    if (video.paused) {
      video.play().catch((error: unknown) => {
        if (!isInterruptedPlayback(error, video)) {
          console.error("[CaptionStudio] Playback failed:", error);
          toast({ title: "Playback failed", description: "Please try playing the video again.", variant: "destructive" });
        }
      });
    } else {
      video.pause();
    }
  };

  const toggleMute = () => {
    if (!videoRef.current) return;
    const nextMute = !videoRef.current.muted;
    videoRef.current.muted = nextMute;
    setIsMuted(nextMute);
  };

  const toggleFullScreen = () => {
    if (!previewRef.current) return;
    if (!document.fullscreenElement) {
      previewRef.current.requestFullscreen().catch((err: Error) => {
        console.error("[CaptionStudio] Fullscreen failed:", err);
        toast({ title: "Fullscreen unavailable", description: err.message, variant: "destructive" });
      });
    } else {
      document.exitFullscreen().catch((err: Error) => {
        console.error("[CaptionStudio] Exiting fullscreen failed:", err);
        toast({ title: "Could not exit fullscreen", description: err.message, variant: "destructive" });
      });
    }
  };

  const exportSRT = () => {
    if (!segments.length) return;
    downloadFile("editron-captions.srt", generateSRT(segments), "application/x-subrip");
  };

  const exportVTT = () => {
    if (!segments.length) return;
    downloadFile("editron-captions.vtt", generateVTT(segments), "application/x-subrip");
  };

  const exportTXT = () => {
    if (!segments.length) return;
    downloadFile("editron-transcript.txt", generateTXT(segments), "text/plain");
  };

  const exportVideo = async (): Promise<void> => {
    if (!segments.length || !videoUrl || !sourceKey || !exportStorageKey || isAudio || duration <= 0) return;

    setIsExportingVideo(true);
    setExportProgress(0);
    setExportDownloadUrl(null);
    setExportVideoUrl(null);
    setExportMsg("Starting server export…");

    try {
      const enqueueResponse = await fetch("/api/exports", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          sourceKey,
          quality: exportQuality,
          durationSeconds: duration,
          snapshot: projectSnapshot,
        }),
      });
      const enqueueBody: unknown = await enqueueResponse.json();
      if (!enqueueResponse.ok) {
        const responseError = enqueueBody && typeof enqueueBody === "object" &&
          "error" in enqueueBody && typeof enqueueBody.error === "string"
          ? enqueueBody.error
          : "Could not queue this export. Please try again.";
        throw new Error(responseError);
      }
      const queued = exportQueuedSchema.safeParse(enqueueBody);
      if (!queued.success) {
        throw new Error("The export service returned an invalid job.");
      }

      try {
        window.localStorage.setItem(exportStorageKey, queued.data.jobId);
        window.localStorage.removeItem(`${exportStorageKey}:downloaded:${queued.data.jobId}`);
      } catch (error) {
        console.error("[CaptionStudio] Could not persist export state:", error);
      }
      await watchExport(queued.data.jobId, exportStorageKey);
    } catch (error) {
      console.error("[CaptionStudio] Server export failed:", error);
      setExportMsg(error instanceof Error ? `Export failed. ${error.message}` : "Export failed. Please try again.");
      setIsExportingVideo(false);
    }
  };

  const updateStyle = (patch: Partial<CaptionStyle>) => {
    setStyle((s) => {
      if (patch.hyperStyleId) {
        const preset = CINEMATIC_PRESETS[patch.hyperStyleId];
        return {
          ...s,
          animationType: undefined,
          fontWeight: undefined,
          letterSpacingUnit: undefined,
          inactiveOpacity: undefined,
          pillColor: undefined,
          pillBorder: undefined,
          pillBorderRadius: undefined,
          pillPaddingX: undefined,
          pillPaddingY: undefined,
          accentColor: undefined,
          textShadow: undefined,
          shadowColor: undefined,
          shadowBlur: undefined,
          shadowOffsetX: undefined,
          shadowOffsetY: undefined,
          activeWordFontFamily: undefined,
          activeWordFontStyle: undefined,
          activeWordFontWeight: undefined,
          ...preset,
          hyperStyleId: patch.hyperStyleId,
        };
      }
      return { ...s, ...patch, hyperStyleId: null };
    });
  };

  const generateHookTitle = useCallback(async () => {
    // Removed
  }, []);

  const toggleHookTitle = (enabled: boolean) => {
    // Removed
  };

  const isProcessing = stage === "uploading" || stage === "queued" ||
    stage === "transcribing" || stage === "timing";
  const canExport = segments.length > 0 && !isAudio && !!videoUrl && !!sourceKey &&
    duration > 0 && !isProcessing;
  const activeIdx = segments.findIndex((s) => currentTime >= s.start && currentTime < s.end);

  const changeWordsPerCaption = (value: number) => {
    if (value === wordsPerCaption) return;
    if (segments.length) {
      const regrouped = regroupCaptions(segments, brolls, value, pendingSuggestedSegmentIdsRef.current);
      setSegments(regrouped.segments);
      setBrolls(regrouped.brolls);
    }
    setWordsPerCaption(value);
  };

  return (
    <section id="studio" className="relative scroll-mt-20 bg-background py-6 sm:py-8">
      <div className="mx-auto w-full max-w-7xl px-4 sm:px-6 lg:px-8">
        {/* Studio card */}
        <div className="overflow-hidden rounded-3xl border-liquid-metal bg-zinc-950 shadow-2xl">
          {/* Toolbar */}
          <div className="flex flex-col gap-3 border-b border-zinc-800 bg-black px-4 py-3 sm:flex-row sm:items-center sm:justify-between sm:px-6">
            <div className="flex min-w-0 items-start gap-3">
              <div className="relative mt-0.5 h-5 w-9 shrink-0 overflow-hidden">
                <Image
                  src="/editron-studio-logo.jpeg"
                  alt="Editron logo"
                  width={752}
                  height={564}
                  className="absolute left-[-22px] top-[-18px] h-[56px] w-[75px] max-w-none"
                />
              </div>
              <div className="min-w-0">
                <div className="text-sm font-bold leading-5 text-white">Editron Studio</div>
                <div className="break-all text-xs leading-4 text-muted-foreground">
                  {sourceName || "No file loaded"}{" "}
                  {file && <span className="text-primary">· {(file.size / 1024 / 1024).toFixed(2)} MB</span>}
                  {(savedProjectId || sourceKey) && (
                    <span className={cn(
                      "ml-2",
                      projectSaveState === "error" ? "text-red-400" : "text-zinc-500",
                    )}>
                      {projectSaveState === "saving"
                        ? "· Saving project…"
                        : projectSaveState === "error"
                          ? "· Save failed"
                          : projectSaveState === "saved"
                            ? "· Saved to workspace"
                            : ""}
                    </span>
                  )}
                  {projectSaveState === "error" && (
                    <button
                      type="button"
                      onClick={() => setSaveRetry((value) => value + 1)}
                      className="ml-2 text-primary underline underline-offset-2"
                    >
                      Retry save
                    </button>
                  )}
                </div>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <div className="flex h-11 items-center gap-2 rounded-md border border-border bg-card px-3 sm:h-9">
                <Label htmlFor="trim-preset" className="text-xs font-medium text-muted-foreground">
                  Auto Trim:
                </Label>
                <Select
                  value={trimPreset}
                  onValueChange={(value) => {
                    if (value === "off" || value === "natural" || value === "tight") {
                      setTrimPreset(value);
                    }
                  }}
                  disabled={isProcessing || stage === "done" || isExportingVideo || pendingBrollOperations > 0 || projectLoadState === "loading"}
                >
                  <SelectTrigger
                    id="trim-preset"
                    aria-label="Auto Trim"
                    className="h-8 w-[110px] border-transparent bg-transparent px-1 text-xs text-white"
                  >
                    <SelectValue placeholder="Natural" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="off">Off</SelectItem>
                    <SelectItem value="natural">Natural</SelectItem>
                    <SelectItem value="tight">Tight</SelectItem>
                  </SelectContent>
                </Select>
              </div>

              <TooltipProvider>
                <Tooltip>
                  <TooltipTrigger asChild>
                    <div className="flex h-11 items-center gap-2 rounded-md border border-border bg-card px-3 sm:h-9">
                      <Label htmlFor="wpc-input" className="text-xs font-medium text-muted-foreground">
                        Words/caption
                      </Label>
                      <Input
                        id="wpc-input"
                        type="number"
                        min={1}
                        max={12}
                        value={wordsPerCaptionInput}
                        onChange={(e) => {
                          const input = e.target.value;
                          setWordsPerCaptionInput(input);
                          if (/^\d+$/.test(input)) {
                            const value = Number(input);
                            if (value >= 1 && value <= 12) changeWordsPerCaption(value);
                          }
                        }}
                        onBlur={() => setWordsPerCaptionInput(String(wordsPerCaption))}
                        disabled={isProcessing || isExportingVideo || pendingBrollOperations > 0 || projectLoadState === "loading"}
                        aria-invalid={wordsPerCaptionInput !== "" && (!/^\d+$/.test(wordsPerCaptionInput) || Number(wordsPerCaptionInput) < 1 || Number(wordsPerCaptionInput) > 12)}
                        inputMode="numeric"
                        className="h-9 w-12 border-transparent bg-transparent p-0 text-center text-base text-white sm:h-6 sm:text-sm [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
                      />
                    </div>
                  </TooltipTrigger>
                  <TooltipContent>
                    <p>
                      {pendingBrollOperations > 0
                        ? "Wait for the B-roll operation to finish before changing caption length."
                        : "Choose 1–12 words per caption. Existing captions update without processing again."}
                    </p>
                  </TooltipContent>
                </Tooltip>
              </TooltipProvider>

              <LiquidMetalButton
                label={
                  isProcessing
                    ? "Processing…"
                    : stage === "done"
                      ? "Edit done"
                      : "Edit now"
                }
                onClick={generate}
                width={160}
                disabled={
                  isProcessing ||
                  projectLoadState === "loading" ||
                  !file ||
                  stage === "done"
                }
              />
            </div>
          </div>
          {/* Completion and error status */}
          {(stage === "done" || stage === "error") && (
            <div className="border-b border-border bg-card px-4 py-2 sm:px-6">
              <div className="flex flex-wrap items-center gap-2 text-xs">
                {stage === "error" ? (
                  <AlertCircle className="size-4 text-red-500" />
                ) : stage === "done" ? (
                  <CheckCircle2 className="size-4 text-primary" />
                ) : null}
                <span className={cn("font-medium", stage === "error" ? "text-red-600" : "text-white")}>
                  {STAGE_LABELS[stage]}
                </span>
                {errorMsg && <span className="text-red-500"> - {errorMsg}</span>}
                {process.env.NODE_ENV !== "production" && timingSource === "estimated" && (
                  <span className="text-amber-500">
                    Word timings were unavailable; estimated timings are being used.
                  </span>
                )}
                {stage === "done" && segments.length > 0 && (
                  <span className="ml-auto text-muted-foreground">
                    {segments.length} segments · {segments.reduce((a, s) => a + s.text.trim().split(/\s+/).filter(Boolean).length, 0)} words
                  </span>
                )}
              </div>
            </div>
          )}

          {/* Body */}
          <div className="grid min-w-0 gap-0 lg:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)]">
            {/* Left: preview + upload */}
            <div className="min-w-0 border-b border-border p-3 sm:p-6 lg:border-b-0 lg:border-r">
              {videoUrl ? (
                <div className={cn("relative", isProcessing && "overflow-hidden rounded-xl")}>
                {isProcessing && (
                  <motion.div
                    className="flex min-h-[280px] flex-col items-center justify-center rounded-xl border border-zinc-800 bg-gradient-to-b from-zinc-900 to-black px-6 py-10 text-center sm:min-h-[360px]"
                    role="status"
                    aria-live="polite"
                    initial={reduceMotion ? false : { opacity: 0, scale: 0.98, y: 8 }}
                    animate={{ opacity: 1, scale: 1, y: 0 }}
                    transition={{ duration: reduceMotion ? 0 : 0.6, ease: "easeOut" }}
                  >
                    <ProcessingOrb />
                    <ProcessingMessage />
                  </motion.div>
                )}
                <motion.div
                  className={cn("space-y-3", isProcessing && "pointer-events-none absolute inset-x-0 top-0")}
                  aria-hidden={isProcessing}
                  inert={isProcessing}
                  initial={false}
                  animate={isProcessing
                    ? { opacity: 0, scale: reduceMotion ? 1 : 0.98, filter: reduceMotion ? "blur(0px)" : "blur(6px)", transitionEnd: { visibility: "hidden" } }
                    : { opacity: 1, scale: 1, filter: "blur(0px)", visibility: "visible" }}
                  transition={{ duration: reduceMotion ? 0 : 0.5, ease: "easeInOut" }}
                >
                  <div ref={previewRef} className="bg-black fullscreen:flex fullscreen:items-center fullscreen:justify-center">
                  <CaptionPreview
                    videoUrl={videoUrl}
                    isAudio={isAudio}
                    segments={segments}
                    currentTime={currentTime}
                    duration={duration}
                    brollTransitionsEnabled={brollTransitionsEnabled}
                    style={style}
                    videoRef={videoRef}
                    aspectRatio={aspectRatio}
                    onTimeUpdate={(t) => setCurrentTime(t)}
                    onLoadedMetadata={(d) => setDuration(d)}
                    onVideoDimensions={(w, h) => {
                      if (w > 0 && h > 0) {
                        setAspectRatio(w / h);
                      }
                    }}
                    brolls={brolls}
                    onChangeStyle={(patch) => setStyle((s) => ({ ...s, ...patch }))}
                  />
                  </div>
                  {/* Professional Seek Bar */}
                  <div
                    className="relative h-10 w-full sm:h-6"
                  >
                    {/* B-Roll Markers - Rendered FIRST so they are in the background */}
                    <div className="absolute inset-x-0 top-4 h-2 overflow-hidden rounded-full bg-secondary pointer-events-none flex items-center sm:top-2">
                      {brolls && brolls.map((b, idx) => {
                        const left = duration > 0 ? (b.start / duration) * 100 : 0;
                        const width = duration > 0 ? ((b.end - b.start) / duration) * 100 : 0;
                        if (duration <= 0) return null;
                        return (
                          <div
                            key={`${b.id}-${idx}`}
                            className="absolute h-full bg-[#FF6B1A] z-0"
                            style={{
                              left: `${left}%`,
                              width: `${width}%`,
                            }}
                            title={`B-Roll: ${b.query}`}
                          />
                        );
                      })}
                    </div>
                    {/* Playhead - Using a distinct style to ensure it doesn't "wipe out" the orange */}
                    <div
                      className="pointer-events-none absolute top-4 h-2 rounded-full bg-white/30 z-10 sm:top-2"
                      style={{ width: `${duration > 0 ? (currentTime / duration) * 100 : 0}%` }}
                    />
                    {/* Playhead Indicator Line - The sharp white line */}
                    <div
                      className="pointer-events-none absolute top-3 bottom-3 w-0.5 bg-white z-20 sm:top-1 sm:bottom-1"
                      style={{ left: `${duration > 0 ? (currentTime / duration) * 100 : 0}%` }}
                    />
                    <input
                      type="range"
                      min={0}
                      max={duration > 0 && Number.isFinite(duration) ? duration : 0}
                      step={0.01}
                      value={Math.max(0, Math.min(currentTime, duration || 0))}
                      onChange={(event) => seekTo(Number(event.target.value))}
                      disabled={!duration}
                      aria-label="Seek video"
                      aria-valuetext={`${formatClock(currentTime)} of ${formatClock(duration)}`}
                      className="absolute inset-0 z-30 h-full w-full cursor-pointer opacity-0 focus-visible:opacity-100 accent-white"
                    />
                  </div>

                  {/* Mini player controls */}
                  <div className="relative z-10 flex flex-wrap items-center gap-2 rounded-lg border border-border bg-background px-2 py-2 sm:gap-3 sm:px-3">
                    <button
                      type="button"
                      onClick={togglePlay}
                      className="grid size-10 shrink-0 place-items-center rounded-full bg-primary text-primary-foreground shadow-sm hover:bg-primary/90 sm:size-8"
                      aria-label={isPlaying ? "Pause" : "Play"}
                    >
                      {isPlaying ? <Pause className="size-4" /> : <Play className="size-4" />}
                    </button>
                    <span className="font-mono text-xs text-muted-foreground">
                      {formatClock(currentTime)} / {formatClock(duration)}
                    </span>
                    <div className="ml-auto flex items-center gap-1 sm:gap-2">
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        onClick={toggleMute}
                        aria-label={isMuted ? "Unmute" : "Mute"}
                        className="h-10 w-10 px-0 text-muted-foreground hover:bg-secondary hover:text-foreground sm:h-9 sm:w-9"
                      >
                        {isMuted ? <VolumeX className="size-4" /> : <Volume2 className="size-4" />}
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        onClick={toggleFullScreen}
                        aria-label="Toggle fullscreen preview"
                        className="h-10 w-10 px-0 text-muted-foreground hover:bg-secondary hover:text-foreground sm:h-9 sm:w-9"
                      >
                        <Maximize className="size-4" />
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        onClick={() => {
                          if (!fileInputRef.current) return;
                          fileInputRef.current.value = "";
                          fileInputRef.current.click();
                        }}
                        disabled={
                          stage === "uploading" || stage === "queued" ||
                          stage === "transcribing" || stage === "timing"
                        }
                        className="h-10 px-2 text-muted-foreground hover:bg-secondary hover:text-foreground sm:h-9 sm:px-3"
                      >
                        <Upload className="size-4" />
                        Replace
                      </Button>
                    </div>
                  </div>
                </motion.div>
                </div>
              ) : (
                <div
                  onDragOver={(e) => {
                    e.preventDefault();
                    setDragOver(true);
                  }}
                  onDragLeave={() => setDragOver(false)}
                  onDrop={onDrop}
                  className={cn(
                    "grid min-h-[240px] w-full cursor-pointer place-items-center rounded-xl border-2 border-dashed bg-black p-4 text-center transition-all duration-300 sm:aspect-video sm:p-6",
                    dragOver ? "border-zinc-400 bg-zinc-900/50" : "border-zinc-800 hover:border-zinc-600 hover:bg-zinc-900/30"
                  )}
                  onClick={() => fileInputRef.current?.click()}
                  role="button"
                  tabIndex={0}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      fileInputRef.current?.click();
                    }
                  }}
                >
                  <div className="mx-auto max-w-md">
                    <div className="mx-auto mb-4 grid size-16 place-items-center rounded-2xl bg-primary text-primary-foreground shadow-lg">
                      <Upload className="size-7" />
                    </div>
                    <h3 className="text-lg font-bold text-white">
                      Drop a video or audio file
                    </h3>
                    <p className="mt-1 text-sm text-muted-foreground">
                      mp4 · mp3 · wav · m4a · webm · mov · up to 150MB
                    </p>
                    <div className="mt-4 flex items-center justify-center">
                      <span className="inline-flex h-9 items-center gap-2 rounded-md bg-primary px-4 text-sm font-medium text-primary-foreground">
                        <Upload className="size-4" />
                        Choose file
                      </span>
                    </div>
                    <p className="mt-4 text-xs text-muted-foreground">
                      Uploads are processed in the background. Files up to 150 MB and 30 minutes are supported.
                    </p>
                  </div>
                </div>
              )}

                <input
                  ref={fileInputRef}
                  type="file"
                  accept={ACCEPTED}
                  onChange={(event) => {
                    const input = event.currentTarget;
                    handleFile(input.files?.[0] || null);
                    input.value = "";
                  }}
                  disabled={
                    stage === "uploading" || stage === "queued" ||
                    stage === "transcribing" || stage === "timing"
                  }
                  className="hidden"
                  aria-hidden="true"
                />

              {/* Export buttons */}
              <div className="mt-4 flex flex-wrap items-center gap-2">
                <span className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                  Export
                </span>
                <Select value={exportQuality} onValueChange={(v) => setExportQuality(v as typeof exportQuality)} disabled={!canExport || isExportingVideo}>
                  <SelectTrigger aria-label="Export quality" className="h-9 w-[100px] border-border bg-card text-xs">
                    <SelectValue placeholder="Quality" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="480p">480p</SelectItem>
                    <SelectItem value="720p">720p</SelectItem>
                    <SelectItem value="1080p">1080p</SelectItem>
                    <SelectItem value="4k">4K</SelectItem>
                  </SelectContent>
                </Select>
                <LiquidMetalButton
                  label="Export Video"
                  onClick={() => void exportVideo()}
                  width={130}
                  disabled={!canExport || isExportingVideo}
                />
                {!segments.length && (
                  <span className="text-xs text-muted-foreground">Generate captions to enable export</span>
                )}
                {segments.length > 0 && isAudio && (
                  <span className="text-xs text-muted-foreground">Video export needs a video file (not audio-only)</span>
                )}
              </div>
              {/* Export progress bar */}
              {(isExportingVideo || exportMsg) && (
                <div className="mt-3 rounded-lg border border-border bg-background px-4 py-2">
                  <div role="status" aria-live="polite">
                    <div className="flex items-center gap-2 text-xs">
                      {exportMsg && exportMsg.startsWith("Export failed") ? (
                        <AlertCircle className="size-4 text-red-500" />
                      ) : isExportingVideo ? (
                        <Loader2 className="size-4 animate-spin text-primary" />
                      ) : (
                        <Clapperboard className="size-4 text-primary" />
                      )}
                      <span className={cn("font-medium", exportMsg?.startsWith("Export failed") ? "text-red-500" : "text-white")}>
                        {exportMsg || "Processing…"}
                      </span>
                    </div>
                    {isExportingVideo && (
                      <div className="mt-2 h-1 w-full overflow-hidden rounded-full bg-secondary">
                        <motion.div
                          className="h-full bg-primary"
                          initial={false}
                          animate={{ width: `${exportProgress}%` }}
                          transition={{ duration: 0.2 }}
                        />
                      </div>
                    )}
                  </div>
                  {exportDownloadUrl && !isExportingVideo && (
                    <>
                      {exportVideoUrl && (
                        <video
                          className="mt-3 w-full max-w-2xl rounded-lg border border-border bg-black"
                          src={exportVideoUrl}
                          controls
                          playsInline
                          preload="metadata"
                        >
                          Your browser cannot play this exported video.
                        </video>
                      )}
                      <a
                        className="mt-2 inline-flex items-center gap-1 text-xs font-medium text-primary underline"
                        href={exportDownloadUrl}
                        download="editron-captioned-video.mp4"
                      >
                        <Download className="size-3.5" />
                        Download MP4
                      </a>
                    </>
                  )}
                </div>
              )}

            </div>

            {/* Right: Tab-based Editor */}
            <div className="min-w-0 bg-background p-3 sm:p-6 lg:border-l lg:border-liquid-metal">
              <div className="flex items-center justify-center gap-3 rounded-full bg-zinc-900 p-1 mb-6 border border-zinc-800">
                {([
                  { id: "captions", label: "Captions", icon: TypeIcon },
                  { id: "style", label: "Templates", icon: Settings2 },
                ] as const).map((tab) => (
                  <button
                    key={tab.id}
                    onClick={() => setActiveTab(tab.id)}
                    aria-pressed={activeTab === tab.id}
                    className={cn(
                      "flex min-h-11 flex-1 items-center justify-center gap-2 rounded-full px-3 py-2 text-xs font-bold transition-colors sm:flex-none sm:px-6",
                      activeTab === tab.id
                        ? "bg-white text-black shadow-lg"
                        : "text-zinc-400 hover:text-white hover:bg-zinc-800"
                    )}
                  >
                    <tab.icon className="size-3.5" />
                    {tab.label}
                  </button>
                ))}
              </div>

              {activeTab === "captions" && (
                <div className="space-y-4">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <h4 className="text-xs font-semibold uppercase tracking-wide text-zinc-500">
                      Caption Segments ({segments.length})
                    </h4>
                    <div className="flex h-14 items-center gap-2 rounded-md border border-zinc-800 bg-zinc-950 px-3">
                      <span
                        id="broll-transitions-label"
                        className="text-xs font-medium text-zinc-300"
                      >
                        B-roll transitions
                      </span>
                      <span className="text-[10px] text-zinc-500">
                        {brollTransitionsEnabled ? "On" : "Off"}
                      </span>
                      <Switch
                        checked={brollTransitionsEnabled}
                        onCheckedChange={setBrollTransitionsEnabled}
                        aria-labelledby="broll-transitions-label"
                        disabled={isExportingVideo}
                        className="shrink-0 data-[state=checked]:bg-primary"
                      />
                    </div>
                  </div>
                  <ScrollArea className="editron-scroll h-[min(550px,60vh)] rounded-lg border border-zinc-800 bg-zinc-950">
                    <div className="flex flex-col gap-3 p-3">
                      {segments.length === 0 && (
                        <div className="p-6 text-center text-sm text-muted-foreground">
                          Upload a file and select Edit now to create captions. You can explore templates anytime.
                        </div>
                      )}
                      {segments.length > 0 && (
                        <p className="px-1 text-xs text-zinc-400">Hide captions without changing your video or audio.</p>
                      )}
                      {segments.map((seg, i) => {
                        const broll = brolls.find((clip) => brollBelongsToSegment(clip, seg)) ?? null;

                        return (
                          <SegmentCard
                            key={seg.id}
                            index={i}
                            segment={seg}
                            isActive={activeIdx === i}
                            onUpdate={updateSegment}
                            onToggleHidden={(id) => updateSegment(id, { hidden: !seg.hidden })}
                            onSeek={(time) => seekTo(time, true)}
                            broll={broll}
                            onAssignBroll={assignClip}
                            onRegenerateBroll={regenerateClip}
                            onRemoveBroll={removeClip}
                            onFetchAndAssignBroll={fetchAndAssignBroll}
                            onBrollActivityChange={(change) => setPendingBrollOperations((count) => count + change)}
                            suggestions={suggestions}
                          />
                        );
                      })}
                    </div>
                  </ScrollArea>
                </div>
              )}

              {activeTab === "style" && (
                <div className="rounded-xl border border-border bg-card p-4">
                  <div className="mb-3 border-t border-border pt-3">
                    <h4 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                      Global Style Settings
                    </h4>
                  </div>
                  <div
                    role="region"
                    aria-label="Global style controls"
                    tabIndex={0}
                    className="editron-scroll max-h-[min(550px,60vh)] overflow-y-auto overscroll-contain pr-2 focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary"
                  >
                    <StylePanel
                      style={style}
                      onChange={updateStyle}
                    />
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>

        {/* Below studio: file type hints */}
        <div className="mt-4 flex flex-wrap items-center justify-center gap-4 text-xs text-muted-foreground">
          <span className="inline-flex items-center gap-1.5">
            <FileVideo className="size-3.5 text-primary" /> Video: mp4, webm, mov, mkv
          </span>
          <span className="inline-flex items-center gap-1.5">
            <FileAudio className="size-3.5 text-primary" /> Audio: mp3, wav, m4a, ogg, aac
          </span>
          <span className="inline-flex items-center gap-1.5">
            <CheckCircle2 className="size-3.5 text-primary" /> 150MB max
          </span>
        </div>
      </div>
    </section>
  );
}
