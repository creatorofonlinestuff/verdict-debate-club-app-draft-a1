#!/usr/bin/env python3
"""Best-fit AI model chooser for Verdict Support.

Reads one JSON request on stdin and writes one JSON ranking on stdout:

    {"task": "motion-generate",
     "models": [{"name": "Gemini", "model": "gemini-2.5-flash"}, ...],
     "promptChars": 4200}

    -> {"best": "Gemini",
        "ranking": [{"name": "Gemini", "score": 0.79, "reason": "..."}, ...],
        "method": "heuristic"}

The profiles below are editorial assumptions about documented model
characteristics, not benchmark results. The ranking only reorders providers
that are already configured; server.mjs keeps its default order if Python is
unavailable, times out, or returns anything unexpected.
"""

import json
import sys

DIMENSIONS = ("json", "nuance", "long_context", "speed", "cost")

TASK_WEIGHTS = {
    "motion-generate": {"json": 0.30, "nuance": 0.30, "long_context": 0.10, "speed": 0.15, "cost": 0.15},
    "coach": {"json": 0.05, "nuance": 0.45, "long_context": 0.25, "speed": 0.15, "cost": 0.10},
    "paper-generate": {"json": 0.40, "nuance": 0.20, "long_context": 0.25, "speed": 0.05, "cost": 0.10},
    "paper-grade": {"json": 0.30, "nuance": 0.30, "long_context": 0.30, "speed": 0.05, "cost": 0.05},
    "palette": {"json": 0.45, "nuance": 0.25, "long_context": 0.00, "speed": 0.20, "cost": 0.10},
    "test-draft": {"json": 0.40, "nuance": 0.25, "long_context": 0.10, "speed": 0.10, "cost": 0.15},
    "debate-grade": {"json": 0.35, "nuance": 0.35, "long_context": 0.20, "speed": 0.04, "cost": 0.06},
    "appeal-review": {"json": 0.40, "nuance": 0.30, "long_context": 0.15, "speed": 0.05, "cost": 0.10},
}
DEFAULT_WEIGHTS = {"json": 0.25, "nuance": 0.25, "long_context": 0.20, "speed": 0.15, "cost": 0.15}

# Editorial profiles, matched on a lowercase substring of the model id.
# Scores are 0-1: capability for json/nuance/long_context, and desirability
# for speed/cost (1 = fastest, cheapest). Notes explain why, never claim a benchmark.
PROFILES = (
    ("gemini-2.5-pro", {"json": 0.85, "nuance": 0.95, "long_context": 0.95, "speed": 0.55, "cost": 0.30, "note": "strong reasoning with very long context"}),
    ("gemini-2.5-flash", {"json": 0.82, "nuance": 0.72, "long_context": 0.90, "speed": 0.92, "cost": 0.85, "note": "fast, long-context and good value"}),
    ("gpt-4o-mini", {"json": 0.80, "nuance": 0.62, "long_context": 0.60, "speed": 0.85, "cost": 0.85, "note": "quick and inexpensive"}),
    ("gpt-4o", {"json": 0.85, "nuance": 0.85, "long_context": 0.65, "speed": 0.60, "cost": 0.40, "note": "strong general reasoning"}),
    ("gpt-4.1-mini", {"json": 0.82, "nuance": 0.70, "long_context": 0.80, "speed": 0.85, "cost": 0.80, "note": "balanced small model"}),
    ("gpt-4.1", {"json": 0.86, "nuance": 0.84, "long_context": 0.85, "speed": 0.65, "cost": 0.45, "note": "strong long-context generalist"}),
    ("o4-mini", {"json": 0.85, "nuance": 0.86, "long_context": 0.70, "speed": 0.50, "cost": 0.60, "note": "reasoning-focused, slower"}),
    ("o3", {"json": 0.88, "nuance": 0.92, "long_context": 0.75, "speed": 0.40, "cost": 0.35, "note": "deliberate reasoning, slower and pricier"}),
    ("mistral-small", {"json": 0.72, "nuance": 0.55, "long_context": 0.55, "speed": 0.90, "cost": 0.92, "note": "small, fast and cheap"}),
    ("mistral-large", {"json": 0.78, "nuance": 0.72, "long_context": 0.65, "speed": 0.60, "cost": 0.45, "note": "larger Mistral with steadier reasoning"}),
    ("claude-3-5-haiku", {"json": 0.80, "nuance": 0.66, "long_context": 0.78, "speed": 0.92, "cost": 0.88, "note": "fast and inexpensive Claude"}),
    ("claude-sonnet", {"json": 0.86, "nuance": 0.86, "long_context": 0.90, "speed": 0.70, "cost": 0.55, "note": "strong reasoning with long context"}),
    ("claude-opus", {"json": 0.88, "nuance": 0.94, "long_context": 0.92, "speed": 0.50, "cost": 0.30, "note": "deepest reasoning, slower and pricier"}),
)

FAMILY_FALLBACKS = {
    "gemini": {"json": 0.75, "nuance": 0.68, "long_context": 0.85, "speed": 0.80, "cost": 0.75, "note": "Gemini family default"},
    "openai": {"json": 0.80, "nuance": 0.70, "long_context": 0.60, "speed": 0.75, "cost": 0.60, "note": "OpenAI family default"},
    "claude": {"json": 0.82, "nuance": 0.78, "long_context": 0.82, "speed": 0.75, "cost": 0.65, "note": "Claude family default"},
    "anthropic": {"json": 0.82, "nuance": 0.78, "long_context": 0.82, "speed": 0.75, "cost": 0.65, "note": "Claude family default"},
    "mistral": {"json": 0.72, "nuance": 0.58, "long_context": 0.55, "speed": 0.85, "cost": 0.85, "note": "Mistral family default"},
    "openrouter": {"json": 0.75, "nuance": 0.70, "long_context": 0.70, "speed": 0.65, "cost": 0.55, "note": "routed model, profile unknown"},
}
DEFAULT_PROFILE = {"json": 0.70, "nuance": 0.65, "long_context": 0.60, "speed": 0.70, "cost": 0.60, "note": "unknown model, neutral profile"}

REASON_LABELS = {
    "json": "reliable structured output",
    "nuance": "nuanced long-form prompts",
    "long_context": "long context",
    "speed": "fast replies",
    "cost": "affordability",
}


def profile_for(entry):
    model = str(entry.get("model") or "").lower()
    provider = str(entry.get("name") or "").lower()
    for needle, profile in PROFILES:
        if needle in model:
            return profile
    for family, profile in FAMILY_FALLBACKS.items():
        if family in model or family in provider:
            return profile
    return DEFAULT_PROFILE


def weights_for(task, prompt_chars):
    weights = dict(TASK_WEIGHTS.get(str(task), DEFAULT_WEIGHTS))
    # Big prompts make context handling matter more; tiny ones make speed and
    # cost matter more. Both adjustments are gentle so the task stays primary.
    if prompt_chars >= 6000:
        weights["long_context"] += 0.12
    elif prompt_chars <= 1200:
        weights["speed"] += 0.06
        weights["cost"] += 0.06
    total = sum(weights.values())
    return {key: value / total for key, value in weights.items()} if total else DEFAULT_WEIGHTS


def score_entry(entry, weights):
    profile = profile_for(entry)
    score = sum(weights[dimension] * profile[dimension] for dimension in DIMENSIONS)
    contributions = sorted(
        ((weights[dimension] * profile[dimension], dimension) for dimension in DIMENSIONS),
        reverse=True,
    )
    strengths = [REASON_LABELS[dimension] for _, dimension in contributions if profile[dimension] >= 0.7][:2]
    reason = profile["note"]
    if strengths:
        reason = f"{reason}; strongest for {strengths[0]}" + (f" and {strengths[1]}" if len(strengths) > 1 else "")
    return {
        "name": str(entry.get("name") or "Provider"),
        "score": round(min(1.0, max(0.0, score)), 3),
        "reason": reason,
    }


def main():
    try:
        request = json.load(sys.stdin)
    except (json.JSONDecodeError, UnicodeDecodeError):
        request = {}
    if not isinstance(request, dict):
        request = {}
    models = request.get("models")
    models = [entry for entry in models if isinstance(entry, dict)] if isinstance(models, list) else []
    try:
        prompt_chars = max(0, int(request.get("promptChars") or 0))
    except (TypeError, ValueError):
        prompt_chars = 0
    weights = weights_for(request.get("task"), prompt_chars)
    ranking = sorted(
        (score_entry(entry, weights) for entry in models),
        key=lambda row: (-row["score"], row["name"]),
    )
    json.dump({
        "best": ranking[0]["name"] if ranking else None,
        "ranking": ranking,
        "method": "heuristic-profile",
    }, sys.stdout)


if __name__ == "__main__":
    main()
