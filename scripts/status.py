#!/usr/bin/env python3
"""Run from project root: python3 scripts/status.py"""
import json
from pathlib import Path

BASE = Path(__file__).parent.parent
CACHE = BASE / "cache"
STATUS_DIR = CACHE / "_bulk_status"
PDFS_DIR = BASE / "pdfs"

EXTRA_SOURCES = ['memory_palace', 'visual_map', 'story', 'mnemonics', 'cheat_sheet']

def file_is_complete(cache_file: Path) -> bool:
    try:
        d = json.loads(cache_file.read_text())
        fc = d.get('flashcards_sources', {})
        q  = d.get('quiz_sources', {})
        return all(len(fc.get(s, [])) >= 12 and len(q.get(s, [])) >= 12 for s in EXTRA_SOURCES)
    except Exception:
        return False

def cache_file_for(pdf_rel: str) -> Path:
    p = Path(pdf_rel)
    return CACHE / p.parent / (p.stem + '.json')

# ── Overall cache audit ───────────────────────────────────────────────────────
print("\n📂  Cache audit")
print("─" * 60)

all_pdfs = [f for f in PDFS_DIR.rglob('*') if f.suffix.lower() in ('.pdf', '.txt')]
total_files = len(all_pdfs)
has_7tabs = 0
fully_done = 0
missing_cs = []

for fp in all_pdfs:
    rel = str(fp.relative_to(PDFS_DIR))
    cf = cache_file_for(rel)
    if not cf.exists():
        continue
    try:
        d = json.loads(cf.read_text())
    except Exception:
        continue
    if 'memory_palace' not in d:
        continue
    has_7tabs += 1
    if not d.get('cheat_sheet'):
        missing_cs.append(fp.stem)
    if file_is_complete(cf):
        fully_done += 1

pct7 = round(has_7tabs / total_files * 100) if total_files else 0
pctf = round(fully_done / total_files * 100) if total_files else 0

print(f"  Total source files : {total_files}")
print(f"  7-tabs generated   : {has_7tabs}/{total_files} ({pct7}%)")
print(f"  Fully complete     : {fully_done}/{total_files} ({pctf}%)")
if missing_cs:
    print(f"  Missing cheat_sheet: {len(missing_cs)} files")
    for n in missing_cs[:5]:
        print(f"    - {n}")
    if len(missing_cs) > 5:
        print(f"    ... and {len(missing_cs) - 5} more")

# ── Bulk job statuses ─────────────────────────────────────────────────────────
if STATUS_DIR.exists():
    jobs = sorted(STATUS_DIR.glob('*.json'), key=lambda x: x.stat().st_mtime, reverse=True)
    if jobs:
        print(f"\n⚡  Bulk jobs")
        print("─" * 60)
        for f in jobs:
            try:
                d = json.loads(f.read_text())
            except Exception:
                continue
            total = d.get('total', 0)
            done  = d.get('done', 0)
            failed = d.get('failed', 0)
            status = d.get('status', '?')
            phase = d.get('phase', 0)
            phase_label = d.get('phase_label', '')
            pct = round(done / total * 100) if total else 0
            bar = '█' * (pct // 5) + '░' * (20 - pct // 5)

            icon = '🔄' if status == 'generating' else '✅' if status == 'done' else '⚠️'
            print(f"\n  {icon} {f.stem}")
            print(f"     [{bar}] {pct}%  {done}/{total} done  {failed} failed  [{status}]")
            if phase:
                print(f"     Phase {phase} ({phase_label})")
            if d.get('current_batch'):
                print(f"     Now: {', '.join(d['current_batch'][:3])}{'...' if len(d['current_batch']) > 3 else ''}")
            print(f"     Last: {d['log'][-1] if d.get('log') else '-'}")

print()
