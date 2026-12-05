"""Build cut plan from transcript + silences + optional LLM redundancy ranges."""
from __future__ import annotations

import json
import re
from dataclasses import dataclass, asdict
from pathlib import Path

from silence import snap


TRIM_PRESETS = {
    "off": {
        "pause_threshold": None,
        "pause_keep": None,
        "sentence_keep": None,
        "cut_fillers": False,
    },
    "natural": {
        "pause_threshold": 0.5,
        "pause_keep": 0.25,
        "sentence_keep": 0.4,
        "cut_fillers": True,
    },
    "tight": {
        "pause_threshold": 0.3,
        "pause_keep": 0.12,
        "sentence_keep": 0.2,
        "cut_fillers": True,
    },
}

FILLER_PATTERN = re.compile(r"^(um|uh|uhm|er|ah)[,.!?]?$", re.I)
WORD_PAD_BEFORE = 0.04
WORD_PAD_AFTER = 0.08


@dataclass
class Removal:
    kind: str        # "redundancy" | "filler" | "pause"
    start: float
    end: float
    note: str = ""


@dataclass
class CutPlan:
    source: str
    duration: float
    keep: list[tuple[float, float]]
    removed: list[Removal]

    def total_removed(self) -> float:
        return sum(r.end - r.start for r in self.removed)

    def write(self, path: Path):
        path.write_text(json.dumps({
            "source": self.source,
            "duration": self.duration,
            "keep": self.keep,
            "removed": [asdict(r) for r in self.removed],
        }, indent=2))


def build_plan(
    *,
    source: str,
    duration: float,
    words: list[dict],
    silences_coarse: list[tuple[float, float]],
    silences_fine: list[tuple[float, float]],
    language: str = "",
    preset: str = "natural",
    redundancy_ranges: list[tuple[float, float, str]] | None = None,
    protect_ranges: list[tuple[float, float]] | None = None,
    min_keep: float = 0.10,
) -> CutPlan:
    if preset not in TRIM_PRESETS:
        raise ValueError(f"Unsupported trim preset: {preset}")

    if preset == "off":
        return CutPlan(
            source=source,
            duration=duration,
            keep=[(0.0, duration)],
            removed=[],
        )

    config = TRIM_PRESETS[preset]
    protect_ranges = protect_ranges or []
    redundancy_ranges = redundancy_ranges or []

    def in_protected(s: float, e: float) -> bool:
        return any(s >= ps and e <= pe for ps, pe in protect_ranges)

    removals: list[Removal] = []

    for s, e, note in redundancy_ranges:
        if in_protected(s, e):
            continue
        removals.append(Removal(
            kind="redundancy",
            start=snap(s, silences_coarse, words=words),
            end=snap(e, silences_coarse, words=words),
            note=note,
        ))

    normalized_language = language.strip().lower().replace("_", "-")
    is_english = normalized_language == "english" or normalized_language == "en" or normalized_language.startswith("en-")
    if config["cut_fillers"] and is_english:
        for word in words:
            if not FILLER_PATTERN.match(word["word"]):
                continue

            start = word["startTime"] - WORD_PAD_BEFORE
            end = word["endTime"] + WORD_PAD_AFTER
            if in_protected(start, end):
                continue
            removals.append(Removal(
                kind="filler",
                start=start,
                end=end,
                note=word["word"],
            ))

    pause_threshold = config["pause_threshold"]
    pause_keep = config["pause_keep"]
    sentence_keep = config["sentence_keep"]

    def add_pause_removal(s: float, e: float, note_suffix: str = "") -> None:
        duration_s = e - s
        if duration_s <= pause_threshold:
            return

        previous_word = next(
            (word for word in reversed(words) if word["endTime"] <= s + 0.1),
            None,
        )
        is_sentence_end = previous_word is not None and any(
            char in previous_word["word"] for char in ".!?"
        )
        if is_sentence_end:
            removal_start = max(s, previous_word["endTime"] + sentence_keep)
            removal_end = e
        else:
            keep_s = min(pause_keep, duration_s)
            midpoint = (s + e) / 2
            removal_start = midpoint - (duration_s - keep_s) / 2
            removal_end = midpoint + (duration_s - keep_s) / 2
        removals.append(Removal(
            kind="pause",
            start=removal_start,
            end=removal_end,
            note=f"{duration_s:.2f}s{note_suffix}",
        ))

    for s, e in silences_fine:
        if not in_protected(s, e):
            add_pause_removal(s, e)

    for s, e in silences_coarse:
        if in_protected(s, e):
            add_pause_removal(s, e, " (protected)")

    for removal in removals:
        removal.start = max(0.0, min(removal.start, duration))
        removal.end = max(0.0, min(removal.end, duration))

        # Keep a word in the timeline when a removal edge lands inside it.
        while True:
            word = next(
                (
                    word for word in words
                    if word["startTime"] < removal.start < word["endTime"]
                ),
                None,
            )
            if word is None:
                break
            removal.start = min(duration, word["endTime"] + WORD_PAD_AFTER)

        while True:
            word = next(
                (
                    word for word in words
                    if word["startTime"] < removal.end < word["endTime"]
                ),
                None,
            )
            if word is None:
                break
            removal.end = max(0.0, word["startTime"] - WORD_PAD_BEFORE)

    removals = [removal for removal in removals if removal.end > removal.start]
    removals.sort(key=lambda removal: removal.start)
    merged: list[Removal] = []
    for removal in removals:
        if merged and removal.start <= merged[-1].end + 0.02:
            previous = merged[-1]
            previous.end = max(previous.end, removal.end)
            if removal.kind not in previous.kind:
                previous.kind = f"{previous.kind}+{removal.kind}"
        else:
            merged.append(removal)

    keep: list[tuple[float, float]] = []
    cursor = 0.0
    for removal in merged:
        if removal.start > cursor:
            keep.append((cursor, removal.start))
        cursor = max(cursor, removal.end)
    if cursor < duration:
        keep.append((cursor, duration))
    keep = [(start, end) for start, end in keep if end - start >= min_keep]

    return CutPlan(source=source, duration=duration, keep=keep, removed=merged)
