#!/usr/bin/env python3
"""Argument nuance analyzer for Verdict Support.

Reads one JSON request on stdin and writes a JSON analysis on stdout:

    {"text": "...", "motion": "...", "opposing_points": ["..."]}
    -> {"nuance_score": 0-100, "dimensions": {...}, "strengths": [...],
        "gaps": [...], "suggestions": [...], "cliche_hits": [...],
        "corpus": {"available": false}}

The analysis is deterministic text heuristics (clash, weighing, mechanism,
stakeholders, evidence markers, specificity). It is a coaching hint, never a
grade or a claim about the learner. If an open-source debate corpus has been
ingested with ingest_debate_corpus.py, the closest exemplars are also returned
so the coach can point at how strong debaters phrase the same move.

Corpus location: .local-data/debate-corpus/corpus.jsonl (or VERDICT_CORPUS_DIR).
"""

import json
import os
import re
import sys

DEFAULT_CORPUS_DIR = os.path.join(".local-data", "debate-corpus")

WORD_RE = re.compile(r"[a-z][a-z'-]+")
STOPWORDS = set("""
a an and are as at be because been but by for from had has have if in into is it its
of on or so that the their them then there these they this to was we were what when
where which who will with would you your can could should may might must not no
""".split())

WEIGHING_TERMS = [
    "outweigh", "more likely", "less likely", "magnitude", "scale", "reversib", "irreversib",
    "short-term", "long-term", "probabilit", "even if", "trade-off", "tradeoff", "compared to",
    "relative to", "who bears", "cost", "benefit", "worse", "better", "net harm", "on balance",
]
CLASH_TERMS = [
    "however", "although", "even if", "they argue", "their claim", "the opposition", "the proposition",
    "counter", "respond", "on the other hand", "concede", "while ", "yet ", "but ",
]
MECHANISM_TERMS = [
    "because", "therefore", "leads to", "lead to", "results in", "which means", "so that", "drives",
    "incentive", "causes", "as a result", "consequently", "due to", "forces", "creates", "if ",
]
STAKEHOLDER_TERMS = [
    "students", "teachers", "families", "parents", "workers", "patients", "consumers", "residents",
    "taxpayers", "government", "companies", "employers", "disabled", "rural", "urban", "caregivers",
    "children", "elderly", "small businesses", "communities", "refugees", "immigrants", "farmers",
    "doctors", "nurses", "judges", "police", "journalists", "voters", "women", "men", "youth",
]
EVIDENCE_MARKERS = [
    "study", "studies", "data", "research", "survey", "according to", "for example", "for instance",
    "%", "per cent", "report", "statistics", "evidence", "measured", "found that",
]
CLICHES = [
    "everyone knows", "in today's society", "in todays society", "at the end of the day",
    "think of the children", "it is what it is", "it depends", "common sense", "obviously",
    "both sides", "it's clear that", "it is clear that",
]

SUGGESTIONS = {
    "clash": "Name the opponent's strongest claim in their words, answer it directly, then extend your own case.",
    "weighing": "Compare impacts explicitly: scale, likelihood, reversibility and who bears the cost.",
    "mechanism": "Trace the chain claim -> intermediate effect -> impact, and say which link could break.",
    "stakeholders": "Say who experiences this impact differently - a group the average case misses.",
    "evidence": "State what evidence would change your mind, then what you would need to verify.",
    "specificity": "Replace a general claim with one concrete mechanism, number or example from this motion.",
}

DIMENSION_WEIGHTS = {
    "clash": 0.22, "weighing": 0.22, "mechanism": 0.18,
    "stakeholders": 0.14, "evidence": 0.12, "specificity": 0.12,
}


def tokens(value):
    return [word for word in WORD_RE.findall(str(value or "").lower()) if word not in STOPWORDS and len(word) > 2]


def term_hits(text, terms):
    lower = text.lower()
    return [term for term in terms if term in lower]


def dimension_scores(text, motion, opposing_points):
    words = tokens(text)
    word_set = set(words)
    opposing_set = set(tokens(" ".join(opposing_points)))
    motion_set = set(tokens(motion))
    overlap = len(word_set & opposing_set)
    motion_overlap = len(word_set & motion_set)

    clash_terms = term_hits(text, CLASH_TERMS)
    clash = min(1.0, len(clash_terms) / 3) + (0.2 if overlap >= 3 else 0) + (0.1 if motion_overlap >= 2 else 0)

    weighing = min(1.0, len(term_hits(text, WEIGHING_TERMS)) / 4)
    mechanism = min(1.0, len(term_hits(text, MECHANISM_TERMS)) / 4)

    stakeholder_hits = sorted({term for term in STAKEHOLDER_TERMS if term in text.lower()})
    stakeholders = min(1.0, len(stakeholder_hits) / 3)

    evidence = min(1.0, len(term_hits(text, EVIDENCE_MARKERS)) / 3)

    numbers = len(re.findall(r"\b\d+(?:[.,]\d+)?%?\b", text))
    proper = len(re.findall(r"(?<![.!?]\s)(?<!^)\b[A-Z][a-zA-Z]{2,}", text))
    specificity = min(1.0, (numbers + proper) / 6)

    return {
        "clash": round(min(1.0, clash), 3),
        "weighing": round(weighing, 3),
        "mechanism": round(mechanism, 3),
        "stakeholders": round(stakeholders, 3),
        "evidence": round(evidence, 3),
        "specificity": round(specificity, 3),
    }, {"clash_terms": clash_terms, "stakeholder_hits": stakeholder_hits}


def corpus_matches(text, corpus_path, limit=2):
    entries = []
    try:
        with open(corpus_path, "r", encoding="utf-8") as handle:
            for line in handle:
                line = line.strip()
                if not line:
                    continue
                entry = json.loads(line)
                if isinstance(entry, dict) and isinstance(entry.get("text"), str):
                    entries.append(entry)
                if len(entries) >= 5000:
                    break
    except (OSError, json.JSONDecodeError):
        return {"available": False}
    if not entries:
        return {"available": False}
    query = set(tokens(text))
    if not query:
        return {"available": True, "matches": []}
    scored = []
    for entry in entries:
        candidate = set(tokens(entry["text"]))
        if not candidate:
            continue
        intersection = len(query & candidate)
        union = len(query | candidate)
        scored.append((intersection / union if union else 0.0, entry))
    scored.sort(key=lambda pair: -pair[0])
    matches = [
        {
            "similarity": round(similarity, 3),
            "source": str(entry.get("source") or "open-source corpus")[:120],
            "license": str(entry.get("license") or "")[:60],
            "excerpt": entry["text"].strip()[:240],
        }
        for similarity, entry in scored[:limit] if similarity > 0.08
    ]
    return {"available": True, "matches": matches}


def analyze(request):
    text = str(request.get("text") or "")[:8000]
    motion = str(request.get("motion") or "")[:300]
    opposing = [str(item)[:600] for item in request.get("opposing_points") or [] if str(item).strip()][:4]
    dimensions, detail = dimension_scores(text, motion, opposing)
    score = round(sum(dimensions[key] * weight for key, weight in DIMENSION_WEIGHTS.items()) * 100)

    lower = text.lower()
    cliche_hits = [cliche for cliche in CLICHES if cliche in lower]
    strengths = []
    gaps = []
    for key in sorted(dimensions, key=lambda name: -dimensions[name]):
        if dimensions[key] >= 0.6:
            strengths.append(f"{key.replace('_', ' ')} is present")
        elif dimensions[key] <= 0.25:
            gaps.append(f"{key.replace('_', ' ')} is thin")
    suggestions = [SUGGESTIONS[key] for key in sorted(dimensions, key=lambda name: dimensions[name]) if dimensions[key] < 0.5][:3]
    if cliche_hits:
        suggestions.append("Replace a stock phrase with a claim only this motion could justify.")

    corpus_dir = os.environ.get("VERDICT_CORPUS_DIR", "").strip() or DEFAULT_CORPUS_DIR
    corpus = corpus_matches(text, os.path.join(corpus_dir, "corpus.jsonl"))

    return {
        "nuance_score": score,
        "dimensions": dimensions,
        "strengths": strengths[:3],
        "gaps": gaps[:3],
        "suggestions": suggestions,
        "cliche_hits": cliche_hits,
        "stakeholders_spotted": detail["stakeholder_hits"],
        "corpus": corpus,
    }


def main():
    try:
        request = json.load(sys.stdin)
    except (json.JSONDecodeError, UnicodeDecodeError):
        request = {}
    if not isinstance(request, dict):
        request = {}
    json.dump(analyze(request), sys.stdout)
    return 0


if __name__ == "__main__":
    sys.exit(main())
