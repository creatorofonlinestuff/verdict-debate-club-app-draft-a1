"""Vercel Python function: structured debate argument analysis.

POST /api/py/debate_analyzer
    {"text": "...", "motion": "...", "opposing_points": ["..."]}
->  {"fallacies": [...], "clash_points": [...], "graph": {...}, "nuance_score": 0-100}

Runs natively on Vercel (stdlib only, no local subprocess). All outputs are
deterministic text heuristics for coaching - never a grade or a claim about a
learner. GET returns engine health.
"""

import json
import math
import re
from collections import Counter
from http.server import BaseHTTPRequestHandler

MAX_BODY = 60_000
MAX_TEXT = 8_000

WORD_RE = re.compile(r"[a-z][a-z'-]+")
STOPWORDS = set("""
a an and are as at be because been but by for from had has have if in into is it its
of on or so that the their them then there these they this to was we were what when
where which who will with would you your can could should may might must not no
""".split())

FALLACY_RULES = [
    ("ad-hominem", "Ad hominem", re.compile(r"\b(?:you(?:'re| are) (?:wrong|stupid|clueless|naive)|because (?:you|he|she|they) (?:is|are|always) (?:biased|ignorant|too young))", re.I), "It attacks the person, not the argument."),
    ("straw-man", "Straw man", re.compile(r"\b(?:so (?:you|they)(?:'re| are| think| want) (?:saying|to say)|what (?:you|they)(?:'re| are) really saying is)", re.I), "Check whether the strongest version of the opposing case was answered."),
    ("slippery-slope", "Slippery slope", re.compile(r"\b(?:will (?:inevitably|eventually|simply) lead to|next thing you know|opens? the (?:door|floodgates))", re.I), "Each step in the chain needs its own evidence."),
    ("false-dilemma", "False dilemma", re.compile(r"\b(?:either .{2,60} or .{2,60}|there (?:are|is) only two (?:options|choices|ways))", re.I), "Look for a third option before accepting the choice."),
    ("appeal-to-authority", "Appeal to authority", re.compile(r"\b(?:experts? (?:say|agree)|scientists? (?:prove|agree)|everyone knows|studies (?:show|prove))", re.I), "Ask which authority, which study, and whether it is relevant."),
    ("hasty-generalisation", "Hasty generalisation", re.compile(r"\b(?:all|every|none|never|always) [a-z]+ (?:are|is|do|does|will)", re.I), "One example rarely supports 'all' or 'never'."),
    ("whataboutism", "Whataboutism", re.compile(r"\bwhat about\b|\bbut (?:you|they) also\b", re.I), "A different wrong does not answer the point."),
    ("circular", "Circular reasoning", re.compile(r"\b(?:because it is (?:true|right|good)|it(?:'s| is) (?:true|right) because)", re.I), "The premise should not assume the conclusion."),
    ("appeal-to-emotion", "Appeal to emotion", re.compile(r"\b(?:think of the children|how would you feel|any decent person)", re.I), "Name the emotion, then ask which impact it actually proves."),
]

CLASH_MARKERS = ["however", "although", "even if", "they argue", "their claim", "the opposition", "the proposition", "counter", "respond", "on the other hand", "concede", "but "]
WEIGHING_TERMS = ["outweigh", "more likely", "less likely", "magnitude", "scale", "reversib", "irreversib", "short-term", "long-term", "probabilit", "even if", "trade-off", "on balance", "who bears"]
MECHANISM_TERMS = ["because", "therefore", "leads to", "lead to", "results in", "which means", "so that", "drives", "incentive", "causes", "as a result", "consequently", "due to"]
STAKEHOLDER_TERMS = ["students", "teachers", "families", "parents", "workers", "patients", "consumers", "residents", "taxpayers", "government", "companies", "employers", "disabled", "rural", "urban", "caregivers", "children", "elderly", "communities", "farmers", "doctors", "nurses", "voters"]


def tokens(value):
    return [word for word in WORD_RE.findall(str(value or "").lower()) if word not in STOPWORDS and len(word) > 2]


def sentences(text):
    return [part.strip() for part in re.split(r"(?<=[.!?])\s+", text) if part.strip()]


def term_hits(text, terms):
    lower = text.lower()
    return [term for term in terms if term in lower]


def analyze_fallacies(text):
    flags = []
    for identifier, label, pattern, hint in FALLACY_RULES:
        match = pattern.search(text)
        if not match:
            continue
        start = max(0, match.start() - 20)
        excerpt = text[start:match.end() + 20].replace("\n", " ").strip()
        flags.append({"id": identifier, "label": label, "evidence": f"…{excerpt}…", "hint": hint})
    return flags


def extract_clash_points(text, motion, opposing_points):
    opposing = set(tokens(" ".join(opposing_points)))
    motion_set = set(tokens(motion))
    points = []
    for sentence in sentences(text)[:40]:
        words = set(tokens(sentence))
        markers = term_hits(sentence, CLASH_MARKERS)
        if markers or (opposing and len(words & opposing) >= 3):
            kind = "clash" if (markers or words & opposing) else "extension"
        elif term_hits(sentence, WEIGHING_TERMS):
            kind = "weighing"
        elif words & motion_set:
            kind = "extension"
        else:
            continue
        points.append({
            "text": sentence[:240],
            "type": kind,
            "markers": markers[:3],
            "overlap": sorted(words & (opposing | motion_set))[:6],
        })
    return points[:12]


def argument_graph(text):
    parts = sentences(text)
    nodes = len(parts)
    edges = 0
    previous_has_claim = False
    chain = 0
    longest = 0
    for sentence in parts:
        has_causal = bool(term_hits(sentence, MECHANISM_TERMS))
        if has_causal and previous_has_claim:
            edges += 1
            chain += 1
        elif has_causal:
            chain = 1
        else:
            chain = 0
        previous_has_claim = has_causal or bool(re.search(r"\b(should|must|would|is|are)\b", sentence))
        longest = max(longest, chain)
    weighing = len(term_hits(text, WEIGHING_TERMS))
    stakeholders = sorted({term for term in STAKEHOLDER_TERMS if term in text.lower()})
    density = edges / nodes if nodes else 0.0
    score = round(min(100, (density * 160) + (min(weighing, 5) * 6) + (min(len(stakeholders), 3) * 5) + min(longest, 3) * 4))
    return {
        "nodes": nodes, "edges": edges, "longestChain": longest,
        "weighingTerms": weighing, "stakeholders": stakeholders, "score": score,
    }


ATTACK_MARKERS = ["however", "but ", "although", "even if", "they argue", "that is wrong", "fails because", "counter", "respond", "yet "]


def argument_framework(text):
    """Build a Dung argumentation framework from a speech.

    Each sentence is an argument; a sentence carrying attack language attacks
    the most recent earlier argument. This is a transparent heuristic model of
    'this responds to that', so dropped and surviving clashes can be computed
    mathematically instead of guessed.
    """
    parts = sentences(text)[:40]
    nodes = [{"id": f"a{index + 1}", "text": sentence[:200]} for index, sentence in enumerate(parts)]
    attacks = []
    for index, sentence in enumerate(parts):
        if index == 0:
            continue
        if any(marker in sentence.lower() for marker in ATTACK_MARKERS):
            attacks.append((nodes[index]["id"], nodes[index - 1]["id"]))
    return nodes, attacks


def grounded_extension(node_ids, attacks):
    """Least fixed point of the characteristic function F(S).

    F(S) = {a : every attacker of a is attacked by some argument in S}. The
    grounded extension is the least fixed point, always unique, and makes
    'survived', 'defeated' and 'undecided' mathematically determined.
    """
    ids = list(node_ids)
    attack_set = set(attacks)
    attackers = {node: set() for node in ids}
    for source, target in attack_set:
        if source in attackers and target in attackers:
            attackers[target].add(source)
    current = set()
    while True:
        defended = {
            node for node in ids
            if all(any((defender, attacker) in attack_set for defender in current) for attacker in attackers[node])
        }
        if defended == current:
            grounded = defended
            break
        current = defended
    defeated = {target for source, target in attack_set if source in grounded}
    undecided = set(ids) - grounded - defeated
    return {"grounded": sorted(grounded), "defeated": sorted(defeated), "undecided": sorted(undecided)}


def clash_entropy(text, opposing_points):
    """Information-theoretic engagement measures between this speech and the opposing case.

    shannon  - H over the word distribution of the speech (how varied it is).
    novelty  - share of words not present in the opposing case (new content).
    engagement - share of the opponent's content words the speech takes up.
    crossEntropy - H(opposing case || speech) over the shared vocabulary: how
               surprised the opponent's word distribution is by this speech.
               Lower means closer engagement; 0 when nothing is shared.
    """
    words = [word for word in WORD_RE.findall(str(text).lower()) if word not in STOPWORDS]
    opposing_words = [word for word in WORD_RE.findall(" ".join(opposing_points).lower()) if word not in STOPWORDS]
    if not words:
        return {"tokens": 0, "shannon": 0.0, "novelty": 0.0, "engagement": 0.0, "crossEntropy": 0.0}
    counts = Counter(words)
    total = len(words)
    shannon = -sum((count / total) * math.log2(count / total) for count in counts.values())
    text_set = set(words)
    opposing_set = set(opposing_words)
    opposing_counts = Counter(opposing_words)
    novelty = len([word for word in words if word not in opposing_set]) / total
    shared = sorted(text_set & opposing_set)
    engagement = (sum(opposing_counts[word] for word in shared) / len(opposing_words)) if opposing_words else 0.0
    cross_entropy = 0.0
    if shared:
        shared_opposing = sum(opposing_counts[word] for word in shared)
        shared_text = sum(counts[word] for word in shared)
        cross_entropy = -sum(
            (opposing_counts[word] / shared_opposing) * math.log2(counts[word] / shared_text)
            for word in shared if opposing_counts[word] > 0 and counts[word] > 0
        )
    return {
        "tokens": total,
        "shannon": round(shannon, 3),
        "novelty": round(novelty, 3),
        "engagement": round(engagement, 3),
        "crossEntropy": round(cross_entropy, 3),
    }


def analyze(payload):
    text = str(payload.get("text") or "")[:MAX_TEXT]
    motion = str(payload.get("motion") or "")[:300]
    opposing = [str(item)[:600] for item in (payload.get("opposing_points") or []) if str(item).strip()][:4]
    graph = argument_graph(text)
    clash = extract_clash_points(text, motion, opposing)
    nodes, attacks = argument_framework(text)
    extension = grounded_extension([node["id"] for node in nodes], attacks)
    entropy = clash_entropy(text, opposing)
    weighing = min(1.0, len(term_hits(text, WEIGHING_TERMS)) / 4)
    mechanism = min(1.0, len(term_hits(text, MECHANISM_TERMS)) / 4)
    clash_ratio = min(1.0, len(clash) / 4)
    stakeholder_ratio = min(1.0, len(graph["stakeholders"]) / 3)
    nuance = round(((weighing * 0.3) + (mechanism * 0.25) + (clash_ratio * 0.25) + (stakeholder_ratio * 0.2)) * 100)
    return {
        "engine": "python-debate-analyzer",
        "fallacies": analyze_fallacies(text),
        "clash_points": clash,
        "graph": graph,
        "argumentation": {**extension, "arguments": len(nodes), "attacks": len(attacks)},
        "entropy": entropy,
        "nuance_score": nuance,
    }


class handler(BaseHTTPRequestHandler):
    def do_GET(self):
        self._send(200, {"ok": True, "engine": "python-debate-analyzer"})

    def do_POST(self):
        try:
            length = int(self.headers.get("content-length") or 0)
        except ValueError:
            length = 0
        if length > MAX_BODY:
            self._send(413, {"error": "Request is too large."})
            return
        try:
            payload = json.loads(self.rfile.read(length) or b"{}")
        except (json.JSONDecodeError, UnicodeDecodeError):
            payload = {}
        if not isinstance(payload, dict):
            payload = {}
        self._send(200, analyze(payload))

    def _send(self, status, value):
        data = json.dumps(value).encode("utf-8")
        self.send_response(status)
        self.send_header("content-type", "application/json; charset=utf-8")
        self.send_header("cache-control", "no-store")
        self.send_header("content-length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)
