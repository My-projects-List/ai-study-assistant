"""Lightweight per-file generation timing store.

Records how long Phase 1 (7-tabs) and Phase 2 (extra sources) take for each
file, so the UI can show recent vs. overall averages per folder.

Storage: a single append-only JSONL log at cache/_metrics/timings.jsonl.
Each line: {"file": "AI/foo.pdf", "phase": "p1"|"p2", "secs": 83.4, "t": 171...}
"""
import json
import time
from pathlib import Path
from threading import Lock

BASE = Path(__file__).parent.parent
METRICS_DIR = BASE / "cache" / "_metrics"
TIMINGS_FILE = METRICS_DIR / "timings.jsonl"

MAX_LINES = 5000   # keep the log bounded; oldest entries fall off
RECENT_N = 10      # "recent average" window

_lock = Lock()


def record_timing(file_rel: str, phase: str, secs) -> None:
    """Append one timing sample. Silently ignores bad/zero durations."""
    if secs is None or secs <= 0 or phase not in ("p1", "p2"):
        return
    line = json.dumps({
        "file": file_rel,
        "phase": phase,
        "secs": round(float(secs), 2),
        "t": time.time(),
    })
    with _lock:
        METRICS_DIR.mkdir(parents=True, exist_ok=True)
        with TIMINGS_FILE.open("a") as f:
            f.write(line + "\n")
        _maybe_trim()


def _maybe_trim() -> None:
    try:
        lines = TIMINGS_FILE.read_text().splitlines()
    except FileNotFoundError:
        return
    if len(lines) > MAX_LINES:
        TIMINGS_FILE.write_text("\n".join(lines[-MAX_LINES:]) + "\n")


def _load() -> list:
    try:
        text = TIMINGS_FILE.read_text()
    except FileNotFoundError:
        return []
    out = []
    for ln in text.splitlines():
        ln = ln.strip()
        if not ln:
            continue
        try:
            out.append(json.loads(ln))
        except Exception:
            pass
    return out


def folder_timing_stats(folder_rel: str, recent_n: int = RECENT_N) -> dict:
    """Recent vs. overall averages (seconds) for files under folder_rel.

    folder_rel "" means the whole library. Entries are appended in time order,
    so the last `recent_n` samples for a phase are the most recent.
    """
    entries = _load()
    prefix = (folder_rel.rstrip("/") + "/") if folder_rel else ""

    def under(f: str) -> bool:
        return f.startswith(prefix) if prefix else True

    def stats(phase: str) -> dict:
        secs = [e["secs"] for e in entries
                if e.get("phase") == phase and under(e.get("file", ""))]
        if not secs:
            return {"count": 0, "overall_avg": None, "recent_avg": None}
        recent = secs[-recent_n:]
        return {
            "count": len(secs),
            "overall_avg": round(sum(secs) / len(secs), 1),
            "recent_avg": round(sum(recent) / len(recent), 1),
        }

    return {"p1": stats("p1"), "p2": stats("p2")}
