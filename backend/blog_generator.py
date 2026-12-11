"""Blog and LinkedIn post generation prompts."""
from pathlib import Path


WORD_TARGETS = {
    "short": "400-600",
    "medium": "900-1100",
    "long": "1500-2000",
}

SHORT_SHAPE = """LENGTH: 400-600 words.
Structure:
- Powerful hook (2-3 sentences that nail the reader's pain)
- 3 key insights, each ~2 paragraphs
- Punchy conclusion + CTA
Skip sub-headers. Use short punchy paragraphs."""

MEDIUM_SHAPE = """LENGTH: 900-1100 words.
Structure:
- Hook intro (2 short paragraphs)
- 4-5 H2 sections, each 150-200 words
- Conclusion + CTA
Scannable paragraphs (3 sentences max)."""

LONG_SHAPE = """LENGTH: 1500-2000 words. Full pillar post.
Structure:
- Introduction with hook (150 words)
- 6-7 H2 sections; add H3 subsections where helpful
- Cover: what/why, step-by-step how, real examples, comparisons, common mistakes, key takeaways
- Conclusion + CTA
Use H2s, H3s, bullet lists, and bold phrases to boost scannability."""

SHAPES = {"short": SHORT_SHAPE, "medium": MEDIUM_SHAPE, "long": LONG_SHAPE}


def _extract_source(content: dict, title: str, extra_context: str = "") -> str:
    """Pull the most useful parts of learning content for blog writing."""
    cs = content.get("cheat_sheet", {}) or {}
    vm = content.get("visual_map", {}) or {}
    mp = content.get("memory_palace", {})
    mn = content.get("mnemonics", {})
    if not isinstance(mp, dict): mp = {}
    if not isinstance(mn, dict): mn = {}
    lines = [f"Topic: {title}"]

    summary = cs.get("one_sentence_summary", "")
    if summary:
        lines.append(f"Core insight: {summary}")

    mental = cs.get("mental_model", "")
    if mental:
        lines.append(f"Mental model: {mental}")

    bullets = cs.get("bullets", [])
    if bullets:
        lines.append("Key points:")
        for b in bullets[:9]:
            lines.append(f"  • {b['text']}")

    concepts = vm.get("key_concepts", [])
    if concepts:
        lines.append("Key concepts:")
        for c in concepts:
            lines.append(f"  • {c['concept']}: {c['description']}")

    numbers = cs.get("numbers_to_remember", [])
    if numbers:
        lines.append("Key stats/numbers:")
        for n in numbers:
            lines.append(f"  • {n}")

    table = vm.get("comparison_table", {})
    rows = table.get("rows", [])
    hdrs = table.get("headers", [])
    if rows and len(hdrs) >= 2:
        lines.append(f"Comparison — {hdrs[1]} vs {hdrs[2] if len(hdrs) > 2 else ''}:")
        for r in rows[:5]:
            vals = r.get("values", [])
            lines.append(f"  • {r.get('aspect', '')}: {' | '.join(vals)}")

    # Memory palace — rooms / loci give vivid concrete examples
    rooms = mp.get("rooms", []) or mp.get("loci", [])
    if rooms:
        lines.append("Memory anchors:")
        for room in rooms[:4]:
            if isinstance(room, dict):
                item = room.get("item") or room.get("concept") or ""
                association = room.get("association") or room.get("description") or ""
                if item:
                    lines.append(f"  • {item}: {association}" if association else f"  • {item}")
            elif isinstance(room, str) and room:
                lines.append(f"  • {room}")

    # Mnemonics — acronyms and patterns are great for listicle angles
    acronyms = mn.get("acronyms", [])
    if acronyms:
        lines.append("Mnemonics/acronyms:")
        for a in acronyms[:3]:
            if isinstance(a, dict):
                word = a.get("acronym") or a.get("word") or ""
                meaning = a.get("meaning") or a.get("expansion") or ""
                if word:
                    lines.append(f"  • {word}: {meaning}" if meaning else f"  • {word}")
            elif isinstance(a, str) and a:
                lines.append(f"  • {a}")

    patterns = mn.get("patterns", []) or mn.get("rules", [])
    if patterns:
        lines.append("Patterns to remember:")
        for p in patterns[:4]:
            if isinstance(p, str):
                lines.append(f"  • {p}")
            elif isinstance(p, dict):
                lines.append(f"  • {p.get('pattern') or p.get('rule') or str(p)}")

    if extra_context and extra_context.strip():
        lines.append(f"\nADDITIONAL CONTEXT FROM USER:\n{extra_context.strip()}")

    return "\n".join(lines)


def build_blog_prompt(content: dict, params: dict, title: str) -> str:
    source = _extract_source(content, title, params.get("extra_context", ""))
    brand = params.get("brand") or "My Brand"
    audience = params.get("audience") or "professionals"
    keyword = params.get("keyword") or title
    tone = params.get("tone") or "conversational and practical"
    cta_url = params.get("cta_url") or ""
    fmt = params.get("format", "long")
    shape = SHAPES.get(fmt, LONG_SHAPE)
    cta_instruction = (
        f"End with a natural, non-pushy CTA that directs readers to {cta_url}"
        if cta_url
        else "End with a genuine question or soft CTA inviting readers to reflect or act"
    )

    return f"""You are a Senior Content Strategist and expert SEO copywriter for "{brand}".

ASSIGNMENT: Write a publication-ready blog post.

PARAMETERS
- Audience: {audience}
- Primary keyword: "{keyword}" (embed naturally in H1, first 100 words, 2-3 headings, conclusion)
- Tone: {tone} — short paragraphs, no corporate jargon, practical examples
- {cta_instruction}

{shape}

SOURCE MATERIAL — base all facts and insights on this:
{source}

WRITING PROCESS (follow all steps, but output ONLY the final post):
1. Pick a unique angle competitors won't cover
2. Choose the highest-CTR headline (<60 chars, clear benefit, includes keyword)
3. Open with a hook that triggers the audience's core problem in ≤3 sentences
4. Structure H2s around the reader's journey (problem → insight → action)
5. Make every paragraph earn its place: practical, specific, scannable
6. Bold the most important phrases
7. Bullet lists for any 3+ item sequences
8. Conclusion: 3 takeaway bullets then CTA
9. Assemble as clean Markdown

OUTPUT: Start directly with # H1. No preamble. No "Here is your blog post:". Just the post.
"""


def build_linkedin_prompt(content: dict, params: dict, title: str) -> str:
    source = _extract_source(content, title, params.get("extra_context", ""))
    niche = params.get("niche") or title
    audience = params.get("audience") or "professionals"
    tone = params.get("tone") or "conversational, raw, no corporate jargon"
    thesis = (
        params.get("thesis")
        or content.get("cheat_sheet", {}).get("one_sentence_summary", "")
        or title
    )

    return f"""Act as a world-class LinkedIn ghostwriter and Top 0.1% Creator.

BRAND PROFILE
- Niche/Industry: {niche}
- Core Thesis: {thesis}
- Target Audience: {audience}
- Voice & Tone: {tone}

BANNED WORDS — never use: "Delve", "tapestry", "supercharge", "transformative", "crucial", \
"testament", "navigating", "landscape", "in conclusion", "furthermore", "game-changer", \
"unlock", "leverage", "revolutionize"

FORMAT RULES
1. Hook (first 3 lines): Stop the scroll instantly. Use contrarian statement, short punchy \
anecdote, OR open-loop question. First line MUST be under 35 words.
2. Body: 1-3 sentences per paragraph MAX. Problem → agitate → insight.
3. Framework: Actionable 3-5 step checklist with emojis (✅ or numbered).
4. CTA: ONE genuine question inviting discussion. NEVER "Like if...", "Agree?", \
"Comment below", "Follow for more".

SOURCE MATERIAL
{source}

TASK: Write 3 variations on the topic: "{title}"

Variation 1 — Contrarian hook: open with a counterintuitive claim.
Variation 2 — Anecdote hook: open with a 1-2 sentence relatable scenario.
Variation 3 — Curiosity hook: open with a surprising stat or open-loop question.

Evaluate all 3 on: psychological pull, mobile readability, scroll-stop power.

OUTPUT: Print ONLY the single winning variation. No label ("Variation X"). No explanation \
before or after. Just the post, ready to copy-paste.
"""
