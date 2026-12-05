import argparse
import math
import os
import json
import sys
import time
from pathlib import Path

# Add the project root to sys.path
project_root = os.path.abspath(
    os.path.join(os.path.dirname(__file__), "..", "..", "..", "..")
)

if project_root not in sys.path:
    sys.path.insert(0, project_root)

# Allow imports from this local Cut Engine folder
current_dir = os.path.dirname(os.path.abspath(__file__))

if current_dir not in sys.path:
    sys.path.insert(0, current_dir)

from audio import extract_wav_16k_mono, extract_wav_48k_mono, probe_duration
from denoise import denoise_audio
from silence import detect_silences
from plan import build_plan
from render import render
from deps import check_ffmpeg


def process_video(
    input_path: str,
    output_dir: str,
    trim_preset: str = "natural",
    language: str = "",
    words_path: str | None = None,
    speed: float = 1.0,
    brolls: list | None = None,
):
    """Run the Cut Engine and return timings for every internal stage."""

    started_at = time.perf_counter()
    timings = {}

    def mark(stage: str):
        elapsed_ms = (time.perf_counter() - started_at) * 1000
        timings[stage] = round(elapsed_ms)
        print(
            f"[CutEngine] {stage}: {elapsed_ms:.0f} ms",
            file=sys.stderr,
            flush=True,
        )

    try:
        # 0. Verify FFmpeg and FFprobe
        ffmpeg_bin, ffprobe_bin = check_ffmpeg()
        mark("ffmpeg check finished")

        # 1. Setup workspace
        stem, _ = os.path.splitext(os.path.basename(input_path))
        work_dir = os.path.join(output_dir, stem, ".work")
        os.makedirs(work_dir, exist_ok=True)
        audio_path = os.path.join(work_dir, "audio_16k.wav")
        audio_48k_path = os.path.join(work_dir, "audio_48k.wav")
        denoised_48k_path = os.path.join(work_dir, "audio_48k_denoised.wav")

        # 2. Extract audio with FFmpeg
        extract_wav_16k_mono(
            ffmpeg_bin,
            Path(input_path),
            Path(audio_path),
        )
        mark("audio extraction finished")

        extract_wav_48k_mono(
            ffmpeg_bin,
            Path(input_path),
            Path(audio_48k_path),
        )
        denoised_path, denoise_applied, denoise_status = denoise_audio(
            Path(audio_48k_path),
            Path(denoised_48k_path),
            ffmpeg_bin,
        )
        mark(
            f"deepfilternet finished ({denoise_status})"
        )

        duration = probe_duration(
            ffprobe_bin,
            Path(input_path),
        )
        mark(f"duration probe finished ({duration:.2f}s)")

        # 3. Use the cleaned 48 kHz WAV for silence detection and rendering.
        audio_for_detection = denoised_path

        # 4. Detect silence with FFmpeg
        silences_fine = detect_silences(
            audio_for_detection,
            ffmpeg_bin,
            noise_db=-40.0,
            min_dur=0.15,
        )
        mark(f"fine silence detection finished ({len(silences_fine)} silences)")

        silences_coarse = detect_silences(
            audio_for_detection,
            ffmpeg_bin,
            noise_db=-35.0,
            min_dur=0.25,
        )
        mark(f"coarse silence detection finished ({len(silences_coarse)} silences)")

        # 5. Load transcript words and build the cut plan
        words = []
        if words_path:
            with open(words_path, "r", encoding="utf-8") as words_file:
                raw_words = json.load(words_file)
            if not isinstance(raw_words, list):
                raise ValueError("Transcript words must be a JSON array.")
            for item in raw_words:
                if not isinstance(item, dict):
                    raise ValueError("Each transcript word must be an object.")
                word = item.get("word")
                start = item.get("start")
                end = item.get("end")
                if (
                    not isinstance(word, str)
                    or not word.strip()
                    or not isinstance(start, (int, float))
                    or not isinstance(end, (int, float))
                    or not math.isfinite(start)
                    or not math.isfinite(end)
                    or start < 0
                    or end < start
                ):
                    raise ValueError("Transcript words need a word, valid start, and valid end.")
                words.append({
                    "word": word,
                    "startTime": float(start),
                    "endTime": float(end),
                })

        cut_plan = build_plan(
            source=input_path,
            duration=duration,
            words=words,
            silences_coarse=silences_coarse,
            silences_fine=silences_fine,
            language=language,
            preset=trim_preset,
        )
        mark("cut plan finished")

        # 6. Render the tightened video
        output_video_path = os.path.join(
            output_dir,
            stem,
            f"{stem}_cut.mp4",
        )
        os.makedirs(os.path.dirname(output_video_path), exist_ok=True)

        render(
            ffmpeg=ffmpeg_bin,
            src=Path(input_path),
            dst=Path(output_video_path),
            keep=cut_plan.keep,
            speed=speed,
            audio_src=denoised_path,
            brolls=brolls,
        )
        mark("video render finished")

        return {
            "success": True,
            "output_path": output_video_path,
            "timings": timings,
            "cut_plan": {
                "source": cut_plan.source,
                "duration": cut_plan.duration,
                "keep": cut_plan.keep,
                "removed": [
                    {
                        "kind": removed.kind,
                        "start": removed.start,
                        "end": removed.end,
                        "note": removed.note,
                    }
                    for removed in cut_plan.removed
                ],
            },
            "original_duration": duration,
            "denoise": {
                "applied": denoise_applied,
                "status": denoise_status,
            },
        }

    except Exception as error:
        print(
            f"[CutEngine] failed: {error}",
            file=sys.stderr,
            flush=True,
        )
        return {
            "success": False,
            "error": str(error),
            "timings": timings,
        }


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("input_path")
    parser.add_argument("output_dir")
    parser.add_argument("brolls_json", nargs="?")
    parser.add_argument("--words", dest="words_path")
    parser.add_argument("--preset", choices=("off", "natural", "tight"), default="natural")
    parser.add_argument("--language", default="")
    args = parser.parse_args()
    brolls_data = None

    if args.brolls_json:
        try:
            brolls_data = json.loads(args.brolls_json)
        except Exception:
            brolls_data = None

    result = process_video(
        args.input_path,
        args.output_dir,
        trim_preset=args.preset,
        language=args.language,
        words_path=args.words_path,
        brolls=brolls_data,
    )

    print(json.dumps(result))
