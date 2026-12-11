import asyncio
import json
import os
import queue
import re
import shutil
import subprocess
import threading
import urllib.request
from typing import Any, AsyncGenerator, Dict, List, Optional

# ── Generation backend toggle ─────────────────────────────────────────────────
# MODE options:
#   "ollama"        — Ollama only for everything
#   "claude"        — Claude CLI only for everything
#   "claude+ollama" — Phase 1 (7-tabs): Claude with Ollama fallback
#                     Phase 2 (sources): Ollama only
MODE = "claude+ollama"

OLLAMA_MODEL  = "qwen2.5:3b"
OLLAMA_URL    = "http://localhost:11434/api/generate"
CLAUDE_MODEL  = "claude-haiku-5-5"

# Per-phase backends (only used when MODE = "claude+ollama")
PHASE1_BACKEND = "claude"   # 7-tabs: Claude Haiku, falls back to Ollama on error
PHASE2_BACKEND = "claude"   # extra sources: Claude Haiku, falls back to Ollama on error

# ── Usage-limit backoff ───────────────────────────────────────────────────────
# When the Claude CLI reports a usage limit, the call raises an error prefixed
# with _USAGE_LIMIT_EXHAUSTED. _call_claude and generate_learning_content catch
# that prefix and wait before retrying (bulk runs keep going instead of failing).
_USAGE_LIMIT_EXHAUSTED = "USAGE_LIMIT_EXHAUSTED"   # sentinel prefix
_BACKOFF_WAITS_MINS = [8] * 23  # 23 retries, 8 minutes each (~3 hours total), then give up


def _is_usage_limit_error(e: BaseException) -> bool:
    """True when the Claude CLI reported a usage limit."""
    return _USAGE_LIMIT_EXHAUSTED in str(e)


_AUTH_PATTERNS = (
    "not logged in", "log in", "login", "authenticate",
    "unauthorized", "401", "please run", "no account",
    "oauth", "api key", "credentials", "sign in",
)

def _is_auth_error(text: str) -> bool:
    """True if the output looks like a login/auth failure rather than a usage limit."""
    low = text.lower()
    return any(p in low for p in _AUTH_PATTERNS)


def _extract_reset_time(text: str) -> str:
    """Extract reset time from Claude's usage-limit message.
    Handles 'resets at 11:10am America/Chicago' and 'resets 9:10pm (America/Chicago)'."""
    m = re.search(r'resets?(?:\s+at)?\s+([^\.\n·]+)', text, re.IGNORECASE)
    return m.group(1).strip() if m else ""


OLLAMA_SEMAPHORE_LIMIT = 4   # max concurrent Ollama requests (RAM-bound)

# Single global lock — Claude CLI can't handle concurrent sessions at all.
# Both priority (individual clicks) and bulk generation share this lock so only
# one subprocess runs at a time.
_cli_global_lock = None  # type: Optional[asyncio.Lock]
_ollama_semaphore = None


def _get_cli_global_lock() -> asyncio.Lock:
    global _cli_global_lock
    if _cli_global_lock is None:
        _cli_global_lock = asyncio.Lock()
    return _cli_global_lock


def _get_ollama_semaphore() -> asyncio.Semaphore:
    global _ollama_semaphore
    if _ollama_semaphore is None:
        _ollama_semaphore = asyncio.Semaphore(OLLAMA_SEMAPHORE_LIMIT)
    return _ollama_semaphore


# ── Ollama ────────────────────────────────────────────────────────────────────

def _run_ollama(prompt: str) -> str:
    payload = json.dumps({
        "model": OLLAMA_MODEL,
        "prompt": prompt,
        "stream": True,   # streaming avoids socket-read timeout stalls on large outputs
        "options": {"temperature": 0.3, "num_predict": 8192},
    }).encode()
    req = urllib.request.Request(
        OLLAMA_URL,
        data=payload,
        headers={"Content-Type": "application/json"},
        method="POST",
    )
    try:
        chunks: list[str] = []
        with urllib.request.urlopen(req, timeout=900) as resp:
            for raw_line in resp:
                line = raw_line.strip()
                if not line:
                    continue
                try:
                    obj = json.loads(line)
                except Exception:
                    continue
                token = obj.get("response", "")
                if token:
                    chunks.append(token)
                if obj.get("done"):
                    break
        text = "".join(chunks).strip()
    except Exception as e:
        raise RuntimeError(f"Ollama request failed: {e}")
    if not text:
        raise RuntimeError("Ollama returned empty response")
    return text


async def _call_ollama(prompt: str) -> str:
    async with _get_ollama_semaphore():
        return await asyncio.to_thread(_run_ollama, prompt)


# ── Claude CLI ────────────────────────────────────────────────────────────────

def find_claude() -> str:
    path = shutil.which("claude")
    if path:
        return path
    for c in [
        os.path.expanduser("~/.npm-global/bin/claude"),
        "/usr/local/bin/claude",
        "/opt/homebrew/bin/claude",
    ]:
        if os.path.isfile(c) and os.access(c, os.X_OK):
            return c
    raise RuntimeError("claude CLI not found. Install Claude Code and run 'claude login'.")


def _run_claude(claude: str, prompt: str) -> str:
    return _run_proc_with_retry(claude, prompt)


async def _call_claude(prompt: str, priority: bool = False) -> str:
    for _backoff_n in range(len(_BACKOFF_WAITS_MINS) + 1):
        try:
            async with _get_cli_global_lock():
                cli = find_claude()
                return await asyncio.to_thread(_run_claude, cli, prompt)
        except RuntimeError as e:
            if _is_usage_limit_error(e) and _backoff_n < len(_BACKOFF_WAITS_MINS):
                wait_mins = _BACKOFF_WAITS_MINS[_backoff_n]
                reset = _extract_reset_time(str(e))
                reset_str = f", resets {reset}" if reset else ""
                print(f"[claude] usage limit{reset_str} — waiting {wait_mins}m before retry {_backoff_n + 1}/{len(_BACKOFF_WAITS_MINS)}")
                await asyncio.sleep(wait_mins * 60)
                continue
            raise


# ── Unified entry point ───────────────────────────────────────────────────────

async def _call_llm(prompt: str, backend: str = '', priority: bool = False) -> str:
    """Route prompt to the right backend.

    backend='' → use MODE default
    backend='claude' → Claude only (no fallback)
    backend='claude+ollama' → Claude with Ollama fallback
    backend='ollama' → Ollama only
    priority=True → use priority Claude queue (for on-demand clicks, not bulk)
    """
    effective = backend or MODE
    if effective == "ollama":
        return await _call_ollama(prompt)
    if effective == "claude":
        return await _call_claude(prompt, priority=priority)
    if effective == "claude+ollama":
        try:
            return await _call_claude(prompt, priority=priority)
        except Exception as e:
            print(f"[llm] Claude CLI failed ({e}), falling back to Ollama")
            return await _call_ollama(prompt)
    raise RuntimeError(f"Unknown backend: {effective!r}")


async def _call_llm_phase1(prompt: str, priority: bool = False) -> str:
    """Phase 1 (7-tabs): Claude Haiku with Ollama fallback when MODE is claude+ollama."""
    if MODE == "claude+ollama":
        backend = "claude+ollama" if PHASE1_BACKEND == "claude" else PHASE1_BACKEND
        return await _call_llm(prompt, backend, priority=priority)
    return await _call_llm(prompt, priority=priority)


async def _call_llm_phase2(prompt: str) -> str:
    """Phase 2 (extra sources): use PHASE2_BACKEND when MODE is claude+ollama."""
    if MODE == "claude+ollama":
        return await _call_llm(prompt, PHASE2_BACKEND)
    return await _call_llm(prompt)


SCHEMA_TEMPLATE = """{
  "memory_palace": {
    "location": "vivid sensory location description",
    "rooms": [
      {
        "name": "room/area name",
        "concepts": ["concept1", "concept2"],
        "anchor": "what you see/smell/touch here",
        "absurd_element": "slightly absurd memorable detail"
      }
    ]
  },
  "flashcards": [
    {
      "front": "question or term",
      "back": "answer with specific numbers/stats",
      "tag": "subtopic"
    }
  ],
  "mnemonics": [
    {
      "type": "acronym",
      "acronym": "WORD",
      "expansion": "Each Word Stands For Concept",
      "for_concept": "what this helps remember"
    },
    {
      "type": "phrase",
      "phrase": "memorable sticky phrase",
      "for_concept": "what this helps remember"
    }
  ],
  "story": {
    "title": "engaging story title",
    "acts": [
      {
        "number": 1,
        "title": "Act title",
        "narrative": "2-3 paragraph story encoding concepts naturally",
        "concepts_encoded": ["concept1"],
        "is_twist": false
      }
    ]
  },
  "visual_map": {
    "comparison_table": {
      "title": "Comparison title",
      "headers": ["Aspect", "Option A", "Option B"],
      "rows": [
        {
          "aspect": "aspect name",
          "values": ["value A", "value B"],
          "winner": 0,
          "winner_note": "why this wins"
        }
      ]
    },
    "decision_grid": [
      {
        "scenario": "when this situation occurs",
        "recommendation": "use X",
        "reason": "because Y",
        "color": "amber"
      }
    ],
    "key_concepts": [
      {
        "concept": "concept name",
        "description": "one-sentence description",
        "color": "amber"
      }
    ]
  },
  "quiz": [
    {
      "question": "specific question testing numbers/edge cases",
      "options": ["A", "B", "C", "D"],
      "correct": 0,
      "explanation": "why correct + why others wrong"
    }
  ],
  "cheat_sheet": {
    "one_sentence_summary": "single most important takeaway",
    "bullets": [
      {"text": "key point", "emphasis": true}
    ],
    "numbers_to_remember": ["stat 1: meaning"],
    "mental_model": "the key metaphor for this topic"
  }
}"""


MAX_CONTENT_CHARS = 40_000   # ~10k tokens — keeps prompts fast and within model limits

# Tabs emitted in this order: fastest-to-generate first so user sees useful content ASAP
_ORDERED_TABS = ['cheat_sheet', 'mnemonics', 'story', 'flashcards', 'quiz', 'visual_map', 'memory_palace']


def _quality_issues_by_tab(content: Dict[str, Any]) -> Dict[str, List[str]]:
    """Heuristic quality checks to catch under-filled tabs from weaker model outputs."""
    issues: Dict[str, List[str]] = {}

    cheat = content.get("cheat_sheet") if isinstance(content, dict) else None
    if not isinstance(cheat, dict):
        issues.setdefault("cheat_sheet", []).append("missing cheat_sheet object")
    else:
        bullets = cheat.get("bullets") if isinstance(cheat.get("bullets"), list) else []
        numbers = cheat.get("numbers_to_remember") if isinstance(cheat.get("numbers_to_remember"), list) else []
        if len(bullets) < 6:
            issues.setdefault("cheat_sheet", []).append(f"cheat_sheet.bullets has {len(bullets)} (<6)")
        if len(numbers) < 3:
            issues.setdefault("cheat_sheet", []).append(f"cheat_sheet.numbers_to_remember has {len(numbers)} (<3)")

    flashcards = content.get("flashcards") if isinstance(content, dict) else None
    if not isinstance(flashcards, list) or len(flashcards) < 8:
        issues.setdefault("flashcards", []).append(
            f"flashcards has {len(flashcards) if isinstance(flashcards, list) else 0} (<8)"
        )

    quiz = content.get("quiz") if isinstance(content, dict) else None
    if not isinstance(quiz, list) or len(quiz) < 8:
        issues.setdefault("quiz", []).append(f"quiz has {len(quiz) if isinstance(quiz, list) else 0} (<8)")

    mnemonics = content.get("mnemonics") if isinstance(content, dict) else None
    if not isinstance(mnemonics, list) or len(mnemonics) < 3:
        issues.setdefault("mnemonics", []).append(
            f"mnemonics has {len(mnemonics) if isinstance(mnemonics, list) else 0} (<3)"
        )

    story = content.get("story") if isinstance(content, dict) else None
    acts = story.get("acts") if isinstance(story, dict) and isinstance(story.get("acts"), list) else []
    if len(acts) < 4:
        issues.setdefault("story", []).append(f"story.acts has {len(acts)} (<4)")

    visual = content.get("visual_map") if isinstance(content, dict) else None
    rows = []
    concepts = []
    if isinstance(visual, dict):
        table = visual.get("comparison_table")
        if isinstance(table, dict) and isinstance(table.get("rows"), list):
            rows = table.get("rows", [])
        if isinstance(visual.get("key_concepts"), list):
            concepts = visual.get("key_concepts", [])
    if len(rows) < 3:
        issues.setdefault("visual_map", []).append(f"visual_map.comparison_table.rows has {len(rows)} (<3)")
    if len(concepts) < 3:
        issues.setdefault("visual_map", []).append(f"visual_map.key_concepts has {len(concepts)} (<3)")

    palace = content.get("memory_palace") if isinstance(content, dict) else None
    rooms = palace.get("rooms") if isinstance(palace, dict) and isinstance(palace.get("rooms"), list) else []
    if len(rooms) < 2:
        issues.setdefault("memory_palace", []).append(f"memory_palace.rooms has {len(rooms)} (<2)")

    return issues


def get_quality_issues(content: Dict[str, Any]) -> List[str]:
    by_tab = _quality_issues_by_tab(content)
    out: List[str] = []
    for tab, msgs in by_tab.items():
        for msg in msgs:
            out.append(f"{tab}: {msg}")
    return out


def _repair_prompt_for_quality(title: str, content: Dict[str, Any], issues: Dict[str, List[str]]) -> str:
    issue_lines = "\n".join(f"- {tab}: {', '.join(msgs)}" for tab, msgs in issues.items())
    current = json.dumps(content, ensure_ascii=False)
    return f"""You are repairing low-quality learning content for "{title}".

Return ONLY one valid JSON object matching this schema:
{SCHEMA_TEMPLATE}

Fix these quality issues:
{issue_lines}

Hard minimums:
- cheat_sheet.bullets: 6-10 bullets
- cheat_sheet.numbers_to_remember: 3-5 items when possible from the source
- flashcards: at least 8 (target 12)
- quiz: at least 8 (target 10)
- mnemonics: at least 3
- story.acts: at least 4 (target 5)
- visual_map.comparison_table.rows: at least 3
- visual_map.key_concepts: at least 3
- memory_palace.rooms: at least 2

Keep strong existing content where possible, improve weak tabs, and stay factual.

Current content JSON:
{current}
"""


def _parse_tab_wrapped_or_json(raw: str) -> Dict[str, Any]:
    raw = (raw or "").strip()
    tab_re = re.compile(r'<TAB:(\w+)>(.*?)</TAB:\1>', re.DOTALL)
    parsed_tabs: Dict[str, Any] = {}
    for m in tab_re.finditer(raw):
        parsed_tabs[m.group(1)] = json.loads(m.group(2).strip())
    if parsed_tabs:
        return parsed_tabs

    if raw.startswith("```"):
        raw = re.sub(r"^```(?:json)?\s*", "", raw)
        raw = re.sub(r"\s*```$", "", raw.strip())
    start = raw.find("{")
    if start == -1:
        raise RuntimeError("No JSON object found in response")
    depth = 0
    end = -1
    for i, ch in enumerate(raw[start:], start):
        if ch == '{':
            depth += 1
        elif ch == '}':
            depth -= 1
            if depth == 0:
                end = i + 1
                break
    if end == -1:
        raise RuntimeError("Incomplete JSON object — model output was truncated")
    return json.loads(raw[start:end])


async def ensure_quality_standards(content: Dict[str, Any], title: str, priority: bool = False) -> Dict[str, Any]:
    """Try to auto-repair low-quality tabs with one targeted retry pass."""
    issues = _quality_issues_by_tab(content)
    if not issues:
        return content

    print(f"[quality] repairing low-quality tabs for {title}: {list(issues.keys())}")
    prompt = _repair_prompt_for_quality(title, content, issues)
    try:
        repaired_raw = await _call_llm_phase1(prompt, priority=priority)
        repaired = _parse_tab_wrapped_or_json(repaired_raw)
    except Exception as e:
        print(f"[quality] repair pass failed for {title}: {e}")
        return content

    # Replace only tabs that had issues, and only when repaired tab is present.
    merged = dict(content)
    for tab in issues.keys():
        if tab in repaired and repaired[tab]:
            merged[tab] = repaired[tab]

    return merged


def build_streaming_prompt(content: str, title: str) -> str:
    if len(content) > MAX_CONTENT_CHARS:
        content = content[:MAX_CONTENT_CHARS] + "\n\n[Content truncated for length — cover what's present above]"
    return f"""You are an expert learning architect. Create a complete interactive learning system for: "{title}".

Output EXACTLY 7 sections in this order. Each section MUST start with <TAB:name> on its own line and end with </TAB:name> on its own line. Output ONLY these sections — no intro, no outro, no markdown fences. Valid JSON only inside each section.

<TAB:cheat_sheet>
{{"one_sentence_summary": "single most important takeaway", "bullets": [{{"text": "key insight", "emphasis": true}}], "numbers_to_remember": ["42ms: what it means"], "mental_model": "the metaphor that makes this click"}}
</TAB:cheat_sheet>
<TAB:mnemonics>
[{{"type": "acronym", "acronym": "WORD", "expansion": "Each Word Stands For Concept", "for_concept": "what it encodes"}}, {{"type": "phrase", "phrase": "sticky memorable phrase", "for_concept": "what it encodes"}}]
</TAB:mnemonics>
<TAB:story>
{{"title": "story title", "acts": [{{"number": 1, "title": "act title", "narrative": "2-3 paragraphs encoding concepts naturally", "concepts_encoded": ["concept1"], "is_twist": false}}, {{"number": 5, "title": "The Twist", "narrative": "genuine surprise that reframes everything", "concepts_encoded": ["key insight"], "is_twist": true}}]}}
</TAB:story>
<TAB:flashcards>
[{{"front": "specific question with numbers", "back": "precise answer", "tag": "subtopic"}}]
</TAB:flashcards>
<TAB:quiz>
[{{"question": "question testing edge cases", "options": ["A", "B", "C", "D"], "correct": 0, "explanation": "why correct + why others wrong"}}]
</TAB:quiz>
<TAB:visual_map>
{{"comparison_table": {{"title": "X vs Y", "headers": ["Aspect", "X", "Y"], "rows": [{{"aspect": "name", "values": ["val A", "val B"], "winner": 0, "winner_note": "why"}}]}}, "decision_grid": [{{"scenario": "when X occurs", "recommendation": "use Y", "reason": "because Z", "color": "amber"}}], "key_concepts": [{{"concept": "Term", "description": "one sentence", "color": "blue"}}]}}
</TAB:visual_map>
<TAB:memory_palace>
{{"location": "vivid memorable location", "rooms": [{{"name": "room name", "concepts": ["concept1", "concept2"], "anchor": "what you sense here", "absurd_element": "memorable weird detail"}}]}}
</TAB:memory_palace>

Grounding (most important):
- Every fact in the cheat sheet, flashcards and quiz must come from the Content below.
- Do not add names, dates, numbers, products or claims that the Content does not contain, even if you know them.
- If the Content has few numbers, test concepts and trade-offs instead of inventing figures.
- A quiz answer may combine facts from the Content, but must not need outside knowledge.

Hard requirements:
- cheat_sheet: 8-10 bullets, emphasis=true for the 3 most critical only
- cheat_sheet.numbers_to_remember: 3-5 concrete numbers/thresholds/formulas when the source contains them
- mnemonics: at least 2 acronyms + 1 phrase
- story: exactly 5 acts, act 5 must have is_twist=true with a genuine twist
- flashcards: exactly 12 cards with specific facts from the Content
- quiz: exactly 10 questions testing edge cases and the Content's numbers
- visual_map.comparison_table: 5-8 rows; winner 0=first wins, 1=second wins, -1=tie
- visual_map.decision_grid: 4-5 scenarios; color only "amber","blue","green","purple"
- visual_map.key_concepts: 5-6 concepts; same color constraint
- memory_palace: 3-5 rooms, each 2-3 concepts with vivid sensory anchors

Content:
{content}"""



def _parse_json_array(raw: str) -> list:
    raw = raw.strip()
    if raw.startswith("```"):
        raw = re.sub(r"^```(?:json)?\s*", "", raw)
        raw = re.sub(r"\s*```$", "", raw.strip())
    start = raw.find("[")
    end = raw.rfind("]") + 1
    if start != -1 and end > start:
        raw = raw[start:end]
    return json.loads(raw)


def source_to_text(source: str, cached: Dict[str, Any], original_text: str) -> tuple[str, str]:
    """Return (context_text, source_label) for a given source key."""
    if source == "memory_palace":
        return json.dumps(cached.get("memory_palace", {}), indent=2), "Memory Palace"
    if source == "visual_map":
        return json.dumps(cached.get("visual_map", {}), indent=2), "Visual Map"
    if source == "story":
        return json.dumps(cached.get("story", {}), indent=2), "Story"
    if source == "mnemonics":
        return json.dumps(cached.get("mnemonics", []), indent=2), "Mnemonics"
    if source == "cheat_sheet":
        return json.dumps(cached.get("cheat_sheet", {}), indent=2), "Cheat Sheet"
    text = original_text
    if len(text) > MAX_CONTENT_CHARS:
        text = text[:MAX_CONTENT_CHARS] + "\n\n[Content truncated]"
    return text, "General"


_FLASHCARD_INSTRUCTIONS: Dict[str, str] = {
    "memory_palace": """You are given a Memory Palace for this topic (rooms, anchors, concepts, absurd elements).
Generate flashcards that TEST KNOWLEDGE OF THE MEMORY PALACE ITSELF:
- "What room encodes [concept]?" → the room name and anchor
- "What is the absurd element in [room]?" → the absurd_element value
- "Which room would you visit to recall [concept]?" → room name + anchor
- "What concepts are anchored in [room]?" → the concept list
Questions must reference SPECIFIC rooms, anchors, and absurd elements from the data below. Do NOT generate generic topic flashcards.""",

    "visual_map": """You are given a Visual Map for this topic (comparison table, decision grid, key concepts).
Generate flashcards that TEST THE VISUAL MAP CONTENT SPECIFICALLY:
- From the comparison table: "Which option wins on [aspect]?" → the winner + winner_note
- From the decision grid: "When [scenario], what should you use?" → recommendation + reason
- From key concepts: "What is [concept]?" → description
Questions must reference SPECIFIC rows, scenarios, and concepts from the data below. Do NOT generate generic topic flashcards.""",

    "story": """You are given a Story for this topic (5 acts, each encoding specific concepts).
Generate flashcards that TEST THE STORY CONTENT SPECIFICALLY:
- "What happens in Act [N] of [story title]?" → summarise the narrative
- "Which act encodes [concept]?" → the act number and title
- "What is the twist in the final act?" → the is_twist act's narrative
- "What concepts are encoded in Act [N]?" → the concepts_encoded list
Questions must reference SPECIFIC acts, titles, and encoded concepts from the data below. Do NOT generate generic topic flashcards.""",

    "mnemonics": """You are given a set of Mnemonics for this topic (acronyms and phrases).
Generate flashcards that TEST THE MNEMONICS THEMSELVES:
- For acronyms: "What does [ACRONYM] stand for?" → the expansion
- For acronyms: "Which mnemonic helps remember [concept]?" → the acronym + expansion
- For phrases: "What does the phrase '[phrase]' help you remember?" → the for_concept value
- "Recite the mnemonic for [concept]." → the acronym or phrase
Questions must use EXACT acronyms and phrases from the data below. Do NOT invent new mnemonics.""",

    "cheat_sheet": """You are given a Cheat Sheet for this topic (summary, bullets, numbers, mental model).
Generate flashcards that TEST THE CHEAT SHEET CONTENT:
- From numbers_to_remember: "What is the significance of [number/stat]?" → the meaning
- From bullets: "True or False: [bullet text]" or a direct question about a bullet point
- "What is the one-sentence summary of this topic?" → one_sentence_summary
- "What is the mental model for this topic?" → mental_model value
Questions must reference SPECIFIC bullets, numbers, and the mental model from the data below. Do NOT generate generic topic flashcards.""",
}

_QUIZ_INSTRUCTIONS: Dict[str, str] = {
    "memory_palace": """You are given a Memory Palace for this topic (rooms, anchors, concepts, absurd elements).
Generate quiz questions that TEST KNOWLEDGE OF THE MEMORY PALACE:
- Which room contains [concept]?
- What anchor is used in [room]?
- What absurd element appears in [room]?
- Which concepts are stored in [room]?
All questions and correct answers must reference SPECIFIC rooms, anchors, absurd elements, and concepts from the data below.""",

    "visual_map": """You are given a Visual Map (comparison table, decision grid, key concepts).
Generate quiz questions that TEST THE VISUAL MAP:
- Which option wins on [aspect from comparison table]? (options = the two being compared + distractors)
- In what scenario should you choose [recommendation from decision grid]?
- What is [concept from key_concepts]?
All questions must reference SPECIFIC rows, scenarios, and concepts from the data below.""",

    "story": """You are given a Story (acts with narratives and encoded concepts).
Generate quiz questions that TEST THE STORY:
- What happens in Act [N]?
- Which act encodes [concept]?
- What is the twist in the story?
- In the story, what does [character/event] represent?
All questions must reference SPECIFIC acts, narratives, and concepts from the data below.""",

    "mnemonics": """You are given a set of Mnemonics (acronyms and phrases).
Generate quiz questions that TEST THE MNEMONICS:
- What does [ACRONYM] stand for? (options are different expansions)
- Which letter in [ACRONYM] stands for [word]?
- The phrase "[phrase]" helps remember what?
- Which mnemonic covers [concept]?
All questions must use EXACT acronyms and phrases from the data below.""",

    "cheat_sheet": """You are given a Cheat Sheet (summary, bullets, numbers, mental model).
Generate quiz questions that TEST THE CHEAT SHEET:
- What does [number/stat] represent?
- Which of these is NOT a key bullet point?
- What is the one-sentence summary?
- What is the mental model for this topic?
All questions must reference SPECIFIC bullets, numbers, and the mental model from the data below.""",
}

_SCHEMA_FC = '[{"front": "question", "back": "answer with specific details", "tag": "subtopic"}]'
_SCHEMA_QUIZ = '[{"question": "...", "options": ["A", "B", "C", "D"], "correct": 0, "explanation": "why correct + why others wrong"}]'


def _build_flashcard_prompt(source: str, source_text: str, title: str, existing_fronts: List[str], count: int) -> str:
    existing_str = "\n".join(f"- {f}" for f in existing_fronts) if existing_fronts else "(none yet)"
    if source in _FLASHCARD_INSTRUCTIONS:
        instruction = _FLASHCARD_INSTRUCTIONS[source]
        return f"""{instruction}

Topic: "{title}"

Source data:
{source_text}

Already covered (DO NOT duplicate these questions):
{existing_str}

Generate exactly {count} flashcards. Return ONLY a JSON array, no markdown, no prose:
{_SCHEMA_FC}"""
    else:
        return f"""Generate {count} flashcards for "{title}" based on the source text below.
Cover facts, numbers, comparisons, and key concepts from the text.

Source text:
{source_text}

Already covered (DO NOT duplicate):
{existing_str}

Return ONLY a JSON array, no markdown, no prose:
{_SCHEMA_FC}"""


def _build_quiz_prompt(source: str, source_text: str, title: str, existing_questions: List[str], count: int) -> str:
    existing_str = "\n".join(f"- {q}" for q in existing_questions) if existing_questions else "(none yet)"
    if source in _QUIZ_INSTRUCTIONS:
        instruction = _QUIZ_INSTRUCTIONS[source]
        return f"""{instruction}

Topic: "{title}"

Source data:
{source_text}

Already covered (DO NOT duplicate):
{existing_str}

Generate exactly {count} questions. "correct" is the 0-based index of the right answer.
Return ONLY a JSON array, no markdown, no prose:
{_SCHEMA_QUIZ}"""
    else:
        return f"""Generate {count} multiple-choice quiz questions for "{title}" from the source text below.
Test specific numbers, comparisons, and key facts.

Source text:
{source_text}

Already covered (DO NOT duplicate):
{existing_str}

"correct" is the 0-based index. Return ONLY a JSON array, no markdown, no prose:
{_SCHEMA_QUIZ}"""


async def generate_more_flashcards(
    source_text: str, source: str, title: str, existing_fronts: List[str], count: int
) -> List[Dict[str, Any]]:
    prompt = _build_flashcard_prompt(source, source_text, title, existing_fronts, count)
    raw = await _call_llm_phase2(prompt)
    try:
        return _parse_json_array(raw)
    except Exception:
        retry_prompt = (
            prompt
            + "\n\nIMPORTANT: Return ONLY strict valid JSON array. No trailing commas, no comments, no markdown."
        )
        retry_raw = await _call_llm_phase2(retry_prompt)
        return _parse_json_array(retry_raw)


async def generate_more_quiz(
    source_text: str, source: str, title: str, existing_questions: List[str], count: int
) -> List[Dict[str, Any]]:
    prompt = _build_quiz_prompt(source, source_text, title, existing_questions, count)
    raw = await _call_llm_phase2(prompt)
    try:
        return _parse_json_array(raw)
    except Exception:
        retry_prompt = (
            prompt
            + "\n\nIMPORTANT: Return ONLY strict valid JSON array. No trailing commas, no comments, no markdown."
        )
        retry_raw = await _call_llm_phase2(retry_prompt)
        return _parse_json_array(retry_raw)


async def ask_ai(content: Dict[str, Any], title: str, question: str, history: List[Dict[str, str]]) -> str:
    context = json.dumps(content, indent=2)
    if len(context) > 30_000:
        context = context[:30_000] + "\n... [truncated]"
    history_str = ""
    if history:
        history_str = "\nPrevious conversation:\n" + "\n".join(
            f"{'Student' if m['role'] == 'user' else 'Assistant'}: {m['content']}"
            for m in history[-8:]
        ) + "\n"
    prompt = f"""You are a study assistant helping a student understand "{title}".

Here is the complete learning content generated for this topic:
{context}
{history_str}
Student question: {question}

Answer helpfully and concisely. Reference specific content (flashcards, quiz answers, story details, memory palace rooms, etc.) when relevant. Use markdown formatting."""

    raw = await _call_llm_phase2(prompt)
    return raw.strip()


import time as _time

# The prompt contains untrusted document text, so the CLI runs in plain print mode
# with every tool disabled: the model can only return text, never act.
_CLI_FLAGS = ["--model", CLAUDE_MODEL, "--tools", ""]
_CLI_ATTEMPTS = 2          # one retry for silent failures (e.g. a busy session)
_CLI_RETRY_WAIT_S = 8


def _limit_message(text: str) -> bool:
    low = text.lower()
    return len(text) < 400 and "limit" in low and (
        "hit your" in low or "resets" in low or "session limit" in low
    )


def _check_cli_output(out: str, err: str) -> None:
    """Raise a clear error for auth failures and usage limits."""
    for text in (err, out):
        if text and _is_auth_error(text) and len(text) < 400:
            raise RuntimeError(f"Claude CLI not logged in: {text[:300]}\nRun 'claude login' to fix.")
        if text and _limit_message(text):
            raise RuntimeError(f"{_USAGE_LIMIT_EXHAUSTED}: {text[:200]}")


def _run_proc_with_retry(cli: str, prompt: str) -> str:
    """Run the Claude CLI once (plus one retry on a silent failure) and return stdout."""
    for attempt in range(_CLI_ATTEMPTS):
        if attempt:
            print(f"[claude] silent failure, retry {attempt}/{_CLI_ATTEMPTS - 1}")
            _time.sleep(_CLI_RETRY_WAIT_S)
        proc = subprocess.Popen(
            [cli, *_CLI_FLAGS, "-p", prompt],
            stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True,
            env={**os.environ, "MAX_THINKING_TOKENS": "0"},
        )
        try:
            stdout, stderr = proc.communicate(timeout=600)
        except subprocess.TimeoutExpired:
            proc.kill(); proc.communicate()
            raise RuntimeError("Claude CLI timed out after 10 minutes")
        except BaseException:
            proc.kill(); proc.communicate()
            raise
        out, err = stdout.strip(), stderr.strip()
        _check_cli_output(out, err)
        if proc.returncode == 0 and out:
            return stdout
        if err:
            raise RuntimeError(f"claude CLI failed (exit {proc.returncode}): {err[:500]}")
    raise RuntimeError("claude CLI failed with no output (the session may be busy). Try again.")


_TAB_BLOCK_RE = re.compile(r'<TAB:(\w+)>(.*?)</TAB:\1>', re.DOTALL)


def _iter_cli_text(proc: subprocess.Popen, errors: list):
    """Yield chunks of model text from `claude -p --output-format stream-json`.

    Plain `-p` output arrives only when the response is finished; stream-json with
    partial messages delivers text deltas as they are generated, so tabs can be parsed
    and shown one at a time. Error results (auth, usage limits) are collected in `errors`.
    """
    for raw in iter(proc.stdout.readline, ''):
        try:
            ev = json.loads(raw)
        except json.JSONDecodeError:
            continue
        kind = ev.get('type')
        if kind == 'stream_event':
            delta = ev.get('event', {}).get('delta', {})
            if delta.get('type') == 'text_delta':
                yield delta.get('text', '')
        elif kind == 'result' and ev.get('is_error'):
            errors.append(str(ev.get('result') or ev.get('error') or 'unknown CLI error'))


def _parse_tab_json(raw: str):
    raw = raw.strip()
    if raw.startswith("```"):
        raw = re.sub(r"^```(?:json)?\s*", "", raw)
        raw = re.sub(r"\s*```$", "", raw)
    start = min((i for i in (raw.find("{"), raw.find("[")) if i != -1), default=0)
    obj, _ = json.JSONDecoder().raw_decode(raw[start:])  # ignore any text after the JSON value
    return obj


def _stream_tabs_thread(cli: str, prompt: str, result_q: queue.Queue) -> None:
    """Run the Claude CLI and emit each tab to result_q as soon as its </TAB:x> tag arrives.

    Scans the accumulated text for complete <TAB:x>...</TAB:x> blocks, so it works
    whatever the line layout. Retries once on a silent failure, skipping tabs already sent.
    """
    seen: set = set()  # persists across the retry
    env = {**os.environ, "MAX_THINKING_TOKENS": "0"}  # no thinking: first tab in seconds
    for attempt in range(_CLI_ATTEMPTS):
        if attempt:
            print(f"[claude] stream: silent failure, retry {attempt}/{_CLI_ATTEMPTS - 1}")
            _time.sleep(_CLI_RETRY_WAIT_S)
        proc = subprocess.Popen(
            [cli, *_CLI_FLAGS, "--output-format", "stream-json", "--verbose",
             "--include-partial-messages", "-p", prompt],
            stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, env=env,
        )
        text, pos = '', 0
        cli_errors: list[str] = []
        try:
            for chunk in _iter_cli_text(proc, cli_errors):
                text += chunk
                while (m := _TAB_BLOCK_RE.search(text, pos)):
                    pos = m.end()
                    tab = m.group(1)
                    if tab in seen:
                        continue
                    try:
                        data = _parse_tab_json(m.group(2))
                    except json.JSONDecodeError as e:
                        print(f"[stream] JSON parse error in {tab}: {e}")
                        continue
                    seen.add(tab)
                    result_q.put(('tab', tab, data))
        except Exception as e:
            proc.kill()
            result_q.put(('error', str(e), None))
            return

        _, stderr_data = proc.communicate()
        err = (stderr_data or '').strip()
        if seen:
            result_q.put(('done', None, None))
            return
        try:
            _check_cli_output('\n'.join(cli_errors), err)
        except RuntimeError as e:
            result_q.put(('error', str(e), None))
            return
        if err or cli_errors:
            msg = err or '; '.join(cli_errors)
            result_q.put(('error', f"claude CLI failed (exit {proc.returncode}): {msg[:500]}", None))
            return
    result_q.put(('error', "claude CLI returned no tabs (the session may be busy). Try again.", None))


async def _ollama_tabs(content: str, title: str) -> AsyncGenerator[tuple, None]:
    """Generate all tabs with the local Ollama model and yield them in display order."""
    raw = await _call_ollama(build_streaming_prompt(content, title))
    raw = raw.strip()

    tab_re = re.compile(r'<TAB:(\w+)>(.*?)</TAB:\1>', re.DOTALL)
    parsed_any = False
    parsed_tabs: Dict[str, Any] = {}
    for m in tab_re.finditer(raw):
        try:
            parsed_tabs[m.group(1)] = json.loads(m.group(2).strip())
            parsed_any = True
        except json.JSONDecodeError:
            continue

    if parsed_any:
        for tab in _ORDERED_TABS:
            if tab in parsed_tabs and parsed_tabs[tab]:
                yield (tab, parsed_tabs[tab])
        return

    # Fallback for models that return one JSON object instead of tab wrappers.
    if raw.startswith("```"):
        raw = re.sub(r"^```(?:json)?\s*", "", raw)
        raw = re.sub(r"\s*```$", "", raw.strip())

    start = raw.find("{")
    if start == -1:
        raise RuntimeError("No tab-wrapped output or JSON object found in response")

    depth = 0
    end = -1
    for i, ch in enumerate(raw[start:], start):
        if ch == '{':
            depth += 1
        elif ch == '}':
            depth -= 1
            if depth == 0:
                end = i + 1
                break
    if end == -1:
        raise RuntimeError("Incomplete JSON object — model output was truncated")

    data = json.loads(raw[start:end])
    for tab in _ORDERED_TABS:
        if tab in data and data[tab]:
            yield (tab, data[tab])
    return


async def _claude_tabs(content: str, title: str, only: Optional[List[str]] = None) -> AsyncGenerator[tuple, None]:
    """Stream tabs from the Claude CLI as each one completes (optionally only some tabs)."""
    prompt = build_streaming_prompt(content, title)
    if only:
        prompt += (
            "\n\nIMPORTANT: output ONLY these tabs, in the same <TAB:name>...</TAB:name> format, "
            f"with strictly valid JSON inside: {', '.join(only)}"
        )
    cli = find_claude()

    async with _get_cli_global_lock():
        result_q: queue.Queue = queue.Queue()
        t = threading.Thread(
            target=_stream_tabs_thread,
            args=(cli, prompt, result_q),
            daemon=True,
        )
        t.start()
        try:
            while True:
                kind, a, b = await asyncio.to_thread(result_q.get)
                if kind == 'tab':
                    yield (a, b)
                elif kind == 'error':
                    raise RuntimeError(a)
                else:  # 'done'
                    break
        finally:
            t.join(timeout=15)


async def generate_learning_content_streaming(
    content: str, title: str, priority: bool = False
) -> AsyncGenerator[tuple, None]:
    """Async generator: yields (tab_name, tab_data) as each tab completes.

    MODE "ollama" uses only the local model. MODE "claude+ollama" streams from Claude
    and, if Claude fails before any tab arrives, regenerates everything with Ollama.
    """
    if MODE == "ollama":
        async for item in _ollama_tabs(content, title):
            yield item
        return
    got: set = set()
    try:
        async for item in _claude_tabs(content, title):
            got.add(item[0])
            yield item
    except RuntimeError as e:
        if MODE != "claude+ollama" or got:
            raise
        print(f"[llm] Claude failed ({e}), falling back to Ollama for '{title}'")
        async for item in _ollama_tabs(content, title):
            yield item
        return
    # A tab can be dropped when the model writes invalid JSON for it: ask once more,
    # from the same source text, for just the missing tabs.
    missing = [t for t in _ORDERED_TABS if t not in got]
    if missing:
        print(f"[llm] retrying missing tabs {missing} for '{title}'")
        try:
            async for item in _claude_tabs(content, title, only=missing):
                if item[0] in missing and item[0] not in got:
                    got.add(item[0])
                    yield item
        except RuntimeError as e:
            print(f"[llm] missing-tab retry failed for '{title}': {e}")


async def generate_learning_content(content: str, title: str, priority: bool = False) -> Dict[str, Any]:
    """Collect all streaming tabs and return as a dict. Used by bulk generation and regen-tab.

    Quality repair is intentionally NOT run here — it doubles generation time per file.
    Bulk runs a dedicated Phase 3 quality sweep after all files are generated.
    """
    for _backoff_n in range(len(_BACKOFF_WAITS_MINS) + 1):
        try:
            result: Dict[str, Any] = {}
            async for tab_name, tab_data in generate_learning_content_streaming(content, title, priority=priority):
                result[tab_name] = tab_data
            if not result:
                raise RuntimeError("No tabs generated — model returned empty output")
            return result
        except RuntimeError as e:
            if _is_usage_limit_error(e) and _backoff_n < len(_BACKOFF_WAITS_MINS):
                wait_mins = _BACKOFF_WAITS_MINS[_backoff_n]
                reset = _extract_reset_time(str(e))
                reset_str = f", resets {reset}" if reset else ""
                print(f"[claude] usage limit{reset_str} — waiting {wait_mins}m before retry {_backoff_n + 1}/{len(_BACKOFF_WAITS_MINS)} for '{title}'")
                await asyncio.sleep(wait_mins * 60)
                continue
            raise
