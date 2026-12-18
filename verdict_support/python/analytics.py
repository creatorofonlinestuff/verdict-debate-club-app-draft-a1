#!/usr/bin/env python3
"""Deterministic debate analytics for Verdict Support.

Reads a single JSON object on stdin, writes a single JSON object on stdout.
Uses only the Python standard library so it runs with no installs and stays
well under the latency budget.

Input shape:
{
  "user_text": str,
  "opposing_points": [str],
  "motion": str,
  "history_learner": [str],
  "reflections": [str]
}

Output shape:
{
  "clash": {
    "answered_ratio": float,
    "unanswered": [{"point": str, "overlap": float}],
    "repetition_ratio": float,
    "motion_specificity": float | null,
    "generic_flags": [str]
  },
  "progress": {
    "recurring_themes": [str],
    "weakest_areas": [str]
  },
  "summary": str
}
"""

import json
import re
import sys
from collections import Counter
from difflib import SequenceMatcher

STOPWORDS = set(
    """the a an and or but if then than that this these those to of in on for with as
    is are was were be been being it its your you i we they he she them our their my me us
    at by from not no so do does did can could would should may might will just about into
    over under more most less least very really also there here what which who whom whose
    how when where why all any both each few other some such own same too only out up down""".split()
)


def tokenize(text):
    words = re.findall(r"[a-z0-9']+", (text or "").lower())
    return [w for w in words if w not in STOPWORDS and len(w) > 2]


def repetition_ratio(tokens):
    if not tokens:
        return 0.0
    counts = Counter(tokens)
    return round(1.0 - (len(counts) / len(tokens)), 3)


def fuzzy_overlap(point_tokens, user_set, user_text):
    if not point_tokens:
        return 0.0
    lexical = len(point_tokens & user_set) / len(point_tokens)
    # Fuzzy phrase-level fallback for paraphrase without exact words.
    fuzzy = SequenceMatcher(None, " ".join(sorted(point_tokens)), user_text.lower()).ratio()
    return round(max(lexical, fuzzy * 0.6), 3)


def clash_metrics(payload):
    user_text = payload.get("user_text", "")
    opposing = [p for p in payload.get("opposing_points", []) if isinstance(p, str) and p.strip()]
    motion = payload.get("motion", "")
    user_tokens = tokenize(user_text)
    user_set = set(user_tokens)

    results = []
    for point in opposing:
        pt = set(tokenize(point))
        overlap = fuzzy_overlap(pt, user_set, user_text)
        results.append({"point": point.strip()[:120], "overlap": overlap, "answered": overlap >= 0.25})

    answered = [r for r in results if r["answered"]]
    unanswered = [{"point": r["point"], "overlap": r["overlap"]} for r in results if not r["answered"]]
    answered_ratio = round(len(answered) / len(results), 3) if results else None

    motion_keywords = set(w for w in tokenize(motion))
    motion_hits = len(motion_keywords & user_set)
    specificity = round(motion_hits / len(motion_keywords), 3) if motion_keywords else None

    flags = []
    rep = repetition_ratio(user_tokens)
    if rep > 0.4:
        flags.append("high repetition: the argument restates ideas instead of extending them")
    if specificity is not None and specificity < 0.2:
        flags.append("low motion specificity: the argument could apply to almost any motion")
    if results and answered_ratio is not None and answered_ratio < 0.5:
        flags.append("more than half of the opposing points are left unanswered")
    if len(user_tokens) < 12:
        flags.append("argument is very short; mechanism and impact may be underdeveloped")

    return {
        "answered_ratio": answered_ratio,
        "unanswered": unanswered,
        "repetition_ratio": rep,
        "motion_specificity": specificity,
        "generic_flags": flags,
    }


THEME_KEYWORDS = {
    "stakeholder impact": ["stakeholder", "affected", "group", "people", "community", "student", "worker"],
    "mechanism link": ["because", "therefore", "leads", "causes", "results", "mechanism", "so that"],
    "conceding premises": ["agree", "concede", "true that", "admit", "granted"],
    "weighing": ["weigh", "more important", "outweigh", "matters more", "compared"],
    "evidence use": ["evidence", "study", "data", "research", "example"],
}


def progress_patterns(reflections):
    text = " ".join(r for r in reflections if isinstance(r, str)).lower()
    counts = {}
    for theme, keywords in THEME_KEYWORDS.items():
        counts[theme] = sum(text.count(k) for k in keywords)
    recurring = [t for t, c in sorted(counts.items(), key=lambda kv: -kv[1]) if c >= 2]
    weakest = [t for t, c in sorted(counts.items(), key=lambda kv: kv[1]) if c == 0]
    return {"recurring_themes": recurring[:4], "weakest_areas": weakest[:4]}


def build_summary(clash, progress):
    parts = []
    if clash["unanswered"]:
        parts.append(f"{len(clash['unanswered'])} opposing point(s) left unanswered")
    if clash["generic_flags"]:
        parts.append(clash["generic_flags"][0])
    if progress["weakest_areas"]:
        parts.append("rarely addressed: " + ", ".join(progress["weakest_areas"][:2]))
    return "; ".join(parts) if parts else "no major structural issues detected"


def main():
    try:
        payload = json.loads(sys.stdin.read() or "{}")
    except json.JSONDecodeError:
        payload = {}
    clash = clash_metrics(payload)
    progress = progress_patterns(payload.get("reflections", []))
    json.dump({"clash": clash, "progress": progress, "summary": build_summary(clash, progress)}, sys.stdout)


if __name__ == "__main__":
    main()
