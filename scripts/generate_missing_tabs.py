#!/usr/bin/env python3
"""
Generate missing 7-tabs for all folders and report timing stats.
Tracks average time per note during generation.

Usage: python3 scripts/generate_missing_tabs.py
"""
import json
import time
import asyncio
import urllib.request
import urllib.error
from pathlib import Path
from typing import Optional
from collections import defaultdict

BASE = Path(__file__).parent.parent
CACHE = BASE / "cache"
PDFS_DIR = BASE / "pdfs"
METRICS_FILE = CACHE / "_metrics" / "timings.jsonl"

def load_timings() -> list:
    """Load timing samples from metrics file."""
    if not METRICS_FILE.exists():
        return []
    try:
        return [json.loads(ln) for ln in METRICS_FILE.read_text().splitlines() if ln.strip()]
    except Exception:
        return []

def analyze_timings(folder_rel: str = "") -> dict:
    """Analyze Phase 1 timing stats for a folder."""
    entries = load_timings()
    prefix = (folder_rel.rstrip("/") + "/") if folder_rel else ""
    
    # Get p1 (7-tabs) timings for files in this folder
    p1_times = []
    for e in entries:
        if e.get("phase") == "p1":
            f = e.get("file", "")
            if (not prefix and not "/" in f) or (prefix and f.startswith(prefix)):
                p1_times.append(e["secs"])
    
    if not p1_times:
        return {"count": 0, "avg": None, "min": None, "max": None, "total": None}
    
    return {
        "count": len(p1_times),
        "avg": round(sum(p1_times) / len(p1_times), 1),
        "min": round(min(p1_times), 1),
        "max": round(max(p1_times), 1),
        "total": round(sum(p1_times), 1),
    }

def find_folders_needing_tabs() -> list:
    """Find all top-level folders with files missing 7-tabs, sorted by count."""
    all_pdfs = [f for f in PDFS_DIR.rglob('*') if f.suffix.lower() in ('.pdf', '.txt')]
    
    folder_missing = defaultdict(int)
    
    for fp in all_pdfs:
        rel = str(fp.relative_to(PDFS_DIR))
        folder = rel.split('/')[0] if '/' in rel else rel.rsplit('.', 1)[0]
        
        # Check if this file has the 7-tabs cache
        cache_file = CACHE / Path(rel).parent / (Path(rel).stem + '.json')
        if not cache_file.exists():
            folder_missing[folder] += 1
            continue
        
        try:
            d = json.loads(cache_file.read_text())
            if 'memory_palace' not in d:  # Simple check - if memory_palace isn't there, not fully cached
                folder_missing[folder] += 1
        except Exception:
            folder_missing[folder] += 1
    
    return sorted(
        [(folder, count) for folder, count in folder_missing.items() if count > 0],
        key=lambda x: x[1],
        reverse=True
    )

def generate_folder_tabs(folder_rel: str, api_url: str = "http://localhost:8000") -> None:
    """Start bulk generation for a folder and monitor progress."""
    import threading
    import queue as queue_module
    
    def fetch_api():
        """Fetch from API in a thread."""
        result_queue = queue_module.Queue()
        
        def post_start():
            try:
                req = urllib.request.Request(
                    f"{api_url}/api/bulk-sources/{folder_rel}",
                    method="POST"
                )
                with urllib.request.urlopen(req, timeout=10) as resp:
                    result_queue.put(("start_ok", resp.status))
            except Exception as e:
                result_queue.put(("start_error", str(e)))
        
        def stream_status():
            try:
                with urllib.request.urlopen(f"{api_url}/api/bulk-stream/{folder_rel}", timeout=600) as resp:
                    while True:
                        line = resp.readline().decode('utf-8').strip()
                        if not line:
                            break
                        if line.startswith("data: "):
                            result_queue.put(("data", line[6:]))
                        elif line.startswith("event: done"):
                            result_queue.put(("done", None))
                            break
            except Exception as e:
                result_queue.put(("stream_error", str(e)))
        
        # Start the bulk job
        post_start()
        time.sleep(0.5)  # Give API time to start
        
        # Stream the status
        stream_status()
    
    print(f"\n📂 Starting generation for: {folder_rel}")
    print(f"   Triggering Phase 1 (7-tabs generation)...\n")
    
    # Run in thread
    thread = threading.Thread(target=fetch_api, daemon=True)
    thread.start()
    
    # Wait for results (simple polling)
    start_time = time.time()
    last_status = None
    max_wait = 3600  # 1 hour
    
    # Give server time to respond
    time.sleep(1)
    
    # Check status in a loop using regular API
    while True:
        elapsed = time.time() - start_time
        if elapsed > max_wait:
            print(f"   ⏱️  Timeout after {elapsed:.0f}s")
            break
        
        try:
            req = urllib.request.Request(f"{api_url}/api/bulk-sources/{folder_rel}")
            with urllib.request.urlopen(req, timeout=10) as resp:
                data = json.loads(resp.read().decode('utf-8'))
        except Exception as e:
            print(f"   ⚠️  Error checking status: {e}")
            time.sleep(2)
            continue
        
        status = data.get('status', 'generating')
        done = data.get('done', 0)
        total = data.get('total', 0)
        failed = data.get('failed', 0)
        phase = data.get('phase', 0)
        phase_label = data.get('phase_label', '')
        
        # Only log when state changes
        serialized = json.dumps(data, sort_keys=True)
        if serialized != last_status:
            last_status = serialized
            
            # Print progress with timing stats
            if phase == 1 and total > 0:
                pct = round(done / total * 100)
                
                # Get current timing stats
                stats = analyze_timings(folder_rel)
                avg_time = stats.get("avg")
                
                avg_str = f" | {avg_time}s/note avg" if avg_time else ""
                eta_str = ""
                if avg_time and done > 0:
                    remaining = total - done
                    eta_secs = avg_time * remaining
                    eta_str = f", ~{int(eta_secs/60)}m ETA"
                
                bar = '█' * (pct // 5) + '░' * (20 - pct // 5)
                
                current = data.get('current_batch', [])
                current_str = f" • {current[0][:40]}" if current else ""
                
                print(f"   [{bar}] {pct}% ({done}/{total}, {failed} failed){avg_str}{eta_str}{current_str}")
        
        if status in ['done', 'done_with_errors', 'cancelled']:
            stats = analyze_timings(folder_rel)
            
            if status == 'done':
                icon = '✅'
            elif status == 'done_with_errors':
                icon = '⚠️ '
            else:
                icon = '❌'
            
            print(f"\n   {icon} {status.upper()}: {done}/{total} completed, {failed} failed")
            if stats["count"] > 0:
                print(f"   ⏱️  Phase 1 (7-tabs) timing stats:")
                print(f"      • Average: {stats['avg']}s/note ({stats['count']} notes)")
                print(f"      • Range: {stats['min']}s - {stats['max']}s")
                print(f"      • Total: {stats['total']}s ({stats['total']/60:.1f}m)")
            print(f"      • Wall-clock: {elapsed:.0f}s ({elapsed/60:.1f}m)")
            break
        
        time.sleep(2)

def main():
    """Main entry point."""
    print("\n" + "="*70)
    print("📊 Study Bot - Generate Missing 7-Tabs & Track Timing")
    print("="*70)
    
    # Find folders needing generation
    folders = find_folders_needing_tabs()
    
    if not folders:
        print("\n✅ No folders need 7-tabs generation!")
        return
    
    print(f"\n📋 Found {len(folders)} folders with missing 7-tabs:\n")
    total_missing = 0
    for i, (folder, count) in enumerate(folders[:10], 1):
        stats = analyze_timings(folder)
        avg_str = f" | avg {stats['avg']}s/note ({stats['count']} done)" if stats["count"] > 0 else ""
        print(f"   {i}. {folder}: {count} files{avg_str}")
        total_missing += count
    
    if len(folders) > 10:
        print(f"   ... and {len(folders) - 10} more folders")
    
    print(f"\n📈 Total files missing 7-tabs: {total_missing}")
    
    # Generate tabs for the top folder
    if folders:
        top_folder, top_count = folders[0]
        print(f"\n🚀 Starting with folder: {top_folder} ({top_count} files)")
        generate_folder_tabs(top_folder)

if __name__ == "__main__":
    main()
