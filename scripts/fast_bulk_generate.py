#!/usr/bin/env python3
"""
Fast bulk tab generation for all folders with timing metrics.
Generates 7-tabs for all files in all folders sequentially.
Tracks per-file timing to show progress and ETA.

Usage: python3 scripts/fast_bulk_generate.py
"""
import json
import time
import urllib.request
import urllib.error
from pathlib import Path
from typing import Dict, List, Optional
from collections import defaultdict
import sys

BASE = Path(__file__).parent.parent
CACHE = BASE / "cache"
PDFS_DIR = BASE / "pdfs"
METRICS_FILE = CACHE / "_metrics" / "timings.jsonl"

def load_timings() -> list:
    """Load timing samples."""
    if not METRICS_FILE.exists():
        return []
    try:
        return [json.loads(ln) for ln in METRICS_FILE.read_text().splitlines() if ln.strip()]
    except Exception:
        return []

def get_folder_stats(folder_rel: str = "") -> dict:
    """Get timing statistics for a folder."""
    entries = load_timings()
    prefix = (folder_rel.rstrip("/") + "/") if folder_rel else ""
    
    p1_times = []
    for e in entries:
        if e.get("phase") == "p1":
            f = e.get("file", "")
            if (not prefix and not "/" in f) or (prefix and f.startswith(prefix)):
                p1_times.append(e["secs"])
    
    if not p1_times:
        return {"count": 0, "avg": None, "min": None, "max": None}
    
    return {
        "count": len(p1_times),
        "avg": round(sum(p1_times) / len(p1_times), 1),
        "min": round(min(p1_times), 1),
        "max": round(max(p1_times), 1),
    }

def find_all_folders_needing_tabs() -> List[tuple]:
    """Find ALL folders with missing 7-tabs, organized by top-level folder."""
    all_pdfs = [f for f in PDFS_DIR.rglob('*') if f.suffix.lower() in ('.pdf', '.txt')]
    
    folder_missing = defaultdict(int)
    
    for fp in all_pdfs:
        rel = str(fp.relative_to(PDFS_DIR))
        # Get top-level folder
        folder = rel.split('/')[0] if '/' in rel else rel.rsplit('.', 1)[0]
        
        cache_file = CACHE / Path(rel).parent / (Path(rel).stem + '.json')
        if not cache_file.exists():
            folder_missing[folder] += 1
            continue
        
        try:
            d = json.loads(cache_file.read_text())
            if 'memory_palace' not in d:
                folder_missing[folder] += 1
        except Exception:
            folder_missing[folder] += 1
    
    return sorted(
        [(folder, count) for folder, count in folder_missing.items() if count > 0],
        key=lambda x: x[1],
        reverse=True
    )

def trigger_folder_generation(folder_rel: str, api_url: str = "http://localhost:8000") -> bool:
    """Trigger generation for a folder. Returns True if successful."""
    try:
        req = urllib.request.Request(
            f"{api_url}/api/bulk-sources/{folder_rel}",
            method="POST"
        )
        with urllib.request.urlopen(req, timeout=10) as resp:
            return resp.status == 200
    except Exception as e:
        print(f"      ❌ Failed to trigger: {e}")
        return False

def poll_folder_status(folder_rel: str, api_url: str = "http://localhost:8000", max_wait_secs: int = 3600*24) -> Optional[dict]:
    """Poll folder status until complete. Returns final status dict or None on timeout."""
    import time as time_module
    
    start_time = time_module.time()
    last_status = None
    last_print_time = start_time
    print_interval = 5  # Print every 5s of actual changes
    
    while True:
        elapsed = time_module.time() - start_time
        
        if elapsed > max_wait_secs:
            print(f"      ⏱️  Timeout after {elapsed:.0f}s")
            return None
        
        try:
            req = urllib.request.Request(f"{api_url}/api/bulk-sources/{folder_rel}")
            with urllib.request.urlopen(req, timeout=10) as resp:
                data = json.loads(resp.read().decode('utf-8'))
        except Exception as e:
            time_module.sleep(2)
            continue
        
        status = data.get('status', 'generating')
        done = data.get('done', 0)
        total = data.get('total', 0)
        failed = data.get('failed', 0)
        phase = data.get('phase', 0)
        
        # Print on state change or interval
        serialized = json.dumps(data, sort_keys=True)
        now = time_module.time()
        
        if serialized != last_status or (now - last_print_time) > print_interval:
            last_status = serialized
            last_print_time = now
            
            if phase == 1 and total > 0:
                pct = round(done / total * 100)
                stats = get_folder_stats(folder_rel)
                avg_time = stats.get("avg")
                
                avg_str = f" | {avg_time}s/note avg" if avg_time else ""
                eta_str = ""
                if avg_time and done > 0:
                    remaining = total - done
                    eta_secs = avg_time * remaining
                    eta_str = f" ~{int(eta_secs/60)}m ETA"
                
                bar = '█' * (pct // 5) + '░' * (20 - pct // 5)
                current = data.get('current_batch', [])
                current_str = f" • {current[0][:35]}" if current else ""
                
                print(f"      [{bar}] {pct}% ({done}/{total}){avg_str}{eta_str}{current_str}")
        
        if status in ['done', 'done_with_errors', 'cancelled']:
            stats = get_folder_stats(folder_rel)
            
            if status == 'done':
                icon = '✅'
            elif status == 'done_with_errors':
                icon = '⚠️ '
            else:
                icon = '❌'
            
            print(f"      {icon} {status.upper()}: {done}/{total} done, {failed} failed")
            
            if stats["count"] > 0:
                print(f"         • Avg time: {stats['avg']}s/note ({stats['count']} notes)")
                print(f"         • Min-Max: {stats['min']}s - {stats['max']}s")
            
            print(f"         • Total time: {elapsed/60:.1f}m")
            return data
        
        time_module.sleep(2)

def main():
    """Generate missing tabs for all folders with timing tracking."""
    print("\n" + "="*80)
    print("⚡  FAST BULK TAB GENERATION — All Folders")
    print("="*80)
    
    folders = find_all_folders_needing_tabs()
    
    if not folders:
        print("\n✅ All folders have 7-tabs generated!")
        return
    
    # Show summary
    print(f"\n📋 Found {len(folders)} top-level folders needing 7-tabs:\n")
    total_missing = 0
    for i, (folder, count) in enumerate(folders, 1):
        stats = get_folder_stats(folder)
        avg_str = f" | {stats['avg']}s/note avg" if stats["count"] > 0 else ""
        print(f"   {i:2}. {folder:45} {count:4} files{avg_str}")
        total_missing += count
    
    print(f"\n📊 Total files missing 7-tabs: {total_missing}")
    
    # Estimate total time
    if folders:
        avg_time = 120  # conservative estimate
        total_est_secs = total_missing * avg_time
        total_est_mins = total_est_secs / 60
        total_est_hours = total_est_mins / 60
        
        print(f"\n⏱️  Estimated time (at {avg_time}s/note): {total_est_hours:.1f}h ({int(total_est_mins)}m)")
    
    # Generate each folder
    print(f"\n🚀 Starting generation...\n")
    
    completed = []
    failed = []
    
    for i, (folder, count) in enumerate(folders, 1):
        print(f"\n   [{i}/{len(folders)}] {folder} ({count} files)")
        print(f"      Starting Phase 1 (7-tabs)...")
        
        if not trigger_folder_generation(folder):
            failed.append(folder)
            continue
        
        # Wait for completion
        final_status = poll_folder_status(folder)
        if final_status and final_status.get('status') in ['done', 'done_with_errors']:
            completed.append((folder, final_status))
        else:
            failed.append(folder)
    
    # Final summary
    print(f"\n" + "="*80)
    print("📈 GENERATION SUMMARY")
    print("="*80)
    
    print(f"\n✅ Completed: {len(completed)}/{len(folders)} folders")
    for folder, status in completed:
        done = status.get('done', 0)
        total = status.get('total', 0)
        failed_count = status.get('failed', 0)
        stats = get_folder_stats(folder)
        
        avg_str = f"| {stats['avg']}s/note avg" if stats["count"] > 0 else ""
        print(f"   • {folder:45} {done}/{total} done, {failed_count} failed {avg_str}")
    
    if failed:
        print(f"\n⚠️  Failed/Incomplete: {len(failed)}")
        for folder in failed:
            print(f"   • {folder}")
    
    # Overall stats
    all_stats = get_folder_stats()
    if all_stats["count"] > 0:
        print(f"\n📊 Overall Phase 1 Statistics:")
        print(f"   • Average: {all_stats['avg']}s/note")
        print(f"   • Total files processed: {all_stats['count']}")
        print(f"   • Total time spent: {all_stats['avg'] * all_stats['count'] / 60:.1f}m")

if __name__ == "__main__":
    main()
