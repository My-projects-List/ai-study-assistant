from fastapi import FastAPI, HTTPException, UploadFile, File, Form, Body
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import StreamingResponse, FileResponse
import asyncio
import json
import os
import signal
import shutil
import subprocess
import time
import uuid
from datetime import datetime, timedelta, timezone
from zoneinfo import ZoneInfo

_TZ = ZoneInfo("America/Chicago")

def _now_ct() -> datetime:
    """Current time in America/Chicago."""
    return datetime.now(_TZ)

def _ct(ts: str) -> datetime:
    """Parse an ISO timestamp and convert to America/Chicago."""
    return datetime.fromisoformat(ts).astimezone(_TZ)
from pathlib import Path
from typing import Optional
from pydantic import BaseModel

from pdf_processor import extract_text_from_pdf
from claude_generator import (
    generate_learning_content, generate_learning_content_streaming,
    find_claude, _run_claude, _call_claude,
    source_to_text, generate_more_flashcards, generate_more_quiz, ask_ai,
    ensure_quality_standards, get_quality_issues,
    _ORDERED_TABS,
)
from blog_generator import build_blog_prompt, build_linkedin_prompt  # kept for manual blog tab
import metrics

from contextlib import asynccontextmanager

@asynccontextmanager
async def _lifespan(app):
    # Purge Ask AI conversations older than 7 days
    _cutoff = datetime.now(timezone.utc).timestamp() - 7 * 86400
    for f in CACHE_DIR.rglob("*.json"):
        if f.name.startswith("_"):
            continue
        try:
            d = json.loads(f.read_text())
            if "conversation" in d:
                ts = d.get("conversation_updated_at", 0)
                if ts and ts < _cutoff:
                    d.pop("conversation", None)
                    d.pop("conversation_updated_at", None)
                    f.write_text(json.dumps(d))
        except Exception:
            pass

    # Mark any in-progress bulk jobs as interrupted on startup (handles dirty shutdown)
    for f in (BASE / "cache" / "_bulk_status").glob("*.json"):
        try:
            d = json.loads(f.read_text())
            if d.get("status") == "generating":
                d["status"] = "interrupted"
                f.write_text(json.dumps(d))
        except Exception:
            pass
    blog_dir = BASE / "cache" / "_bulk_blog_status"
    for f in blog_dir.glob("*.json") if blog_dir.exists() else []:
        try:
            d = json.loads(f.read_text())
            if d.get("status") == "generating":
                d["status"] = "interrupted"
                f.write_text(json.dumps(d))
        except Exception:
            pass
    yield
    # On shutdown, mark any still-generating jobs as interrupted
    for path, task in list(_bulk_generating.items()):
        task.cancel()
        try:
            s = _read_bulk_status(path)
            if s.get("status") == "generating":
                _write_bulk_status(path, "interrupted", s.get("done", 0), s.get("total", 0),
                                   s.get("failed", 0), s.get("log", []),
                                   cached_count=s.get("cached_count", 0))
        except Exception:
            pass
    for path, task in list(_bulk_blog_generating.items()):
        task.cancel()
        try:
            s = _read_bulk_blog_status(path)
            if s.get("status") == "generating":
                _write_bulk_blog_status(path, "interrupted", s.get("done", 0), s.get("total", 0),
                                        s.get("failed", 0), s.get("log", []))
        except Exception:
            pass

app = FastAPI(title="Study Bot API", lifespan=_lifespan)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],   # allows LAN mobile access
    allow_credentials=False,
    allow_methods=["*"],
    allow_headers=["*"],
)

BASE = Path(__file__).parent.parent
PDFS_DIR = BASE / "pdfs"
CACHE_DIR = BASE / "cache"
TRASH_DIR = BASE / "trash"
PDFS_DIR.mkdir(exist_ok=True)
CACHE_DIR.mkdir(exist_ok=True)
TRASH_DIR.mkdir(exist_ok=True)

ALLOWED_SUFFIXES = {".pdf", ".txt"}
TRASH_WARN_DAYS = 30    # Show deletion warning after this many days
TRASH_GRACE_DAYS = 14   # Grace period after warning before hard-delete
TRASH_HARD_DAYS = TRASH_WARN_DAYS + TRASH_GRACE_DAYS  # 44 days absolute max


# ── Trash helpers ─────────────────────────────────────────────────────────────

def _trash_meta(trash_id: str) -> Path:
    return TRASH_DIR / f"{trash_id}.meta.json"

def _trash_content(trash_id: str) -> Path:
    return TRASH_DIR / trash_id

def _count_files(path: Path) -> int:
    if path.is_file():
        return 1
    return sum(1 for _ in path.rglob("*") if _.is_file())

def _save_meta(meta: dict) -> None:
    _trash_meta(meta["id"]).write_text(json.dumps(meta))

def _cleanup_expired_trash() -> None:
    now = datetime.now(timezone.utc)
    for meta_file in TRASH_DIR.glob("*.meta.json"):
        try:
            meta = json.loads(meta_file.read_text())
            hard_deadline = datetime.fromisoformat(meta["hard_expires_at"])
            notif_state = meta.get("notification_state", "none")
            # Delete if hard deadline passed OR user confirmed deletion
            should_delete = hard_deadline < now or notif_state == "confirmed"
            if should_delete:
                item = _trash_content(meta["id"])
                if item.exists():
                    shutil.rmtree(item) if item.is_dir() else item.unlink()
                cache_file = meta.get("cache_file")
                if cache_file and (TRASH_DIR / cache_file).exists():
                    (TRASH_DIR / cache_file).unlink()
                meta_file.unlink()
        except Exception:
            pass

def _move_to_trash(rel_path: str, is_dir: bool) -> str:
    """Move a pdfs/ item (and its cache) into TRASH_DIR. Returns the trash_id."""
    _cleanup_expired_trash()
    trash_id = str(uuid.uuid4())
    src = safe_join(PDFS_DIR, rel_path)

    # Move content
    dest = _trash_content(trash_id)
    if is_dir:
        shutil.copytree(src, dest)
        shutil.rmtree(src)
    else:
        src.rename(dest)

    # Move cache (file only — for folders we skip for simplicity)
    cache_file = None
    if not is_dir:
        cp = cache_path_for(rel_path)
        if cp.exists():
            cache_file = f"{trash_id}.cache.json"
            cp.rename(TRASH_DIR / cache_file)

    now = datetime.now(timezone.utc)
    file_count = _count_files(dest)
    meta = {
        "id": trash_id,
        "name": Path(rel_path).name,
        "original_path": rel_path,
        "item_type": "folder" if is_dir else "file",
        "cache_file": cache_file,
        "file_count": file_count,
        "deleted_at": now.isoformat(),
        "warn_at": (now + timedelta(days=TRASH_WARN_DAYS)).isoformat(),
        "hard_expires_at": (now + timedelta(days=TRASH_HARD_DAYS)).isoformat(),
        # notification_state: "none" | "warned" | "dismissed" | "confirmed"
        "notification_state": "none",
        "last_notified_at": None,
    }
    _save_meta(meta)
    return trash_id


def safe_join(base: Path, rel: str) -> Path:
    """Resolve a relative path under base, rejecting traversal attempts."""
    target = (base / rel).resolve()
    if not str(target).startswith(str(base.resolve())):
        raise HTTPException(400, "Invalid path")
    return target


def cache_path_for(rel: str) -> Path:
    """pdfs/AI/Foo.pdf  →  cache/AI/Foo.json"""
    p = Path(rel)
    return CACHE_DIR / p.with_suffix(".json")


def _has_phase1_cache_by_rel(rel: str) -> bool:
    """True when cache exists and all 7 top-level tabs are present and non-empty."""
    cp = cache_path_for(rel)
    if not cp.exists():
        return False
    try:
        data = json.loads(cp.read_text())
    except Exception:
        return False
    return _has_phase1_tabs(data)



def _folder_has_files(path: Path) -> bool:
    """Return True if the folder contains at least one allowed file anywhere in its subtree."""
    for p in path.rglob("*"):
        if p.is_file() and not p.name.startswith(".") and p.suffix.lower() in ALLOWED_SUFFIXES:
            return True
    return False


def _list_shallow(base: Path, current: Path) -> list:
    """Return immediate children only — no recursion, no deep cache checks.
    Folders with no files anywhere in their subtree are omitted."""
    items = []
    try:
        entries = sorted(current.iterdir(), key=lambda p: (p.is_file(), p.name.lower()))
    except PermissionError:
        return items

    for p in entries:
        if p.name.startswith("."):
            continue
        rel = str(p.relative_to(base))

        if p.is_dir():
            if _folder_has_files(p):
                items.append({"type": "folder", "name": p.name, "path": rel})
        elif p.suffix.lower() in ALLOWED_SUFFIXES:
            items.append({
                "type": "pdf" if p.suffix.lower() == ".pdf" else "text",
                "name": p.stem,
                "path": rel,
                "cached": _has_phase1_cache_by_rel(rel),
            })

    return items


# ── Health ──────────────────────────────────────────────────────────────────

@app.get("/api/health")
async def health():
    try:
        cli = find_claude()
        proc = subprocess.run(
            [cli, "--version"],
            capture_output=True, text=True, timeout=5,
        )
        if proc.returncode == 0:
            return {"status": "connected", "cli": cli}
        return {"status": "error", "detail": proc.stderr[:200]}
    except Exception as e:
        return {"status": "error", "detail": str(e)}


# ── Tree ─────────────────────────────────────────────────────────────────────

@app.get("/api/tree")
async def get_tree():
    """Shallow root-level items only."""
    return _list_shallow(PDFS_DIR, PDFS_DIR)


@app.get("/api/children/{folder_path:path}")
async def get_children(folder_path: str):
    """Lazy-load direct children of a folder."""
    target = safe_join(PDFS_DIR, folder_path)
    if not target.is_dir():
        raise HTTPException(404, "Folder not found")
    return _list_shallow(PDFS_DIR, target)


@app.get("/api/search")
async def search_files(q: str = ""):
    """Full-text search across all file/folder names. Returns flat list of matches."""
    q = q.strip()
    if not q or len(q) < 2:
        return []
    needle = q.lower()
    results = []
    for p in sorted(PDFS_DIR.rglob("*")):
        if p.name.startswith("."):
            continue
        if p.is_file() and p.suffix.lower() not in ALLOWED_SUFFIXES:
            continue
        name = p.stem if p.is_file() else p.name
        if needle in name.lower():
            rel = str(p.relative_to(PDFS_DIR))
            parent = str(p.parent.relative_to(PDFS_DIR)) if p.parent != PDFS_DIR else ""
            results.append({
                "type": "folder" if p.is_dir() else ("pdf" if p.suffix.lower() == ".pdf" else "text"),
                "name": name,
                "path": rel,
                "parent": parent,
                "cached": _has_phase1_cache_by_rel(rel) if p.is_file() else None,
            })
        if len(results) >= 100:
            break
    return results


def _build_library_node(p: Path) -> dict:
    """Recursively build a folder node with aggregate file counts.
    Children are sub-folders only; files are counted but not listed."""
    children = []
    total = cached = 0
    try:
        entries = sorted(p.iterdir(), key=lambda e: e.name.lower())
    except PermissionError:
        entries = []
    for entry in entries:
        if entry.name.startswith("."):
            continue
        if entry.is_dir() and _folder_has_files(entry):
            child = _build_library_node(entry)
            children.append(child)
            total += child["total"]
            cached += child["cached"]
        elif entry.is_file() and entry.suffix.lower() in ALLOWED_SUFFIXES:
            total += 1
            rel = str(entry.relative_to(PDFS_DIR))
            if _has_phase1_cache_by_rel(rel):
                cached += 1
    return {
        "name": p.name,
        "path": str(p.relative_to(PDFS_DIR)),
        "total": total,
        "cached": cached,
        "children": children,
    }


@app.get("/api/library-overview")
async def library_overview():
    """Recursive folder tree with aggregate file counts; duplicate names flagged."""
    from collections import Counter
    roots = []
    for p in sorted(PDFS_DIR.iterdir(), key=lambda e: e.name.lower()):
        if p.name.startswith(".") or not p.is_dir():
            continue
        if not _folder_has_files(p):
            continue
        roots.append(_build_library_node(p))

    # Collect all folder names across the whole tree to flag duplicates
    def _collect_names(nodes: list, acc: list):
        for n in nodes:
            acc.append(n["name"].lower().strip())
            _collect_names(n["children"], acc)
    all_names: list = []
    _collect_names(roots, all_names)
    dup_names = {name for name, cnt in Counter(all_names).items() if cnt > 1}

    def _mark_dups(nodes: list):
        for n in nodes:
            n["duplicate"] = n["name"].lower().strip() in dup_names
            _mark_dups(n["children"])
    _mark_dups(roots)
    return roots


@app.get("/api/folder-status/{folder_path:path}")
async def get_folder_status(folder_path: str):
    """Lightweight status for a folder: cached/total counts + active bulk info."""
    target = safe_join(PDFS_DIR, folder_path)
    if not target.is_dir():
        raise HTTPException(404, "Folder not found")
    total = cached = 0
    for p in target.rglob("*"):
        if p.suffix.lower() in ALLOWED_SUFFIXES:
            total += 1
            if _has_phase1_cache_by_rel(str(p.relative_to(PDFS_DIR))):
                cached += 1
    bulk = _read_bulk_status(folder_path)
    is_generating = folder_path in _bulk_generating
    disk_status = bulk.get("status", "idle")
    # Stale "generating" on disk = backend restarted mid-job → interrupted
    if disk_status == "generating" and not is_generating:
        disk_status = "interrupted"
    return {
        "total": total,
        "cached": cached,
        "generating": is_generating,
        "bulk_phase": bulk.get("phase", 0),
        "bulk_phase_label": bulk.get("phase_label", ""),
        "bulk_done": bulk.get("done", 0),
        "bulk_total": bulk.get("total", 0),
        "bulk_failed": bulk.get("failed", 0),
        "bulk_status": "generating" if is_generating else disk_status,
        "bulk_avg_secs": bulk.get("avg_secs"),
        "bulk_eta_secs": bulk.get("eta_secs"),
        "bulk_cached_count": bulk.get("cached_count", cached),
        "metrics": metrics.folder_timing_stats(folder_path),
    }


@app.get("/api/folders")
async def list_all_folders():
    """All folder paths recursively — used by the move picker."""
    folders: list[str] = []
    def walk(p: Path) -> None:
        for child in sorted(p.iterdir()):
            if child.is_dir() and not child.name.startswith("."):
                folders.append(str(child.relative_to(PDFS_DIR)))
                walk(child)
    walk(PDFS_DIR)
    return folders


# ── Content generation — decoupled from HTTP request lifecycle ───────────────

# Tracks in-progress generation tasks so they survive client disconnects
_generating: dict[str, asyncio.Task] = {}
# Stores error message for failed generations so clients can surface them
_failed: dict[str, str] = {}

# ── Bulk source generation ────────────────────────────────────────────────────

_EXTRA_SOURCES = ['memory_palace', 'visual_map', 'story', 'mnemonics', 'cheat_sheet']
_bulk_generating: dict[str, asyncio.Task] = {}
_bulk_stop_requested: set[str] = set()
# Tracks which file is actively being generated (for progress display)
_current_generating: dict[str, float] = {}  # rel_path → start_monotonic
BULK_CONCURRENCY = 1
BULK_STATUS_DIR = BASE / "cache" / "_bulk_status"


def _bulk_status_file(folder_rel: str) -> Path:
    safe = folder_rel.replace('/', '__').replace(' ', '_')
    return BULK_STATUS_DIR / f"{safe}.json"


def _read_bulk_status(folder_rel: str) -> dict:
    f = _bulk_status_file(folder_rel)
    if f.exists():
        try:
            return json.loads(f.read_text())
        except Exception:
            pass
    return {'status': 'idle', 'done': 0, 'total': 0, 'failed': 0, 'log': []}


def _write_bulk_status(folder_rel: str, status: str, done: int, total: int, failed: int, log: list,
                        phase: int = 0, phase_label: str = '',
                        current_batch: list = [], recent_done: list = [], pending_names: list = [],
                        avg_secs=None, eta_secs=None, cached_count: int = 0) -> None:
    BULK_STATUS_DIR.mkdir(parents=True, exist_ok=True)
    # Include elapsed time for any file currently being generated so SSE payload
    # changes every write and the heartbeat interval check catches it.
    elapsed_secs: Optional[float] = None
    if _current_generating:
        start = next(iter(_current_generating.values()))
        elapsed_secs = round(time.monotonic() - start, 1)
    _bulk_status_file(folder_rel).write_text(json.dumps({
        'status': status, 'done': done, 'total': total, 'failed': failed,
        'cached_count': cached_count,  # files with 7-tab cache (may or may not have all sources)
        'phase': phase, 'phase_label': phase_label,
        'current_batch': current_batch,
        'recent_done': recent_done[-5:],
        'pending_names': pending_names[:5],
        'log': log[-200:],
        'avg_secs': round(avg_secs, 1) if avg_secs is not None else None,
        'eta_secs': round(eta_secs) if eta_secs is not None else None,
        'elapsed_secs': elapsed_secs,
    }))


def _file_is_complete(fp: Path) -> bool:
    """True only if Phase 1 is complete and all Phase 2 sources are complete."""
    cp = cache_path_for(str(fp.relative_to(PDFS_DIR)))
    if not cp.exists():
        return False
    try:
        cached = json.loads(cp.read_text())
    except Exception:
        return False
    if not _has_phase1_tabs(cached):
        return False
    fc = cached.get('flashcards_sources', {})
    q = cached.get('quiz_sources', {})
    return all(len(fc.get(s, [])) >= 12 and len(q.get(s, [])) >= 12 for s in _EXTRA_SOURCES)


def _has_phase1_tabs(cached: dict) -> bool:
    """Phase 1 is complete when all top-level tabs are present and non-empty."""
    if not isinstance(cached, dict):
        return False
    for tab in _ORDERED_TABS:
        val = cached.get(tab)
        if val is None:
            return False
        if isinstance(val, list) and len(val) == 0:
            return False
        if isinstance(val, dict) and len(val) == 0:
            return False
    return True


def _has_phase1_cache(fp: Path) -> bool:
    cp = cache_path_for(str(fp.relative_to(PDFS_DIR)))
    if not cp.exists():
        return False
    try:
        cached = json.loads(cp.read_text())
    except Exception:
        return False
    return _has_phase1_tabs(cached)


async def _generate_7tabs(fp: Path, log: list, force_refresh: bool = False) -> bool:
    """Phase 1: ensure (or refresh) all 7 tabs. Returns True on success."""
    rel = str(fp.relative_to(PDFS_DIR))
    cp = cache_path_for(rel)
    existing = {}
    if cp.exists():
        try:
            existing = json.loads(cp.read_text())
        except Exception:
            existing = {}
        if _has_phase1_tabs(existing):
            if not force_refresh:
                print(f"[bulk] SKIP 7-tabs (already complete): {rel}")
                return True
            print(f"[bulk] REFRESH 7-tabs (force): {rel}")
        else:
            print(f"[bulk] REPAIR 7-tabs (partial cache): {rel}")
    print(f"[bulk] START 7-tabs: {rel}")
    try:
        original_text = (
            extract_text_from_pdf(str(fp)) if fp.suffix.lower() == '.pdf'
            else fp.read_text(encoding='utf-8', errors='replace')
        )
        # Write an in-progress marker so bulk SSE stream has fresh data to push
        _current_generating[rel] = time.monotonic()
        content = await generate_learning_content(original_text, fp.stem)
        _current_generating.pop(rel, None)
        cp.parent.mkdir(parents=True, exist_ok=True)
        # Preserve any phase-2 source expansions while refreshing top-level 7 tabs.
        merged = existing.copy() if isinstance(existing, dict) else {}
        merged.update(content)
        cp.write_text(json.dumps(merged, indent=2))
        log.append(f"OK  7-tabs: {rel}")
        print(f"[bulk] DONE  7-tabs: {rel}")
        return True
    except asyncio.CancelledError:
        print(f"[bulk] CANCEL during 7-tabs: {rel}")
        _current_generating.pop(rel, None)
        raise
    except Exception as e:
        _current_generating.pop(rel, None)
        msg = f"ERR 7-tabs: {rel} — {str(e)[:200]}"
        log.append(msg)
        print(f"[bulk] {msg}")
        # Auth errors affect every subsequent file — abort the whole bulk run.
        if "not logged in" in str(e).lower() or "run 'claude login'" in str(e).lower():
            raise
        return False


async def _generate_extra_sources(fp: Path, log: list) -> bool:
    """Phase 2: generate all 5 extra sources (fc + quiz each). Returns True if fully complete."""
    rel = str(fp.relative_to(PDFS_DIR))
    cp = cache_path_for(rel)
    if not cp.exists():
        log.append(f"SKIP extra (no 7-tabs cache): {rel}")
        print(f"[bulk] SKIP extra sources (no 7-tabs cache): {rel}")
        return False
    try:
        cached = json.loads(cp.read_text())
    except Exception:
        return False
    original_text = (
        extract_text_from_pdf(str(fp)) if fp.suffix.lower() == '.pdf'
        else fp.read_text(encoding='utf-8', errors='replace')
    )
    print(f"[bulk] START extra sources: {rel}")
    for source in _EXTRA_SOURCES:
        # Let stop/cancel interrupt between source units even if one note is large.
        await asyncio.sleep(0)
        source_text, _ = source_to_text(source, cached, original_text)
        try:
            existing_fc = cached.get('flashcards_sources', {}).get(source, [])
            if len(existing_fc) < 12:
                missing_fc = 12 - len(existing_fc)
                print(f"[bulk]   fc/{source}: {rel} (have {len(existing_fc)}, generating {missing_fc} more)")
                new_cards = await generate_more_flashcards(
                    source_text,
                    source,
                    fp.stem,
                    [c['front'] for c in existing_fc],
                    missing_fc,
                )
                cached.setdefault('flashcards_sources', {})[source] = (existing_fc + new_cards)[:12]
                cp.write_text(json.dumps(cached, indent=2))
                print(
                    f"[bulk]   fc/{source}: {rel} → +{len(new_cards)} cards "
                    f"(total {len(cached['flashcards_sources'][source])})"
                )
            else:
                print(f"[bulk]   fc/{source}: {rel} — already have {len(existing_fc)}, skipping")
        except asyncio.CancelledError:
            print(f"[bulk] CANCEL during fc/{source}: {rel}")
            raise
        except Exception as e:
            msg = f"ERR fc/{source}: {rel} — {str(e)[:120]}"
            log.append(msg)
            print(f"[bulk]   {msg}")
        try:
            existing_q = cached.get('quiz_sources', {}).get(source, [])
            if len(existing_q) < 12:
                missing_q = 12 - len(existing_q)
                print(f"[bulk]   quiz/{source}: {rel} (have {len(existing_q)}, generating {missing_q} more)")
                new_qs = await generate_more_quiz(
                    source_text,
                    source,
                    fp.stem,
                    [q['question'] for q in existing_q],
                    missing_q,
                )
                cached.setdefault('quiz_sources', {})[source] = (existing_q + new_qs)[:12]
                cp.write_text(json.dumps(cached, indent=2))
                print(
                    f"[bulk]   quiz/{source}: {rel} → +{len(new_qs)} questions "
                    f"(total {len(cached['quiz_sources'][source])})"
                )
            else:
                print(f"[bulk]   quiz/{source}: {rel} — already have {len(existing_q)}, skipping")
        except asyncio.CancelledError:
            print(f"[bulk] CANCEL during quiz/{source}: {rel}")
            raise
        except Exception as e:
            msg = f"ERR quiz/{source}: {rel} — {str(e)[:120]}"
            log.append(msg)
            print(f"[bulk]   {msg}")

    complete = _file_is_complete(fp)
    status_word = 'DONE' if complete else 'PARTIAL'
    log.append(f"{status_word}: {rel}")
    print(f"[bulk] {status_word} extra sources: {rel}")
    return complete


async def _bulk_generate_folder(folder_rel: str) -> None:
    """Strict three-phase bulk flow:
    1) finish all Phase 1 (7-tabs missing) across folder,
    2) then run Phase 2 (sources) for remaining incomplete files,
    3) then run Phase 3 quality repair.
    """
    folder = safe_join(PDFS_DIR, folder_rel)
    all_files = [fp for fp in sorted(folder.rglob('*')) if fp.suffix.lower() in ALLOWED_SUFFIXES]
    total = len(all_files)

    # Classify files upfront so we can report both metrics
    # cached_count = files with complete 7-tab cache (may still need extra sources)
    # done_count   = files that are TRULY complete (7-tabs + all sources)
    def _has_cache(fp: Path) -> bool:
        return _has_phase1_cache(fp)

    done_count = sum(1 for fp in all_files if _file_is_complete(fp))
    cached_count = sum(1 for fp in all_files if _has_cache(fp))
    phase1_queue = [fp for fp in all_files if not _has_cache(fp)]
    failed_files: set = set()
    recent_done: list = []
    file_times: list = []     # wall-clock seconds per fully-completed note
    current_phase = 0
    current_phase_label = ''
    log: list = [
        f"START: {total} files — {done_count} fully done, {cached_count} have all 7-tabs, "
        f"{len(phase1_queue)} need Phase 1 (missing tabs or no cache)"
    ]
    print(
        f"[bulk] === START folder: {folder_rel} — {total} files, {done_count} fully done, "
        f"{cached_count} complete 7-tabs, {len(phase1_queue)} need Phase 1 ==="
    )

    def _name(fp: Path) -> str:
        return fp.stem

    def _avg_eta(times: list, remaining: int):
        if not times:
            return None, None
        avg = sum(times) / len(times)
        return avg, avg * max(remaining, 0)

    _write_bulk_status(folder_rel, 'generating', done_count, total, 0, log,
                       pending_names=[_name(f) for f in phase1_queue[:5]],
                       cached_count=cached_count)

    # Background ticker: re-writes status every 10 s so SSE heartbeat has a changing payload
    # to push to the browser even when Ollama/Claude is silently busy.
    ticker_stop = asyncio.Event()
    async def _status_ticker():
        while not ticker_stop.is_set():
            try:
                await asyncio.wait_for(asyncio.shield(asyncio.ensure_future(ticker_stop.wait())), timeout=10)
            except asyncio.TimeoutError:
                pass
            if not ticker_stop.is_set():
                _write_bulk_status(
                    folder_rel, 'generating', done_count, total, len(failed_files), log,
                    phase=current_phase, phase_label=current_phase_label,
                    cached_count=cached_count,
                )
    ticker_task = asyncio.create_task(_status_ticker())

    try:
        # ── Pass 1: ensure Phase 1 for all files first ──────────────────────────
        for idx, fp in enumerate(phase1_queue):
            if folder_rel in _bulk_stop_requested:
                raise asyncio.CancelledError()

            if _has_cache(fp):
                continue

            name = _name(fp)
            remaining_after = len(phase1_queue) - idx - 1
            avg, eta = _avg_eta(file_times, remaining_after)
            pending_next = [_name(f) for f in phase1_queue[idx + 1:idx + 6]]

            t_file = time.monotonic()
            print(f"[bulk] [P1 {idx+1}/{len(phase1_queue)}] START: {name} at {_now_ct().strftime('%H:%M:%S CT')}" +
                  (f" | avg {avg/60:.1f}m/note, ~{eta/60:.0f}m left" if avg else ""))

            current_phase, current_phase_label = 1, '7-tabs'
            _write_bulk_status(folder_rel, 'generating', done_count, total, len(failed_files), log,
                               phase=1, phase_label='7-tabs',
                               current_batch=[name], recent_done=recent_done,
                               pending_names=pending_next, avg_secs=avg, eta_secs=eta,
                               cached_count=cached_count)
            try:
                ok = await _generate_7tabs(fp, log, force_refresh=False)
            except (asyncio.CancelledError, Exception) as e:
                elapsed = time.monotonic() - t_file
                if isinstance(e, asyncio.CancelledError):
                    raise
                # Auth error re-raised by _generate_7tabs — abort and shut down the server.
                err_msg = f"Bulk aborted: {str(e)[:300]}"
                log.append(err_msg)
                print(f"[bulk] ABORT: {err_msg}")
                print("[bulk] Sending SIGTERM — rerun 'claude login' then restart the server.")
                _write_bulk_status(folder_rel, 'failed', done_count, total, len(failed_files) + 1, log,
                                   phase=1, phase_label='7-tabs', cached_count=cached_count)
                os.kill(os.getpid(), signal.SIGTERM)
                return

            elapsed = time.monotonic() - t_file
            if ok:
                cached_count += 1
                metrics.record_timing(str(fp.relative_to(PDFS_DIR)), 'p1', elapsed)
                print(f"[bulk] [P1 {idx+1}/{len(phase1_queue)}] DONE: {name} in {elapsed:.0f}s at {_now_ct().strftime('%H:%M:%S CT')}")
            else:
                failed_files.add(fp)
                log.append(f"SKIP sources (7-tabs failed): {fp.relative_to(PDFS_DIR)}")
                print(f"[bulk] [P1 {idx+1}/{len(phase1_queue)}] FAILED 7-tabs: {name} in {elapsed:.0f}s")

            _write_bulk_status(folder_rel, 'generating', done_count, total, len(failed_files), log,
                               phase=1, phase_label='7-tabs',
                               recent_done=recent_done, pending_names=pending_next,
                               avg_secs=avg, eta_secs=eta, cached_count=cached_count)

        # ── Pass 2: sources only after Phase 1 sweep is complete ─────────────────
        phase2_queue = [fp for fp in all_files if _has_cache(fp) and not _file_is_complete(fp)]
        log.append(f"Phase 2: {len(phase2_queue)} files need extra sources")
        _write_bulk_status(folder_rel, 'generating', done_count, total, len(failed_files), log,
                           phase=2, phase_label='sources',
                           pending_names=[_name(f) for f in phase2_queue[:5]],
                           cached_count=cached_count)

        for idx, fp in enumerate(phase2_queue):
            if folder_rel in _bulk_stop_requested:
                raise asyncio.CancelledError()

            if _file_is_complete(fp):
                continue

            name = _name(fp)
            remaining_after = len(phase2_queue) - idx - 1
            avg, eta = _avg_eta(file_times, remaining_after)
            pending_next = [_name(f) for f in phase2_queue[idx + 1:idx + 6]]

            t_file = time.monotonic()
            print(f"[bulk] [P2 {idx+1}/{len(phase2_queue)}] START: {name} at {_now_ct().strftime('%H:%M:%S CT')}" +
                  (f" | avg {avg/60:.1f}m/note, ~{eta/60:.0f}m left" if avg else ""))

            current_phase, current_phase_label = 2, 'sources'
            _write_bulk_status(folder_rel, 'generating', done_count, total, len(failed_files), log,
                               phase=2, phase_label='sources',
                               current_batch=[name], recent_done=recent_done,
                               pending_names=pending_next, avg_secs=avg, eta_secs=eta,
                               cached_count=cached_count)
            ok = await _generate_extra_sources(fp, log)

            elapsed = time.monotonic() - t_file
            if ok:
                done_count += 1
                recent_done.append(name)
                file_times.append(elapsed)
                metrics.record_timing(str(fp.relative_to(PDFS_DIR)), 'p2', elapsed)
                avg, eta = _avg_eta(file_times, remaining_after)
                print(f"[bulk] [P2 {idx+1}/{len(phase2_queue)}] DONE: {name} in {elapsed:.0f}s at {_now_ct().strftime('%H:%M:%S CT')}" +
                      (f" | running avg {avg/60:.1f}m/note" if avg else ""))
            else:
                failed_files.add(fp)
                print(f"[bulk] [P2 {idx+1}/{len(phase2_queue)}] PARTIAL/FAILED sources: {name} in {elapsed:.0f}s")

            _write_bulk_status(folder_rel, 'generating', done_count, total, len(failed_files), log,
                               phase=2, phase_label='sources',
                               recent_done=recent_done, pending_names=pending_next,
                               avg_secs=avg, eta_secs=eta, cached_count=cached_count)

        # ── Pass 3: repair quality only after Phase 2 sweep is complete ──────────
        phase3_queue = [fp for fp in all_files if _has_cache(fp)]
        repaired_count = 0
        log.append(f"Phase 3: quality repair scan over {len(phase3_queue)} notes")
        _write_bulk_status(folder_rel, 'generating', done_count, total, len(failed_files), log,
                           phase=3, phase_label='repair',
                           pending_names=[_name(f) for f in phase3_queue[:5]],
                           cached_count=cached_count)

        for idx, fp in enumerate(phase3_queue):
            if folder_rel in _bulk_stop_requested:
                raise asyncio.CancelledError()

            rel = str(fp.relative_to(PDFS_DIR))
            cp = cache_path_for(rel)
            if not cp.exists():
                continue

            name = _name(fp)
            pending_next = [_name(f) for f in phase3_queue[idx + 1:idx + 6]]

            current_phase, current_phase_label = 3, 'repair'
            _write_bulk_status(folder_rel, 'generating', done_count, total, len(failed_files), log,
                               phase=3, phase_label='repair',
                               current_batch=[name], recent_done=recent_done,
                               pending_names=pending_next, cached_count=cached_count)

            try:
                cached = json.loads(cp.read_text())
            except Exception:
                failed_files.add(fp)
                log.append(f"ERR repair read: {rel}")
                continue

            issues = get_quality_issues(cached)
            if not issues:
                continue

            print(f"[bulk] [P3 {idx+1}/{len(phase3_queue)}] REPAIR: {name} — {len(issues)} issues")
            try:
                repaired = await ensure_quality_standards(cached, fp.stem)
                merged = cached.copy() if isinstance(cached, dict) else {}
                if isinstance(repaired, dict):
                    merged.update(repaired)
                cp.write_text(json.dumps(merged, indent=2))
                repaired_count += 1
                log.append(f"OK  repair: {rel}")
            except asyncio.CancelledError:
                raise
            except Exception as e:
                failed_files.add(fp)
                log.append(f"ERR repair: {rel} — {str(e)[:160]}")

        final_status = 'done' if not failed_files else 'done_with_errors'
        log.append(f"FINISHED: {done_count}/{total} complete, repaired {repaired_count}, {len(failed_files)} failed")
        print(
            f"[bulk] === FINISHED folder: {folder_rel} — {done_count}/{total} complete, "
            f"repaired {repaired_count}, {len(failed_files)} failed ==="
        )
        _write_bulk_status(folder_rel, final_status, done_count, total, len(failed_files), log,
                           recent_done=recent_done, cached_count=cached_count)

    except asyncio.CancelledError:
        log.append('CANCELLED by user')
        print(f"[bulk] === CANCELLED: {folder_rel} — {done_count}/{total} done before cancel ===")
        _write_bulk_status(folder_rel, 'cancelled', done_count, total, len(failed_files), log,
                           phase=current_phase, phase_label=current_phase_label,
                           recent_done=recent_done, cached_count=cached_count)
        raise

    finally:
        ticker_stop.set()
        ticker_task.cancel()
        _bulk_generating.pop(folder_rel, None)
        _bulk_stop_requested.discard(folder_rel)


@app.post('/api/bulk-sources/{folder_path:path}')
async def start_bulk_sources(folder_path: str):
    if folder_path in _bulk_generating:
        print(f"[bulk] Already running: {folder_path}")
        return _read_bulk_status(folder_path)
    print(f"[bulk] POST /api/bulk-sources/{folder_path} — starting task at {_now_ct().strftime('%H:%M:%S CT')}")
    _bulk_stop_requested.discard(folder_path)
    # Always re-run — re-checks actual cache state and only works on incomplete files
    task = asyncio.create_task(_bulk_generate_folder(folder_path))
    _bulk_generating[folder_path] = task
    return {'status': 'started', 'done': 0, 'total': 0, 'failed': 0}


@app.delete('/api/bulk-sources/{folder_path:path}')
async def stop_bulk_sources(folder_path: str):
    """Cancel an in-progress bulk generation job."""
    task = _bulk_generating.get(folder_path)
    if not task:
        return {'status': 'not_running'}
    _bulk_stop_requested.add(folder_path)
    task.cancel()
    # _bulk_generating.pop is handled inside _bulk_generate_folder's finally block
    print(f"[bulk] STOP requested: {folder_path}")
    return {'status': 'cancelling'}


@app.get('/api/bulk-sources/{folder_path:path}')
async def get_bulk_status(folder_path: str):
    return _read_bulk_status(folder_path)


@app.get('/api/bulk-log/{folder_path:path}')
async def get_bulk_log(folder_path: str):
    """Returns full log of last bulk run — survives page refresh."""
    return _read_bulk_status(folder_path)


@app.get('/api/bulk-stream/{folder_path:path}')
async def bulk_stream(folder_path: str):
    """SSE stream for a single folder's bulk status. Pushes updates only when state changes."""
    async def generate():
        last = None
        last_heartbeat = asyncio.get_event_loop().time()
        try:
            while True:
                current = _read_bulk_status(folder_path)
                serialized = json.dumps(current)
                now = asyncio.get_event_loop().time()
                if serialized != last:
                    last = serialized
                    last_heartbeat = now
                    yield f"data: {serialized}\n\n"
                elif now - last_heartbeat >= 15:
                    # Heartbeat: keep connection alive while Ollama/Claude is busy
                    last_heartbeat = now
                    yield f": ping\n\n"
                status = current.get('status', 'idle')
                if status != 'generating':
                    yield "event: done\ndata: {}\n\n"
                    break
                await asyncio.sleep(0.5)
        except asyncio.CancelledError:
            pass
    return StreamingResponse(generate(), media_type='text/event-stream',
                             headers={'Cache-Control': 'no-cache', 'X-Accel-Buffering': 'no'})


@app.get('/api/bulk-active-stream')
async def bulk_active_stream():
    """SSE stream aggregating all active bulk jobs. Used by the activity bar."""
    async def generate():
        last = None
        last_heartbeat = asyncio.get_event_loop().time()
        try:
            while True:
                # Reuse the same logic as get_bulk_active
                results = []
                seen = set()
                for folder_rel in list(_bulk_generating.keys()):
                    s = _read_bulk_status(folder_rel)
                    s['folder'] = folder_rel
                    results.append(s)
                    seen.add(folder_rel)
                if BULK_STATUS_DIR.exists():
                    for f in sorted(BULK_STATUS_DIR.glob('*.json'), key=lambda x: x.stat().st_mtime, reverse=True)[:10]:
                        try:
                            s = json.loads(f.read_text())
                            folder = f.stem.replace('__', '/').replace('_', ' ')
                            if folder in seen:
                                continue
                            if s.get('status') == 'generating':
                                s['status'] = 'interrupted'
                            s['folder'] = folder
                            results.append(s)
                        except Exception:
                            pass

                serialized = json.dumps(results)
                now = asyncio.get_event_loop().time()
                if serialized != last:
                    last = serialized
                    last_heartbeat = now
                    yield f"data: {serialized}\n\n"
                elif now - last_heartbeat >= 15:
                    last_heartbeat = now
                    yield f": ping\n\n"

                has_active = any(r.get('status') == 'generating' for r in results)
                if not has_active:
                    yield "event: done\ndata: []\n\n"
                    break
                await asyncio.sleep(0.5)
        except asyncio.CancelledError:
            pass
    return StreamingResponse(generate(), media_type='text/event-stream',
                             headers={'Cache-Control': 'no-cache', 'X-Accel-Buffering': 'no'})


@app.get('/api/bulk-active')
async def get_bulk_active():
    """Returns status of all active or recently finished bulk jobs."""
    results = []
    seen_folders = set()

    # In-memory tasks are authoritative for 'generating' status
    for folder_rel in list(_bulk_generating.keys()):
        s = _read_bulk_status(folder_rel)
        s['folder'] = folder_rel
        results.append(s)
        seen_folders.add(folder_rel)

    # Disk files for recently finished jobs
    if BULK_STATUS_DIR.exists():
        for f in sorted(BULK_STATUS_DIR.glob('*.json'), key=lambda x: x.stat().st_mtime, reverse=True)[:10]:
            try:
                s = json.loads(f.read_text())
                folder = f.stem.replace('__', '/').replace('_', ' ')
                if folder in seen_folders:
                    continue
                # If disk says 'generating' but no task is running, it's stale (server restarted)
                if s.get('status') == 'generating':
                    s['status'] = 'interrupted'
                s['folder'] = folder
                results.append(s)
            except Exception:
                pass
    return results


async def _generate_and_cache(item_path: str, fp: Path, cp: Path) -> None:
    print(f"[generate] START individual: {item_path}")
    t_start = time.monotonic()
    try:
        text = (
            extract_text_from_pdf(str(fp))
            if fp.suffix.lower() == ".pdf"
            else fp.read_text(encoding="utf-8", errors="replace")
        )
        # Load any existing partial cache so we don't overwrite already-present tabs
        partial: dict = {}
        if cp.exists():
            try:
                partial = json.loads(cp.read_text())
            except Exception:
                pass
        # Stream tabs — write each to disk immediately so SSE can poll progress
        async for tab_name, tab_data in generate_learning_content_streaming(text, fp.stem, priority=True):
            partial[tab_name] = tab_data
            cp.parent.mkdir(parents=True, exist_ok=True)
            cp.write_text(json.dumps(partial, indent=2))
            print(f"[generate]   tab done: {tab_name} — {item_path}")

        _failed.pop(item_path, None)
        metrics.record_timing(item_path, 'p1', time.monotonic() - t_start)
        print(f"[generate] DONE individual: {item_path}")
    except asyncio.CancelledError:
        _failed[item_path] = "Generation cancelled by user"
        print(f"[generate] CANCEL individual: {item_path}")
        raise
    except Exception as e:
        _failed[item_path] = str(e)
        print(f"[generate] ERR individual: {item_path} — {e}")
    finally:
        _generating.pop(item_path, None)


def _is_bulk_generating(item_path: str) -> bool:
    """True if this file's folder (or any parent) has an active bulk job."""
    parts = item_path.split('/')
    for i in range(len(parts)):
        folder = '/'.join(parts[:i])
        if folder in _bulk_generating:
            return True
    return False


@app.post("/api/generate/{item_path:path}")
async def start_generate(item_path: str):
    """Kick off background generation; returns immediately. Safe to call multiple times."""
    cp = cache_path_for(item_path)
    if _has_phase1_cache_by_rel(item_path):
        return {"status": "cached"}
    if item_path in _generating:
        return {"status": "generating"}
    # Don't start a competing individual generation while bulk is running for this file
    if _is_bulk_generating(item_path):
        return {"status": "generating"}

    fp = safe_join(PDFS_DIR, item_path)
    if not fp.exists() or fp.suffix.lower() not in ALLOWED_SUFFIXES:
        raise HTTPException(404, "File not found")

    _failed.pop(item_path, None)   # clear previous failure on retry
    task = asyncio.create_task(_generate_and_cache(item_path, fp, cp))
    _generating[item_path] = task
    return {"status": "started"}


@app.delete("/api/generate/{item_path:path}")
async def stop_generate(item_path: str):
    """Cancel in-progress generation for a single file."""
    task = _generating.get(item_path)
    if not task:
        return {"status": "not_running"}
    task.cancel()
    print(f"[generate] STOP requested: {item_path}")
    return {"status": "cancelling"}


@app.get("/api/source-file/{item_path:path}")
async def get_source_file(item_path: str):
    """Serve the original PDF or text file for the Source viewer tab."""
    fp = safe_join(PDFS_DIR, item_path)
    if not fp.exists() or fp.suffix.lower() not in ALLOWED_SUFFIXES:
        raise HTTPException(status_code=404, detail="File not found")
    media = "application/pdf" if fp.suffix.lower() == ".pdf" else "text/plain; charset=utf-8"
    return FileResponse(fp, media_type=media, content_disposition_type="inline")


@app.get("/api/content/{item_path:path}")
async def get_content(item_path: str):
    """Return cached content, or generation status if not ready yet."""
    cp = cache_path_for(item_path)
    if cp.exists():
        data = json.loads(cp.read_text())
        # Serve only Phase-1 complete content from cache in normal flow.
        if isinstance(data, dict) and _has_phase1_tabs(data):
            return data
        cp.unlink()  # delete bad cache, fall through to regenerate
    if item_path in _generating:
        return {"status": "generating"}
    if item_path in _failed:
        return {"status": "failed", "error": _failed[item_path]}
    return {"status": "idle"}


# ── Per-file generation SSE stream ───────────────────────────────────────────

@app.get("/api/generate-stream/{item_path:path}")
async def generate_stream(item_path: str):
    """SSE endpoint: starts generation if needed, then streams tab-by-tab progress.
    Messages: {type:'tab', tab:'cheat_sheet', data:{...}}
              {type:'complete', content:{...}}   (already cached)
              {type:'done'}                      (just finished generating)
              {type:'error', message:'...'}
    """
    async def event_gen():
        cp = cache_path_for(item_path)

        # Already fully cached — send immediately, no generation needed
        if cp.exists():
            try:
                data = json.loads(cp.read_text())
                if isinstance(data, dict) and _has_phase1_tabs(data):
                    yield f"data: {json.dumps({'type': 'complete', 'content': data})}\n\n"
                    return
            except Exception:
                pass

        fp = safe_join(PDFS_DIR, item_path)
        if not fp.exists() or fp.suffix.lower() not in ALLOWED_SUFFIXES:
            yield f"data: {json.dumps({'type': 'error', 'message': 'File not found'})}\n\n"
            return

        # Start background generation if not already running and bulk isn't covering this file
        bulk_covers = _is_bulk_generating(item_path)
        if item_path not in _generating and not bulk_covers:
            _failed.pop(item_path, None)
            task = asyncio.create_task(_generate_and_cache(item_path, fp, cp))
            _generating[item_path] = task
        elif bulk_covers:
            print(f"[generate-stream] waiting for bulk to process: {item_path}")

        # Stream partial cache as tabs complete — poll every 300ms
        sent_tabs: set = set()

        # Catch up with any tabs already written before we subscribed
        if cp.exists():
            try:
                snap = json.loads(cp.read_text())
                for tab in _ORDERED_TABS:
                    if snap.get(tab) and tab not in sent_tabs:
                        yield f"data: {json.dumps({'type': 'tab', 'tab': tab, 'data': snap[tab]})}\n\n"
                        sent_tabs.add(tab)
            except Exception:
                pass

        try:
            # Poll while either individual generation OR bulk (covering this file) is running
            while item_path in _generating or _is_bulk_generating(item_path):
                await asyncio.sleep(0.3)
                if not cp.exists():
                    continue
                try:
                    snap = json.loads(cp.read_text())
                except Exception:
                    continue
                for tab in _ORDERED_TABS:
                    if snap.get(tab) and tab not in sent_tabs:
                        yield f"data: {json.dumps({'type': 'tab', 'tab': tab, 'data': snap[tab]})}\n\n"
                        sent_tabs.add(tab)
        except asyncio.CancelledError:
            return

        # Flush any remaining tabs after generation finished
        if cp.exists():
            try:
                final = json.loads(cp.read_text())
                for tab in _ORDERED_TABS:
                    if final.get(tab) and tab not in sent_tabs:
                        yield f"data: {json.dumps({'type': 'tab', 'tab': tab, 'data': final[tab]})}\n\n"
            except Exception:
                pass

        if item_path in _failed:
            yield f"data: {json.dumps({'type': 'error', 'message': _failed[item_path]})}\n\n"
        elif not cp.exists() and not sent_tabs:
            # Bulk finished but didn't process this file (e.g. was cancelled, or file not in folder)
            yield f"data: {json.dumps({'type': 'error', 'message': 'Generation did not complete — try again'})}\n\n"
        else:
            yield f"data: {json.dumps({'type': 'done'})}\n\n"

    return StreamingResponse(
        event_gen(), media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )


# ── Per-tab regeneration ─────────────────────────────────────────────────────

# Maps UI tab id → cache field name → True if it's a list (empty = missing)
_TAB_FIELDS: dict[str, tuple[str, bool]] = {
    "cheatsheet": ("cheat_sheet",    False),
    "flashcards": ("flashcards",     True),
    "quiz":       ("quiz",           True),
    "visual":     ("visual_map",     False),
    "story":      ("story",          False),
    "mnemonics":  ("mnemonics",      True),
    "memory":     ("memory_palace",  False),
}

def _tab_is_missing(cached: dict, tab_id: str) -> bool:
    """Return True if the tab has no usable content in the cache."""
    field, is_list = _TAB_FIELDS.get(tab_id, ("", False))
    if not field:
        return False
    val = cached.get(field)
    if val is None:
        return True
    if is_list and (not isinstance(val, list) or len(val) == 0):
        return True
    return False


class RegenerateTabRequest(BaseModel):
    tab: str  # tab id from _TAB_FIELDS, or "all_missing"


class QualityRegenerateRequest(BaseModel):
    limit: int = 20


@app.post("/api/regenerate-tab/{item_path:path}")
async def regenerate_tab(item_path: str, req: RegenerateTabRequest):
    """Regenerate one or all missing tabs without touching the rest of the cache."""
    fp = safe_join(PDFS_DIR, item_path)
    if not fp.exists() or fp.suffix.lower() not in ALLOWED_SUFFIXES:
        raise HTTPException(404, "File not found")
    cp = cache_path_for(item_path)

    if _is_bulk_generating(item_path):
        print(f"[regen-tab] WARNING: bulk is active for {item_path}'s folder — proceeding anyway (race possible)")

    # Determine which tabs to regenerate
    if req.tab == "all_missing":
        existing = {}
        if cp.exists():
            try:
                existing = json.loads(cp.read_text())
            except Exception:
                pass
        tabs_to_regen = [t for t in _TAB_FIELDS if _tab_is_missing(existing, t)]
        if not tabs_to_regen:
            print(f"[regen-tab] nothing missing: {item_path}")
            return existing  # nothing to do
        print(f"[regen-tab] fix_missing: {tabs_to_regen} — {item_path}")
    elif req.tab in _TAB_FIELDS:
        tabs_to_regen = [req.tab]
        print(f"[regen-tab] tab={req.tab}: {item_path}")
    else:
        raise HTTPException(400, f"Unknown tab: {req.tab!r}")

    # Run full generation (single prompt produces all 7 tabs)
    text = (
        extract_text_from_pdf(str(fp))
        if fp.suffix.lower() == ".pdf"
        else fp.read_text(encoding="utf-8", errors="replace")
    )
    print(f"[regen-tab] calling generate_learning_content (priority): {item_path}")
    fresh = await generate_learning_content(text, fp.stem, priority=True)

    # Merge only the requested tabs into the existing cache
    existing = {}
    if cp.exists():
        try:
            existing = json.loads(cp.read_text())
        except Exception:
            pass
    if not existing.get("memory_palace"):
        # Cache was empty / corrupt — just save everything
        existing = fresh
    else:
        for tab_id in tabs_to_regen:
            field, _ = _TAB_FIELDS[tab_id]
            if field in fresh:
                existing[field] = fresh[field]

    cp.parent.mkdir(parents=True, exist_ok=True)
    cp.write_text(json.dumps(existing, indent=2))
    print(f"[regen-tab] DONE: {item_path} — merged tabs: {tabs_to_regen}")
    return existing


@app.get("/api/quality-scan/{folder_path:path}")
async def quality_scan(folder_path: str):
    """Scan cached notes in a folder and return low-quality findings."""
    folder = safe_join(PDFS_DIR, folder_path)
    if not folder.is_dir():
        raise HTTPException(404, "Folder not found")

    items = []
    total = 0
    cached_count = 0
    for fp in sorted(folder.rglob("*")):
        if fp.suffix.lower() not in ALLOWED_SUFFIXES:
            continue
        total += 1
        rel = str(fp.relative_to(PDFS_DIR))
        cp = cache_path_for(rel)
        if not cp.exists():
            continue
        cached_count += 1
        try:
            data = json.loads(cp.read_text())
        except Exception:
            items.append({"path": rel, "issues": ["cache: invalid JSON"]})
            continue
        issues = get_quality_issues(data)
        if issues:
            items.append({"path": rel, "issues": issues})

    return {
        "folder": folder_path,
        "total_files": total,
        "cached_files": cached_count,
        "low_quality_files": len(items),
        "items": items,
    }


@app.post("/api/quality-regenerate/{folder_path:path}")
async def quality_regenerate(folder_path: str, req: QualityRegenerateRequest):
    """Regenerate Phase-1 tabs only for low-quality cached notes in a folder."""
    folder = safe_join(PDFS_DIR, folder_path)
    if not folder.is_dir():
        raise HTTPException(404, "Folder not found")

    candidates = []
    for fp in sorted(folder.rglob("*")):
        if fp.suffix.lower() not in ALLOWED_SUFFIXES:
            continue
        rel = str(fp.relative_to(PDFS_DIR))
        cp = cache_path_for(rel)
        if not cp.exists():
            continue
        try:
            data = json.loads(cp.read_text())
        except Exception:
            candidates.append(fp)
            continue
        if get_quality_issues(data):
            candidates.append(fp)

    to_fix = candidates[: max(1, min(req.limit, 200))]
    fixed = []
    failed = []

    for fp in to_fix:
        rel = str(fp.relative_to(PDFS_DIR))
        cp = cache_path_for(rel)
        try:
            text = (
                extract_text_from_pdf(str(fp))
                if fp.suffix.lower() == ".pdf"
                else fp.read_text(encoding="utf-8", errors="replace")
            )
            fresh = await generate_learning_content(text, fp.stem, priority=True)
            existing = {}
            if cp.exists():
                try:
                    existing = json.loads(cp.read_text())
                except Exception:
                    existing = {}
            existing.update(fresh)
            cp.parent.mkdir(parents=True, exist_ok=True)
            cp.write_text(json.dumps(existing, indent=2))
            fixed.append(rel)
        except Exception as e:
            failed.append({"path": rel, "error": str(e)[:200]})

    return {
        "folder": folder_path,
        "candidates": len(candidates),
        "attempted": len(to_fix),
        "fixed": len(fixed),
        "failed": failed,
        "fixed_paths": fixed,
    }


# ── Generate more flashcards / quiz ──────────────────────────────────────────

class MoreRequest(BaseModel):
    count: int = 6
    source: str = "general"  # general | memory_palace | visual_map | story | mnemonics | cheat_sheet


class AskRequest(BaseModel):
    question: str
    history: list = []


@app.post("/api/more/flashcards/{item_path:path}")
async def more_flashcards(item_path: str, req: MoreRequest):
    fp = safe_join(PDFS_DIR, item_path)
    cp = cache_path_for(item_path)
    if not fp.exists():
        raise HTTPException(404, "File not found")
    if not cp.exists():
        raise HTTPException(404, "Cache not found — generate the content first")

    cached = json.loads(cp.read_text())
    original_text = (
        extract_text_from_pdf(str(fp)) if fp.suffix.lower() == ".pdf"
        else fp.read_text(encoding="utf-8", errors="replace")
    )
    source_text, _ = source_to_text(req.source, cached, original_text)

    if req.source == "general":
        existing = cached.get("flashcards", [])
        new_cards = await generate_more_flashcards(source_text, req.source, fp.stem, [c["front"] for c in existing], req.count)
        cached["flashcards"] = existing + new_cards
    else:
        sources = cached.setdefault("flashcards_sources", {})
        existing = sources.get(req.source, [])
        new_cards = await generate_more_flashcards(source_text, req.source, fp.stem, [c["front"] for c in existing], req.count)
        sources[req.source] = existing + new_cards

    cp.write_text(json.dumps(cached, indent=2))
    return new_cards


@app.post("/api/more/quiz/{item_path:path}")
async def more_quiz(item_path: str, req: MoreRequest):
    fp = safe_join(PDFS_DIR, item_path)
    cp = cache_path_for(item_path)
    if not fp.exists():
        raise HTTPException(404, "File not found")
    if not cp.exists():
        raise HTTPException(404, "Cache not found — generate the content first")

    cached = json.loads(cp.read_text())
    original_text = (
        extract_text_from_pdf(str(fp)) if fp.suffix.lower() == ".pdf"
        else fp.read_text(encoding="utf-8", errors="replace")
    )
    source_text, _ = source_to_text(req.source, cached, original_text)

    if req.source == "general":
        existing = cached.get("quiz", [])
        new_questions = await generate_more_quiz(source_text, req.source, fp.stem, [q["question"] for q in existing], req.count)
        cached["quiz"] = existing + new_questions
    else:
        sources = cached.setdefault("quiz_sources", {})
        existing = sources.get(req.source, [])
        new_questions = await generate_more_quiz(source_text, req.source, fp.stem, [q["question"] for q in existing], req.count)
        sources[req.source] = existing + new_questions

    cp.write_text(json.dumps(cached, indent=2))
    return new_questions


@app.post("/api/ask/{item_path:path}")
async def ask_question(item_path: str, req: AskRequest):
    cp = cache_path_for(item_path)
    if not cp.exists():
        raise HTTPException(404, "Cache not found")
    cached = json.loads(cp.read_text())
    answer = await ask_ai(cached, Path(item_path).stem, req.question, req.history)

    # Persist conversation to cache
    full_history = list(req.history) + [
        {"role": "user", "content": req.question},
        {"role": "assistant", "content": answer},
    ]
    cached["conversation"] = full_history[-100:]  # keep last 100 messages
    cached["conversation_updated_at"] = datetime.now(timezone.utc).timestamp()
    cp.write_text(json.dumps(cached))

    return {"answer": answer}


@app.get("/api/ask-history/{item_path:path}")
async def get_ask_history(item_path: str):
    cp = cache_path_for(item_path)
    if not cp.exists():
        return {"conversation": []}
    cached = json.loads(cp.read_text())
    return {"conversation": cached.get("conversation", [])}


@app.delete("/api/ask-history/{item_path:path}")
async def clear_ask_history(item_path: str):
    cp = cache_path_for(item_path)
    if cp.exists():
        cached = json.loads(cp.read_text())
        cached.pop("conversation", None)
        cp.write_text(json.dumps(cached))
    return {"cleared": True}


# ── Folders ──────────────────────────────────────────────────────────────────

@app.post("/api/folder")
async def create_folder(path: str = Body(..., embed=True)):
    target = safe_join(PDFS_DIR, path)
    target.mkdir(parents=True, exist_ok=True)
    return {"created": str(target.relative_to(PDFS_DIR))}


@app.delete("/api/folder/{folder_path:path}")
async def delete_folder(folder_path: str):
    target = safe_join(PDFS_DIR, folder_path)
    if not target.is_dir():
        raise HTTPException(404, "Folder not found")
    trash_id = _move_to_trash(folder_path, is_dir=True)
    return {"deleted": folder_path, "trash_id": trash_id}


# ── File upload (PDF) ────────────────────────────────────────────────────────

@app.post("/api/upload")
async def upload_file(
    folder: str = Form(default=""),
    file: UploadFile = File(...),
):
    if not file.filename or not file.filename.lower().endswith(".pdf"):
        raise HTTPException(400, "Only PDF files accepted")

    target_dir = safe_join(PDFS_DIR, folder) if folder else PDFS_DIR
    target_dir.mkdir(parents=True, exist_ok=True)
    target_path = target_dir / file.filename
    target_path.write_bytes(await file.read())
    return {"path": str(target_path.relative_to(PDFS_DIR))}


# ── Text notes ───────────────────────────────────────────────────────────────

@app.post("/api/text")
async def add_text(
    folder: str = Body(default=""),
    filename: str = Body(...),
    content: str = Body(...),
):
    if not filename:
        raise HTTPException(400, "Filename required")
    if not filename.endswith(".txt"):
        filename += ".txt"

    target_dir = safe_join(PDFS_DIR, folder) if folder else PDFS_DIR
    target_dir.mkdir(parents=True, exist_ok=True)
    target_path = target_dir / filename
    target_path.write_text(content, encoding="utf-8")
    return {"path": str(target_path.relative_to(PDFS_DIR))}


# ── Delete file ──────────────────────────────────────────────────────────────

@app.delete("/api/file/{file_path:path}")
async def delete_file(file_path: str):
    fp = safe_join(PDFS_DIR, file_path)
    if not fp.is_file():
        raise HTTPException(404, "File not found")
    trash_id = _move_to_trash(file_path, is_dir=False)
    return {"deleted": file_path, "trash_id": trash_id}


# ── Trash ─────────────────────────────────────────────────────────────────────

@app.get("/api/trash")
async def list_trash():
    _cleanup_expired_trash()
    now = datetime.now(timezone.utc)
    items = []
    for meta_file in TRASH_DIR.glob("*.meta.json"):
        try:
            meta = json.loads(meta_file.read_text())
            # Backfill legacy items that lack new fields
            changed = False
            if "hard_expires_at" not in meta:
                deleted_at = datetime.fromisoformat(meta["deleted_at"])
                meta["warn_at"] = (deleted_at + timedelta(days=TRASH_WARN_DAYS)).isoformat()
                meta["hard_expires_at"] = (deleted_at + timedelta(days=TRASH_HARD_DAYS)).isoformat()
                meta["file_count"] = _count_files(_trash_content(meta["id"]))
                meta["notification_state"] = "none"
                meta["last_notified_at"] = None
                changed = True
            # Promote to "warned" state once warn_at has passed
            if meta.get("notification_state") == "none" and datetime.fromisoformat(meta["warn_at"]) < now:
                meta["notification_state"] = "warned"
                changed = True
            if changed:
                _save_meta(meta)
            items.append(meta)
        except Exception:
            pass
    return sorted(items, key=lambda x: x["deleted_at"], reverse=True)


@app.get("/api/trash/notifications")
async def get_trash_notifications():
    """Items that have passed their 30-day warning threshold and need user action."""
    _cleanup_expired_trash()
    now = datetime.now(timezone.utc)
    pending = []
    for meta_file in TRASH_DIR.glob("*.meta.json"):
        try:
            meta = json.loads(meta_file.read_text())
            # Backfill legacy
            if "hard_expires_at" not in meta:
                deleted_at = datetime.fromisoformat(meta["deleted_at"])
                meta["warn_at"] = (deleted_at + timedelta(days=TRASH_WARN_DAYS)).isoformat()
                meta["hard_expires_at"] = (deleted_at + timedelta(days=TRASH_HARD_DAYS)).isoformat()
                meta["file_count"] = _count_files(_trash_content(meta["id"]))
                meta["notification_state"] = "none"
                meta["last_notified_at"] = None
                _save_meta(meta)
            state = meta.get("notification_state", "none")
            if state in ("confirmed",):
                continue
            warn_at = datetime.fromisoformat(meta["warn_at"])
            if warn_at < now:
                # Promote to warned if not already
                if state == "none":
                    meta["notification_state"] = "warned"
                    _save_meta(meta)
                pending.append(meta)
        except Exception:
            pass
    return sorted(pending, key=lambda x: x["warn_at"])


@app.post("/api/trash/{trash_id}/notification-seen")
async def mark_notification_seen(trash_id: str):
    """Mark that the user has seen the warning (starts grace period)."""
    meta_path = _trash_meta(trash_id)
    if not meta_path.exists():
        raise HTTPException(404, "Trash item not found")
    meta = json.loads(meta_path.read_text())
    meta["notification_state"] = "dismissed"
    meta["last_notified_at"] = datetime.now(timezone.utc).isoformat()
    _save_meta(meta)
    days_left = max(0, (datetime.fromisoformat(meta["hard_expires_at"]) - datetime.now(timezone.utc)).days)
    return {"ok": True, "days_left": days_left}


@app.post("/api/trash/{trash_id}/confirm-delete")
async def confirm_trash_delete(trash_id: str):
    """Mark user has confirmed deletion — triggers cleanup on next request."""
    meta_path = _trash_meta(trash_id)
    if not meta_path.exists():
        raise HTTPException(404, "Trash item not found")
    meta = json.loads(meta_path.read_text())
    meta["notification_state"] = "confirmed"
    _save_meta(meta)
    # Now actually delete
    item = _trash_content(trash_id)
    if item.exists():
        shutil.rmtree(item) if item.is_dir() else item.unlink()
    cache_file = meta.get("cache_file")
    if cache_file and (TRASH_DIR / cache_file).exists():
        (TRASH_DIR / cache_file).unlink()
    meta_path.unlink()
    return {"permanently_deleted": trash_id}


@app.post("/api/trash/restore/{trash_id}")
async def restore_item(trash_id: str):
    meta_path = _trash_meta(trash_id)
    if not meta_path.exists():
        raise HTTPException(404, "Trash item not found")
    meta = json.loads(meta_path.read_text())

    dest = safe_join(PDFS_DIR, meta["original_path"])
    if dest.exists():
        raise HTTPException(409, f'"{meta["name"]}" already exists at that location — rename or move the existing item first')

    dest.parent.mkdir(parents=True, exist_ok=True)
    src = _trash_content(trash_id)
    if meta["item_type"] == "folder":
        shutil.copytree(src, dest)
        shutil.rmtree(src)
    else:
        src.rename(dest)

    # Restore cache
    cache_file = meta.get("cache_file")
    if cache_file and (TRASH_DIR / cache_file).exists():
        cp = cache_path_for(meta["original_path"])
        cp.parent.mkdir(parents=True, exist_ok=True)
        (TRASH_DIR / cache_file).rename(cp)

    meta_path.unlink()
    return {"restored": meta["original_path"]}


@app.delete("/api/trash/{trash_id}")
async def permanent_delete(trash_id: str):
    meta_path = _trash_meta(trash_id)
    if not meta_path.exists():
        raise HTTPException(404, "Trash item not found")
    meta = json.loads(meta_path.read_text())
    item = _trash_content(trash_id)
    if item.exists():
        shutil.rmtree(item) if item.is_dir() else item.unlink()
    cache_file = meta.get("cache_file")
    if cache_file and (TRASH_DIR / cache_file).exists():
        (TRASH_DIR / cache_file).unlink()
    meta_path.unlink()
    return {"permanently_deleted": trash_id}


# ── Rename ───────────────────────────────────────────────────────────────────

@app.patch("/api/rename")
async def rename_item(
    path: str = Body(...),
    new_name: str = Body(...),
):
    src = safe_join(PDFS_DIR, path)
    if not src.exists():
        raise HTTPException(404, "Not found")

    # Keep extension for files
    if src.is_file() and not new_name.lower().endswith(src.suffix.lower()):
        new_name = new_name + src.suffix

    dst = src.parent / new_name
    if dst.exists():
        raise HTTPException(409, "Name already taken")

    src.rename(dst)

    # Move cache too (files only)
    if src.is_file():
        old_cp = cache_path_for(path)
        if old_cp.exists():
            new_rel = str(dst.relative_to(PDFS_DIR))
            new_cp = cache_path_for(new_rel)
            new_cp.parent.mkdir(parents=True, exist_ok=True)
            old_cp.rename(new_cp)

    return {"path": str(dst.relative_to(PDFS_DIR))}


# ── Move ──────────────────────────────────────────────────────────────────────

@app.patch("/api/move")
async def move_item(
    path: str = Body(...),
    dest_folder: str = Body(...),   # "" = root
):
    src = safe_join(PDFS_DIR, path)
    if not src.exists():
        raise HTTPException(404, "Not found")

    dst_dir = safe_join(PDFS_DIR, dest_folder) if dest_folder else PDFS_DIR
    dst_dir.mkdir(parents=True, exist_ok=True)
    dst = dst_dir / src.name

    if dst.exists():
        raise HTTPException(409, "A file with that name already exists in the destination")

    src.rename(dst)

    # Move cache for files
    if src.is_file():
        old_cp = cache_path_for(path)
        if old_cp.exists():
            new_rel = str(dst.relative_to(PDFS_DIR))
            new_cp = cache_path_for(new_rel)
            new_cp.parent.mkdir(parents=True, exist_ok=True)
            old_cp.rename(new_cp)

    return {"path": str(dst.relative_to(PDFS_DIR))}


# ── Blog / LinkedIn generation (manual only — no auto-generation) ────────────

class BlogParams(BaseModel):
    item_path: str
    type: str = "blog"        # blog | linkedin
    format: str = "long"      # short | medium | long
    brand: str = ""
    audience: str = ""
    keyword: str = ""
    tone: str = ""
    cta_url: str = ""
    niche: str = ""
    thesis: str = ""
    extra_context: str = ""


@app.post("/api/blog")
async def generate_blog(params: BlogParams):
    cp = cache_path_for(params.item_path)
    if not cp.exists():
        raise HTTPException(400, "Generate learning content for this file first.")

    content = json.loads(cp.read_text())
    title = Path(params.item_path).stem
    p = params.dict()

    prompt = (
        build_linkedin_prompt(content, p, title)
        if params.type == "linkedin"
        else build_blog_prompt(content, p, title)
    )

    try:
        raw = await _call_claude(prompt)
        result = raw.strip()

        # Persist to cache so it survives page reloads
        cache_key = "linkedin_post" if params.type == "linkedin" else "blog_post"
        content[cache_key] = result
        cp.write_text(json.dumps(content))

        return {"content": result}
    except Exception as e:
        raise HTTPException(500, str(e))


@app.get("/api/blog-cache")
async def get_blog_cache(item_path: str):
    """Return persisted blog/linkedin content from the cache file."""
    cp = cache_path_for(item_path)
    if not cp.exists():
        return {"blog_post": None, "linkedin_post": None}
    content = json.loads(cp.read_text())
    return {
        "blog_post": content.get("blog_post"),
        "linkedin_post": content.get("linkedin_post"),
    }


# ── Bulk Blog / LinkedIn generation ──────────────────────────────────────────

_bulk_blog_generating: dict[str, asyncio.Task] = {}
_bulk_blog_stop_requested: set[str] = set()
BULK_BLOG_STATUS_DIR = BASE / "cache" / "_bulk_blog_status"


def _bulk_blog_status_file(folder_rel: str) -> Path:
    safe = folder_rel.replace('/', '__').replace(' ', '_')
    return BULK_BLOG_STATUS_DIR / f"{safe}.json"


def _read_bulk_blog_status(folder_rel: str) -> dict:
    f = _bulk_blog_status_file(folder_rel)
    if f.exists():
        try:
            return json.loads(f.read_text())
        except Exception:
            pass
    return {'status': 'idle', 'done': 0, 'total': 0, 'failed': 0, 'log': []}


def _write_bulk_blog_status(folder_rel: str, status: str, done: int, total: int,
                             failed: int, log: list, current: str = '',
                             current_folder: str = '',
                             recent_done: list = []) -> None:
    BULK_BLOG_STATUS_DIR.mkdir(parents=True, exist_ok=True)
    _bulk_blog_status_file(folder_rel).write_text(json.dumps({
        'status': status, 'done': done, 'total': total, 'failed': failed,
        'current': current,
        'current_folder': current_folder,
        'recent_done': recent_done[-5:],
        'log': log[-200:],
    }))


async def _bulk_blog_folder(folder_rel: str) -> None:
    """Generate blog + linkedin posts for every cached file in the folder."""
    folder = safe_join(PDFS_DIR, folder_rel)
    all_files = [fp for fp in sorted(folder.rglob('*')) if fp.suffix.lower() in ALLOWED_SUFFIXES]
    # Only process files that already have 7-tab cache
    cached_files = [fp for fp in all_files if _has_phase1_cache(fp)]
    total = len(cached_files)
    done = 0
    failed = 0
    recent_done: list = []
    log: list = [f"START bulk blog: {total} cached files in {folder_rel}"]
    print(f"[bulk-blog] === START {folder_rel} — {total} cached files ===")

    _write_bulk_blog_status(folder_rel, 'generating', done, total, failed, log)

    try:
        for idx, fp in enumerate(cached_files):
            if folder_rel in _bulk_blog_stop_requested:
                raise asyncio.CancelledError()

            rel = str(fp.relative_to(PDFS_DIR))
            cp = cache_path_for(rel)
            name = fp.stem
            # subfolder name relative to the folder being bulk-processed
            rel_to_root = fp.relative_to(folder)
            current_folder = str(rel_to_root.parent) if rel_to_root.parent != Path('.') else ''

            try:
                content = json.loads(cp.read_text())
            except Exception as e:
                failed += 1
                msg = f"ERR read cache: {rel} — {e}"
                log.append(msg)
                print(f"[bulk-blog] {msg}")
                continue

            # Skip if both already generated
            if content.get('blog_post') and content.get('linkedin_post'):
                done += 1
                recent_done.append(name)
                log.append(f"SKIP (already done): {rel}")
                print(f"[bulk-blog] [{idx+1}/{total}] SKIP: {name}")
                _write_bulk_blog_status(folder_rel, 'generating', done, total, failed, log,
                                        current=name, current_folder=current_folder,
                                        recent_done=recent_done)
                continue

            title = fp.stem
            p: dict = {}
            print(f"[bulk-blog] [{idx+1}/{total}] START blog: {name} at {_now_ct().strftime('%H:%M:%S CT')}")
            _write_bulk_blog_status(folder_rel, 'generating', done, total, failed, log,
                                    current=name, current_folder=current_folder,
                                    recent_done=recent_done)

            try:
                if not content.get('blog_post'):
                    prompt = build_blog_prompt(content, p, title)
                    raw = await _call_claude(prompt)
                    content['blog_post'] = raw.strip()
                else:
                    print(f"[bulk-blog] [{idx+1}/{total}] SKIP blog (exists): {name}")

                await asyncio.sleep(0)  # allow cancel check between the two calls

                if folder_rel in _bulk_blog_stop_requested:
                    raise asyncio.CancelledError()

                print(f"[bulk-blog] [{idx+1}/{total}] START linkedin: {name} at {_now_ct().strftime('%H:%M:%S CT')}")
                if not content.get('linkedin_post'):
                    prompt = build_linkedin_prompt(content, p, title)
                    raw = await _call_claude(prompt)
                    content['linkedin_post'] = raw.strip()
                else:
                    print(f"[bulk-blog] [{idx+1}/{total}] SKIP linkedin (exists): {name}")

                cp.write_text(json.dumps(content))
                done += 1
                recent_done.append(name)
                log.append(f"OK: {rel}")
                print(f"[bulk-blog] [{idx+1}/{total}] DONE: {name} at {_now_ct().strftime('%H:%M:%S CT')}")
            except asyncio.CancelledError:
                raise
            except Exception as e:
                failed += 1
                msg = f"ERR: {rel} — {str(e)[:300]}"
                log.append(msg)
                print(f"[bulk-blog] [{idx+1}/{total}] {msg}")

            _write_bulk_blog_status(folder_rel, 'generating', done, total, failed, log,
                                    current=name, current_folder=current_folder,
                                    recent_done=recent_done)

        _write_bulk_blog_status(folder_rel, 'done', done, total, failed, log,
                                recent_done=recent_done)
        print(f"[bulk-blog] === DONE {folder_rel} — {done}/{total}, {failed} failed ===")

    except asyncio.CancelledError:
        log.append('CANCELLED by user')
        _write_bulk_blog_status(folder_rel, 'cancelled', done, total, failed, log,
                                recent_done=recent_done)
        print(f"[bulk-blog] === CANCELLED {folder_rel} — {done}/{total} done ===")
        raise
    finally:
        _bulk_blog_generating.pop(folder_rel, None)
        _bulk_blog_stop_requested.discard(folder_rel)


@app.post('/api/bulk-blog/{folder_path:path}')
async def start_bulk_blog(folder_path: str):
    if folder_path in _bulk_blog_generating:
        return _read_bulk_blog_status(folder_path)
    print(f"[bulk-blog] POST /api/bulk-blog/{folder_path} at {_now_ct().strftime('%H:%M:%S CT')}")
    _bulk_blog_stop_requested.discard(folder_path)
    task = asyncio.create_task(_bulk_blog_folder(folder_path))
    _bulk_blog_generating[folder_path] = task
    return {'status': 'started', 'done': 0, 'total': 0, 'failed': 0}


@app.delete('/api/bulk-blog/{folder_path:path}')
async def stop_bulk_blog(folder_path: str):
    task = _bulk_blog_generating.get(folder_path)
    if not task:
        return {'status': 'not_running'}
    _bulk_blog_stop_requested.add(folder_path)
    task.cancel()
    print(f"[bulk-blog] STOP requested: {folder_path}")
    return {'status': 'cancelling'}


@app.get('/api/bulk-blog/{folder_path:path}')
async def get_bulk_blog_status(folder_path: str):
    return _read_bulk_blog_status(folder_path)


@app.get('/api/bulk-blog-stream/{folder_path:path}')
async def bulk_blog_stream(folder_path: str):
    async def generate():
        last = None
        try:
            while True:
                current = _read_bulk_blog_status(folder_path)
                serialized = json.dumps(current)
                if serialized != last:
                    last = serialized
                    yield f"data: {serialized}\n\n"
                status = current.get('status', 'idle')
                if status in ('done', 'cancelled', 'idle'):
                    return
                await asyncio.sleep(2)
        except asyncio.CancelledError:
            return
    return StreamingResponse(generate(), media_type='text/event-stream',
                             headers={'Cache-Control': 'no-cache', 'X-Accel-Buffering': 'no'})


# ── Cache ─────────────────────────────────────────────────────────────────────

@app.delete("/api/cache/{item_path:path}")
async def clear_cache(item_path: str):
    cp = cache_path_for(item_path)
    if cp.exists():
        cp.unlink()
    return {"cleared": item_path}
