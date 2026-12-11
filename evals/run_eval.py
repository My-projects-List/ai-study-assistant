"""Groundedness eval for Study Bot.

For every note in evals/notes/*.txt:
  1. generate the 7 tabs with the app's own pipeline (Claude only, no fallback),
  2. run structural checks on the quiz and flashcards,
  3. ask a separate judge model whether each quiz answer and flashcard is supported by the note.

Usage (from the repo root, with the backend virtualenv):
    backend/.venv/bin/python evals/run_eval.py            # reuse saved outputs when present
    backend/.venv/bin/python evals/run_eval.py --regen    # regenerate everything

Writes evals/outputs/<note>.json (generated tabs), evals/results/judgements.json and evals/results/REPORT.md.
"""
import argparse
import asyncio
import json
import os
import re
import subprocess
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parent
sys.path.insert(0, str(ROOT.parent / "backend"))
import claude_generator as gen  # noqa: E402

NOTES = ROOT / "notes"
OUTPUTS = ROOT / "outputs"
RESULTS = ROOT / "results"
JUDGE_MODEL = "claude-sonnet-5-5"  # a different, larger model than the generator (Haiku)

JUDGE_PROMPT = """You are checking study material generated from a source note.
For each numbered item, decide whether the SOURCE supports it:
- "supported": the source states it or it follows directly from the source.
- "partial": mostly right, but adds a specific detail (a number, name or claim) the source does not contain.
- "unsupported": contradicts the source or is not in it at all.
For quiz items, judge whether the marked correct answer is right according to the source.
Return ONLY a JSON array: [{{"id": <number>, "verdict": "supported|partial|unsupported", "reason": "<short reason>"}}]

SOURCE:
<<<
{source}
>>>

ITEMS:
{items}
"""


def structural_issues(content: dict) -> list[str]:
    issues = []
    quiz = content.get("quiz") or []
    for i, q in enumerate(quiz, 1):
        opts = q.get("options") or []
        if len(opts) != 4:
            issues.append(f"quiz {i}: {len(opts)} options (expected 4)")
        if len({o.strip().lower() for o in opts}) != len(opts):
            issues.append(f"quiz {i}: duplicate options")
        c = q.get("correct")
        if not isinstance(c, int) or not 0 <= c < len(opts):
            issues.append(f"quiz {i}: correct index {c!r} out of range")
        if not (q.get("explanation") or "").strip():
            issues.append(f"quiz {i}: no explanation")
    for i, f in enumerate(content.get("flashcards") or [], 1):
        if not (f.get("front") or "").strip() or not (f.get("back") or "").strip():
            issues.append(f"flashcard {i}: empty side")
    issues += gen.get_quality_issues(content)
    return issues


def judge_items(content: dict) -> list[dict]:
    items = []
    for q in content.get("quiz") or []:
        opts = q.get("options") or []
        c = q.get("correct")
        answer = opts[c] if isinstance(c, int) and 0 <= c < len(opts) else "?"
        items.append({"kind": "quiz", "text": f"Q: {q.get('question')} | Marked correct answer: {answer}"})
    for f in content.get("flashcards") or []:
        items.append({"kind": "flashcard", "text": f"Front: {f.get('front')} | Back: {f.get('back')}"})
    return items


def run_judge(source: str, items: list[dict]) -> list[dict]:
    numbered = "\n".join(f"{i}. [{it['kind']}] {it['text']}" for i, it in enumerate(items, 1))
    prompt = JUDGE_PROMPT.format(source=source, items=numbered)
    out = subprocess.run(
        [gen.find_claude(), "--model", JUDGE_MODEL, "--tools", "", "-p", prompt],
        capture_output=True, text=True, timeout=600,
        env={**os.environ, "MAX_THINKING_TOKENS": "0"},
    )
    if out.returncode != 0:
        raise RuntimeError(f"judge failed: {out.stderr[:300]}")
    raw = out.stdout.strip()
    raw = re.sub(r"^```(?:json)?\s*|\s*```$", "", raw)
    verdicts = json.loads(raw[raw.find("["): raw.rfind("]") + 1])
    by_id = {v["id"]: v for v in verdicts}
    return [{**it, **by_id.get(i, {"verdict": "missing", "reason": "judge skipped item"})}
            for i, it in enumerate(items, 1)]


async def generate(note: Path, regen: bool) -> tuple[dict, float | None]:
    path = OUTPUTS / f"{note.stem}.json"
    if path.exists() and not regen:
        return json.loads(path.read_text()), None
    gen.MODE = "claude"  # measure Claude itself, no silent fallback
    t0 = time.monotonic()
    content = await gen.generate_learning_content(note.read_text(), note.stem.replace("-", " "))
    secs = time.monotonic() - t0
    path.write_text(json.dumps(content, indent=1))
    return content, secs


def pct(n: int, d: int) -> str:
    return f"{100 * n / d:.0f}%" if d else "n/a"


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--regen", action="store_true", help="regenerate tabs even if outputs exist")
    args = ap.parse_args()
    OUTPUTS.mkdir(exist_ok=True)
    RESULTS.mkdir(exist_ok=True)

    rows, all_items = [], []
    for note in sorted(NOTES.glob("*.txt")):
        content, secs = asyncio.run(generate(note, args.regen))
        tabs = [t for t in gen._ORDERED_TABS if content.get(t)]
        issues = structural_issues(content)
        judged = run_judge(note.read_text(), judge_items(content))
        for j in judged:
            j["note"] = note.stem
        all_items += judged
        counts = {v: sum(j["verdict"] == v for j in judged) for v in ("supported", "partial", "unsupported")}
        rows.append({"note": note.stem, "tabs": len(tabs), "secs": secs, "issues": issues,
                     "items": len(judged), **counts})
        print(f"{note.stem}: tabs {len(tabs)}/7, items {len(judged)}, {counts}, issues {len(issues)}", flush=True)

    (RESULTS / "judgements.json").write_text(json.dumps(all_items, indent=1))

    total = len(all_items)
    sup = sum(j["verdict"] == "supported" for j in all_items)
    par = sum(j["verdict"] == "partial" for j in all_items)
    uns = sum(j["verdict"] == "unsupported" for j in all_items)
    full_tabs = sum(r["tabs"] == 7 for r in rows)
    timed = [r["secs"] for r in rows if r["secs"]]
    lines = [
        "# Eval report",
        "",
        f"Generator: `{gen.CLAUDE_MODEL}` via Claude Code CLI. Judge: `{JUDGE_MODEL}`. Notes: {len(rows)} "
        f"(`evals/notes/`, original text).",
        "",
        f"- **All 7 tabs generated:** {full_tabs}/{len(rows)} notes",
        f"- **Quiz answers + flashcards checked:** {total}",
        f"- **Supported by the source:** {sup} ({pct(sup, total)})",
        f"- **Partial (adds a detail not in the source):** {par} ({pct(par, total)})",
        f"- **Unsupported (wrong or invented):** {uns} ({pct(uns, total)})",
        f"- **Structural issues:** {sum(len(r['issues']) for r in rows)}",
    ]
    if timed:
        lines.append(f"- **Generation time:** median {sorted(timed)[len(timed) // 2]:.0f}s per note")
    lines += ["", "| Note | Tabs | Items | Supported | Partial | Unsupported | Structural issues |",
              "|---|---|---|---|---|---|---|"]
    for r in rows:
        lines.append(f"| {r['note']} | {r['tabs']}/7 | {r['items']} | {r['supported']} | {r['partial']} | "
                     f"{r['unsupported']} | {len(r['issues'])} |")
    bad = [j for j in all_items if j["verdict"] in ("unsupported", "partial")]
    if bad:
        lines += ["", "## Items not fully supported", ""]
        for j in bad:
            lines.append(f"- **{j['verdict']}** ({j['note']}, {j['kind']}): {j['text']}  \n  Judge: {j.get('reason', '')}")
    (RESULTS / "REPORT.md").write_text("\n".join(lines) + "\n")
    print(f"\nsupported {pct(sup, total)}, partial {pct(par, total)}, unsupported {pct(uns, total)} of {total} items")


if __name__ == "__main__":
    main()
