#!/usr/bin/env python3
"""Ingest an openly licensed debate corpus for Verdict Support's nuance engine.

Usage:
    python ingest_debate_corpus.py PATH [--replace]

PATH is a .jsonl file (one object per line) or a .json array of objects shaped:
    {"text": "...", "source": "...", "license": "...", "url": "..."}

Entries must carry a license: the pipeline refuses text it cannot attribute and
redistribute. Texts are normalised, de-duplicated by SHA-256 and capped, then
written to .local-data/debate-corpus/corpus.jsonl with a manifest that records
counts, sources, licenses and style statistics. VERDICT_CORPUS_DIR overrides the
output directory and VERDICT_CORPUS_MAX the cap.

Good openly licensed sources to point this at (download them yourself and check
each license before use): competitive debate transcript/evidence corpora such as
DebateSum, public debate event transcripts, or your own club's transcripts with
speaker consent.
"""

import hashlib
import json
import os
import re
import sys
from collections import Counter
from datetime import datetime, timezone

DEFAULT_CORPUS_DIR = os.path.join(".local-data", "debate-corpus")
MIN_TEXT_CHARS = 50
MAX_TEXT_CHARS = 6000
WEIGHING_TERMS = ["outweigh", "even if", "magnitude", "reversib", "probabilit", "trade-off", "on balance", "short-term", "long-term"]


def load_entries(path):
    with open(path, "r", encoding="utf-8-sig") as handle:
        content = handle.read().strip()
    if not content:
        return []
    if path.lower().endswith(".json"):
        parsed = json.loads(content)
        return parsed if isinstance(parsed, list) else [parsed]
    entries = []
    for number, line in enumerate(content.splitlines(), start=1):
        line = line.strip()
        if not line:
            continue
        try:
            entries.append(json.loads(line))
        except json.JSONDecodeError:
            print(f"Skipping line {number}: not valid JSON.", file=sys.stderr)
    return entries


def normalise(text):
    return re.sub(r"\s+", " ", str(text or "")).strip()


def main(argv):
    arguments = [item for item in argv[1:] if not item.startswith("--")]
    replace = "--replace" in argv[1:]
    if not arguments:
        print(__doc__, file=sys.stderr)
        return 2
    source_path = arguments[0]
    corpus_dir = os.environ.get("VERDICT_CORPUS_DIR", "").strip() or DEFAULT_CORPUS_DIR
    try:
        cap = max(1, int(os.environ.get("VERDICT_CORPUS_MAX", "5000")))
    except ValueError:
        cap = 5000

    try:
        raw_entries = load_entries(source_path)
    except (OSError, json.JSONDecodeError) as error:
        print(f"Could not read {source_path}: {type(error).__name__}", file=sys.stderr)
        return 1

    existing = []
    corpus_path = os.path.join(corpus_dir, "corpus.jsonl")
    if not replace and os.path.exists(corpus_path):
        with open(corpus_path, "r", encoding="utf-8") as handle:
            existing = [json.loads(line) for line in handle if line.strip()]

    seen = {hashlib.sha256(normalise(entry.get("text", "")).lower().encode("utf-8")).hexdigest() for entry in existing}
    accepted, skipped = [], {"duplicate": 0, "missing_license": 0, "too_short": 0, "invalid": 0}
    for entry in raw_entries:
        if not isinstance(entry, dict):
            skipped["invalid"] += 1
            continue
        text_value = normalise(entry.get("text"))[:MAX_TEXT_CHARS]
        license_value = normalise(entry.get("license"))[:60]
        if len(text_value) < MIN_TEXT_CHARS:
            skipped["too_short"] += 1
            continue
        if not license_value:
            skipped["missing_license"] += 1
            continue
        digest = hashlib.sha256(text_value.lower().encode("utf-8")).hexdigest()
        if digest in seen:
            skipped["duplicate"] += 1
            continue
        seen.add(digest)
        accepted.append({
            "text": text_value,
            "source": normalise(entry.get("source"))[:120] or "open-source corpus",
            "license": license_value,
            "url": normalise(entry.get("url"))[:300],
        })
        if len(existing) + len(accepted) >= cap:
            break

    merged = (existing + accepted)[-cap:]
    os.makedirs(corpus_dir, mode=0o700, exist_ok=True)
    with open(corpus_path, "w", encoding="utf-8") as handle:
        for entry in merged:
            handle.write(json.dumps(entry, ensure_ascii=False) + "\n")

    words = [len(entry["text"].split()) for entry in merged]
    manifest = {
        "ingested_at": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M"),
        "entries": len(merged),
        "added": len(accepted),
        "skipped": skipped,
        "cap": cap,
        "sources": Counter(entry["source"] for entry in merged).most_common(20),
        "licenses": Counter(entry["license"] for entry in merged).most_common(20),
        "total_words": sum(words),
        "average_words": round(sum(words) / len(words), 1) if words else 0,
        "weighing_phrases": {
            term: sum(entry["text"].lower().count(term) for entry in merged) for term in WEIGHING_TERMS
        },
    }
    with open(os.path.join(corpus_dir, "manifest.json"), "w", encoding="utf-8") as handle:
        json.dump(manifest, handle, indent=2)
    json.dump({"added": len(accepted), "entries": len(merged), "skipped": skipped, "manifest": manifest}, sys.stdout)
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
