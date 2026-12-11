#!/usr/bin/env python3
"""
Export generated content for static deployment.

Run from the project root:
    python3 scripts/export_static.py

Then build and deploy:
    cd frontend && VITE_STATIC_MODE=true npm run build
    # upload dist/ to GitHub Pages or Netlify
"""
import json
import re
import shutil
from pathlib import Path

ROOT = Path(__file__).parent.parent
PDFS_DIR = ROOT / "pdfs"
CACHE_DIR = ROOT / "cache"
OUT_DIR = ROOT / "frontend" / "public" / "content"
ALLOWED = {".pdf", ".txt"}


def sanitize(name: str) -> str:
    """Remove characters that are invalid in URLs and Netlify filenames."""
    return re.sub(r'[?#]', '', name)


def sanitize_rel(rel: str) -> str:
    """Sanitize every component of a relative path."""
    p = Path(rel)
    return str(Path(*[sanitize(part) for part in p.parts]))


def build_children(base: Path, current: Path) -> list:
    items = []
    try:
        entries = sorted(current.iterdir(), key=lambda p: (p.is_file(), p.name.lower()))
    except PermissionError:
        return items
    for p in entries:
        if p.name.startswith("."):
            continue
        raw_rel = str(p.relative_to(base))
        if p.is_dir():
            # folder path doesn't need sanitization (folder names are safe)
            items.append({"type": "folder", "name": p.name, "path": raw_rel})
        elif p.suffix.lower() in ALLOWED:
            cache = CACHE_DIR / Path(raw_rel).with_suffix(".json")
            if cache.exists():
                # Store the sanitized path so the frontend fetches the right filename
                safe_rel = sanitize_rel(raw_rel)
                items.append({
                    "type": "pdf" if p.suffix.lower() == ".pdf" else "text",
                    "name": p.stem,          # display name keeps original chars
                    "path": safe_rel,        # URL path must be sanitized
                    "cached": True,
                })
    return items


def write_indexes(base: Path, current: Path, out_base: Path) -> int:
    """Recursively write an _index.json for every folder."""
    children = build_children(base, current)
    rel = str(current.relative_to(base)) if current != base else ""
    if rel:
        index_file = out_base / rel / "_index.json"
    else:
        index_file = out_base / "index.json"
    index_file.parent.mkdir(parents=True, exist_ok=True)
    index_file.write_text(json.dumps(children, indent=2))
    print(f"  index: {index_file.relative_to(out_base)!s} — {len(children)} items")

    count = 1
    for p in current.iterdir():
        if p.is_dir() and not p.name.startswith("."):
            count += write_indexes(base, p, out_base)
    return count


def main():
    if not PDFS_DIR.exists():
        print(f"No pdfs/ directory found at {PDFS_DIR}")
        return

    cache_files = list(CACHE_DIR.rglob("*.json")) if CACHE_DIR.exists() else []
    if not cache_files:
        print("No cached content found. Generate some content locally first.")
        return

    # Clean and recreate output dir
    if OUT_DIR.exists():
        shutil.rmtree(OUT_DIR)
    OUT_DIR.mkdir(parents=True)

    # Write index.json for root and every subfolder
    print("Writing folder indexes...")
    write_indexes(PDFS_DIR, PDFS_DIR, OUT_DIR)

    # Copy all cache files with sanitized destination paths (skip operational subdirs)
    SKIP_DIRS = {"_bulk_status"}
    print("\nCopying content files...")
    count = 0
    skipped = 0
    for cache_file in cache_files:
        rel = cache_file.relative_to(CACHE_DIR)
        if rel.parts[0] in SKIP_DIRS:
            skipped += 1
            continue
        safe_rel = Path(sanitize_rel(str(rel)))
        dest = OUT_DIR / safe_rel
        dest.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(cache_file, dest)
        if str(safe_rel) != str(rel):
            print(f"  {rel} → {safe_rel.name}")
        else:
            print(f"  {rel}")
        count += 1

    print(f"\nExported {count} content file(s) to frontend/public/content/")
    if skipped:
        print(f"Skipped {skipped} operational file(s) (_bulk_status, etc.)")
    print("\nNext steps:")
    print("  cd frontend")
    print("  VITE_STATIC_MODE=true npm run build")
    print("  Upload the dist/ folder to GitHub Pages or Netlify")


if __name__ == "__main__":
    main()
