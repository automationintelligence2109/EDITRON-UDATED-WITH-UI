"""DeepFilterNet noise reduction for the Cut Engine."""

from __future__ import annotations

import os
import shutil
import subprocess
import time
from pathlib import Path


def denoise_audio(
    input_wav: Path,
    output_wav: Path,
    ffmpeg_bin: str | None = None,
) -> tuple[Path, bool, str]:
    """
    Clean a 48 kHz WAV with DeepFilterNet.

    The original WAV is copied unchanged as a fallback if DeepFilterNet is
    disabled, unavailable or fails.
    """
    input_wav = Path(input_wav)
    output_wav = Path(output_wav)
    output_wav.parent.mkdir(parents=True, exist_ok=True)

    enabled = os.environ.get("DEEPFILTER_ENABLED", "true").strip().lower()
    if enabled in {"0", "false", "no", "off"}:
        shutil.copyfile(input_wav, output_wav)
        return output_wav, False, "disabled"

    binary = os.environ.get("DEEPFILTER_BIN", "deep-filter")
    binary_path = shutil.which(binary) if not Path(binary).is_absolute() else binary
    if not binary_path or not Path(binary_path).exists():
        shutil.copyfile(input_wav, output_wav)
        return output_wav, False, "binary-not-found"

    clean_dir = output_wav.parent / "deepfilter"
    if clean_dir.exists():
        shutil.rmtree(clean_dir)
    clean_dir.mkdir(parents=True, exist_ok=True)
    started_at = time.time()
    try:
        denoise_timeout = min(
            max(int(os.environ.get("DEEPFILTER_TIMEOUT_SECONDS", "1200")), 60),
            50 * 60,
        )
    except ValueError:
        denoise_timeout = 20 * 60

    atten_lim = int(_env_float("DEEPFILTER_ATTEN_LIM", 100, 6, 100))

    try:
        result = subprocess.run(
            [
                binary_path,
                "-D",
                "-a",
                str(atten_lim),
                "-o",
                str(clean_dir),
                str(input_wav),
            ],
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
            timeout=denoise_timeout,
        )
    except (OSError, subprocess.TimeoutExpired) as error:
        shutil.copyfile(input_wav, output_wav)
        return output_wav, False, f"failed: {error}"

    if result.returncode != 0:
        detail = (result.stderr or result.stdout or "unknown error").strip()
        shutil.copyfile(input_wav, output_wav)
        return output_wav, False, f"failed: {detail[:500]}"

    candidates = [
        path
        for path in clean_dir.rglob("*")
        if path.is_file()
        and path.suffix.lower() == ".wav"
        and path.stat().st_mtime >= started_at - 1
    ]
    candidates.sort(
        key=lambda path: (
            path.stat().st_mtime,
            str(path),
        ),
        reverse=True,
    )

    if candidates:
        candidate = candidates[0]
        if candidate.stat().st_size <= 44:
            shutil.copyfile(input_wav, output_wav)
            return output_wav, False, "empty-output"
        if not _blend_and_level(input_wav, candidate, output_wav, ffmpeg_bin):
            shutil.copyfile(candidate, output_wav)
        return output_wav, True, "applied"

    shutil.copyfile(input_wav, output_wav)
    return output_wav, False, "output-not-found"


def _env_float(name: str, default: float, low: float, high: float) -> float:
    try:
        value = float(os.environ.get(name, default))
    except ValueError:
        return default
    return min(max(value, low), high)


def _enabled(name: str, default: str = "true") -> bool:
    return os.environ.get(name, default).strip().lower() not in {
        "0",
        "false",
        "no",
        "off",
    }


def _blend_and_level(
    original_wav: Path,
    cleaned_wav: Path,
    output_wav: Path,
    ffmpeg_bin: str | None,
) -> bool:
    """
    Enhance the cleaned voice (EQ, gentle compression, loudness leveling).

    The background is fully removed by default. DEEPFILTER_MIX can mix a share
    of the original back in if the result sounds too dry. Returns False when
    ffmpeg fails so the caller keeps the plain cleaned WAV.
    """
    mix = _env_float("DEEPFILTER_MIX", 0.0, 0.0, 0.6)
    enhance = _enabled("VOICE_ENHANCE")
    loudnorm = _enabled("LOUDNORM")
    if mix <= 0 and not enhance and not loudnorm:
        return False

    filters = []
    if enhance:
        filters += [
            "highpass=f=80",
            "equalizer=f=200:t=q:w=1:g=1.5",
            "equalizer=f=3500:t=q:w=1:g=2.5",
            "acompressor=threshold=-21dB:ratio=3:attack=10:release=150:makeup=3",
        ]
    if loudnorm:
        filters.append("loudnorm=I=-16:TP=-1.5:LRA=11")

    binary = ffmpeg_bin or os.environ.get("FFMPEG_PATH", "ffmpeg")
    if mix > 0:
        graph = (
            f"[0:a]volume={mix:.3f}[orig];[1:a]volume={1 - mix:.3f}[clean];"
            "[orig][clean]amix=inputs=2:duration=shortest:normalize=0[mixed]"
        )
        last = "[mixed]"
    else:
        graph = "[1:a]anull[mixed]"
        last = "[mixed]"
    if filters:
        graph += f";{last}{','.join(filters)}[out]"
        last = "[out]"
    try:
        result = subprocess.run(
            [
                binary,
                "-y",
                "-v",
                "error",
                "-i",
                str(original_wav),
                "-i",
                str(cleaned_wav),
                "-filter_complex",
                graph,
                "-map",
                last,
                "-ar",
                "48000",
                "-ac",
                "1",
                str(output_wav),
            ],
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
            timeout=600,
        )
    except (OSError, subprocess.TimeoutExpired):
        return False
    return (
        result.returncode == 0
        and output_wav.exists()
        and output_wav.stat().st_size > 44
    )
