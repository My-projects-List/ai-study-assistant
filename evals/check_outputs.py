"""Offline checks on the saved eval outputs (no LLM calls), run in CI.

Fails if any saved note is missing a tab or has structural problems (wrong option count,
bad correct-answer index, empty flashcard sides, under-filled tabs).
"""
import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent
sys.path.insert(0, str(ROOT.parent / "backend"))
from claude_generator import _ORDERED_TABS  # noqa: E402
from run_eval import structural_issues  # noqa: E402

failures = 0
outputs = sorted((ROOT / "outputs").glob("*.json"))
for path in outputs:
    content = json.loads(path.read_text())
    problems = [f"missing tab: {t}" for t in _ORDERED_TABS if not content.get(t)]
    problems += structural_issues(content)
    status = "ok" if not problems else "FAIL"
    print(f"{status}  {path.stem}" + "".join(f"\n      - {p}" for p in problems))
    failures += bool(problems)

if not outputs:
    sys.exit("no outputs found in evals/outputs")
print(f"\n{len(outputs) - failures}/{len(outputs)} notes pass")
sys.exit(1 if failures else 0)
