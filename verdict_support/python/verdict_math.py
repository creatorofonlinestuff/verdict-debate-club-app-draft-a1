"""Python mirrors of Verdict Support's argumentation and tabulation models.

Kept in sync with the TypeScript engines in ``src/lib/models`` (and
``src/lib/dung.ts``). The parity tests in ``python_tests/test_verdict_math.py``
compare these implementations against fixtures generated from the TypeScript
engines, so a drifting formula fails a test instead of silently disagreeing.

Stdlib only: these helpers run in the same constrained runtimes as the rest of
``python/``.
"""

from __future__ import annotations

import math
from typing import Iterable

# ---------------------------------------------------------------------------
# Dung argumentation
# ---------------------------------------------------------------------------


def normalize_framework(arguments: Iterable[str], attacks: Iterable[tuple[str, str]]) -> dict:
    args: list[str] = []
    for value in arguments:
        name = str(value or "").strip()[:120]
        if name and name not in args:
            args.append(name)
        if len(args) >= 40:
            break
    known = set(args)
    seen: set[str] = set()
    clean_attacks: list[tuple[str, str]] = []
    for pair in attacks:
        if not isinstance(pair, (list, tuple)) or len(pair) < 2:
            continue
        source, target = str(pair[0]), str(pair[1])
        if source not in known or target not in known:
            continue
        key = f"{source}->{target}"
        if key in seen:
            continue
        seen.add(key)
        clean_attacks.append((source, target))
        if len(clean_attacks) >= 160:
            break
    return {"arguments": args, "attacks": clean_attacks}


def attackers_of(framework: dict, target: str) -> list[str]:
    return [source for source, to in framework["attacks"] if to == target]


def attacked_by(framework: dict, members: Iterable[str]) -> set[str]:
    member_set = set(members)
    return {to for source, to in framework["attacks"] if source in member_set}


def is_conflict_free(framework: dict, members: Iterable[str]) -> bool:
    member_set = set(members)
    return not any(source in member_set and target in member_set for source, target in framework["attacks"])


def _is_defended(framework: dict, member_set: set[str], argument: str) -> bool:
    attackers = attackers_of(framework, argument)
    if not attackers:
        return True
    for attacker in attackers:
        if attacker in member_set:
            return False
        if not any(source in member_set and target == attacker for source, target in framework["attacks"]):
            return False
    return True


def grounded_extension(framework: dict) -> list[str]:
    extension: set[str] = set()
    changed = True
    while changed:
        changed = False
        for argument in framework["arguments"]:
            if argument in extension:
                continue
            if argument in attacked_by(framework, extension):
                continue
            if not _is_defended(framework, extension, argument):
                continue
            extension.add(argument)
            changed = True
    return [argument for argument in framework["arguments"] if argument in extension]


def complete_extensions(framework: dict) -> list[list[str]]:
    arguments = framework["arguments"]
    count = len(arguments)
    if count == 0:
        return [[]]
    if count > 16:
        return [grounded_extension(framework)]
    position = {argument: index for index, argument in enumerate(arguments)}
    attack_masks = [0] * count
    for source, target in framework["attacks"]:
        attack_masks[position[source]] |= 1 << position[target]
    complete: list[int] = []
    for mask in range(1 << count):
        conflict = any((mask & (1 << index)) and (attack_masks[index] & mask) for index in range(count))
        if conflict:
            continue
        counter_attacked = 0
        for index in range(count):
            if mask & (1 << index):
                counter_attacked |= attack_masks[index]
        defended = True
        for index in range(count):
            if not (mask & (1 << index)):
                continue
            attacker_mask = 0
            for other in range(count):
                if attack_masks[other] & (1 << index):
                    attacker_mask |= 1 << other
            if attacker_mask & ~counter_attacked:
                defended = False
                break
        if not defended:
            continue
        closed = True
        for index in range(count):
            if mask & (1 << index):
                continue
            attacker_mask = 0
            for other in range(count):
                if attack_masks[other] & (1 << index):
                    attacker_mask |= 1 << other
            if (attacker_mask & ~counter_attacked) == 0:
                closed = False
                break
        if closed:
            complete.append(mask)
    return [[argument for index, argument in enumerate(arguments) if mask & (1 << index)] for mask in complete]


def preferred_extensions(framework: dict) -> list[list[str]]:
    complete = complete_extensions(framework)
    position = {argument: index for index, argument in enumerate(framework["arguments"])}

    def mask_of(extension: list[str]) -> int:
        result = 0
        for argument in extension:
            result |= 1 << position[argument]
        return result

    masks = [mask_of(extension) for extension in complete]
    return [extension for extension, mask in zip(complete, masks) if not any(other != mask and (other & mask) == mask for other in masks)]


def stable_extensions(framework: dict) -> list[list[str]]:
    result = []
    for extension in complete_extensions(framework):
        attacked = attacked_by(framework, extension)
        if all(argument in extension or argument in attacked for argument in framework["arguments"]):
            result.append(extension)
    return result


def semi_stable_extension(framework: dict) -> list[str]:
    candidates = []
    for extension in complete_extensions(framework):
        attacked = attacked_by(framework, extension)
        undecided = [argument for argument in framework["arguments"] if argument not in extension and argument not in attacked]
        candidates.append((len(undecided), -len(extension), "|".join(sorted(extension)), extension))
    candidates.sort()
    return candidates[0][3] if candidates else []


# ---------------------------------------------------------------------------
# Value-based argumentation
# ---------------------------------------------------------------------------


def audience_defeats(framework: dict, argument_values: dict[str, str], values: list[str]) -> list[tuple[str, str]]:
    ranking = {value: index for index, value in enumerate(values)}
    fallback = len(values)
    result = []
    for source, target in framework["attacks"]:
        attacker = ranking.get(argument_values.get(source, "default"), fallback)
        defender = ranking.get(argument_values.get(target, "default"), fallback)
        if attacker <= defender:
            result.append((source, target))
    return result


def vaf_grounded(framework: dict, argument_values: dict[str, str], values: list[str]) -> list[str]:
    weighted = {"arguments": framework["arguments"], "attacks": audience_defeats(framework, argument_values, values)}
    return grounded_extension(weighted)


# ---------------------------------------------------------------------------
# Impact calculus
# ---------------------------------------------------------------------------

DEFAULT_IMPACT = {"link": 0.7, "internalLink": 0.6, "brink": 0.8, "magnitude": 60, "timeframeYears": 5}


def sanitize_chain(chain: dict | None) -> dict:
    chain = chain or {}
    clamp_unit = lambda value, fallback: min(1.0, max(0.0, float(value) if value is not None and math.isfinite(float(value)) else fallback))
    return {
        "link": clamp_unit(chain.get("link"), DEFAULT_IMPACT["link"]),
        "internalLink": clamp_unit(chain.get("internalLink"), DEFAULT_IMPACT["internalLink"]),
        "brink": clamp_unit(chain.get("brink"), DEFAULT_IMPACT["brink"]),
        "magnitude": min(100.0, max(1.0, float(chain.get("magnitude", DEFAULT_IMPACT["magnitude"])))),
        "timeframeYears": min(100.0, max(0.25, float(chain.get("timeframeYears", DEFAULT_IMPACT["timeframeYears"])))),
    }


def expected_utility(chain: dict) -> float:
    clean = sanitize_chain(chain)
    probability = clean["link"] * clean["internalLink"] * clean["brink"]
    return round(probability * clean["magnitude"] / math.sqrt(clean["timeframeYears"]), 2)


def log_odds_update(prior_probability: float, likelihood_ratio: float) -> float:
    prior = min(0.999, max(0.001, prior_probability))
    ratio = min(100.0, max(0.01, likelihood_ratio or 1.0))
    logit = math.log(prior / (1 - prior)) + math.log(ratio)
    logit = min(20.0, max(-20.0, logit))
    return 1 / (1 + math.exp(-logit))


# ---------------------------------------------------------------------------
# Clash divergence and entropy
# ---------------------------------------------------------------------------

STOP_WORDS = set(
    "a an and are as at be because but by can could do does for from had has have how i if in into is it its just like may might more most must my no not of on or our should so some than that the their them then there these they this to too us was we were what when where which while who why will with would you your".split()
)


def tokens(text: str, keep_stop: bool = False) -> list[str]:
    import re

    found = re.findall(r"[a-z][a-z'-]{1,}", str(text or "").lower())
    return found if keep_stop else [token for token in found if token not in STOP_WORDS]


def term_distribution(text: str, vocabulary: list[str]) -> list[float]:
    counts: dict[str, int] = {}
    for token in tokens(text):
        counts[token] = counts.get(token, 0) + 1
    total = sum(counts.values())
    if not total:
        return [0.0] * len(vocabulary)
    return [counts.get(term, 0) / total for term in vocabulary]


def _kl(p: list[float], q: list[float], smoothing: float) -> float:
    total = 0.0
    for value, other in zip(p, q):
        if value <= 0:
            continue
        left = value + smoothing
        right = other + smoothing
        total += left * math.log2(left / right)
    return total


def jensen_shannon_divergence(p: list[float], q: list[float]) -> float:
    length = min(len(p), len(q))
    if not length:
        return 0.0
    smoothing = 0.5 / length
    left = p[:length]
    right = q[:length]
    sum_left = sum(left) or 1.0
    sum_right = sum(right) or 1.0
    normal_left = [value / sum_left for value in left]
    normal_right = [value / sum_right for value in right]
    middle = [(a + b) / 2 for a, b in zip(normal_left, normal_right)]
    return round(0.5 * _kl(normal_left, middle, smoothing) + 0.5 * _kl(normal_right, middle, smoothing), 3)


def shannon_entropy(text: str) -> float:
    found = tokens(text)
    if not found:
        return 0.0
    counts: dict[str, int] = {}
    for token in found:
        counts[token] = counts.get(token, 0) + 1
    entropy = 0.0
    for count in counts.values():
        probability = count / len(found)
        entropy -= probability * math.log2(probability)
    return round(entropy, 3)


def bigrams(found: list[str]) -> list[str]:
    return [f"{found[index]} {found[index + 1]}" for index in range(len(found) - 1)]


def marginal_novelty(previous_texts: list[str], current_text: str) -> dict:
    current = tokens(current_text)
    entropy = shannon_entropy(current_text)
    if not current:
        return {"entropy": 0.0, "conditionalEntropy": 0.0, "novelty": 0.0, "redundancy": 1.0}
    history = {bigram for text in previous_texts for bigram in bigrams(tokens(text))}
    current_bigrams = bigrams(current)
    shared = sum(1 for bigram in current_bigrams if bigram in history)
    overlap = shared / len(current_bigrams) if current_bigrams else 0.0
    conditional = round(entropy * (1 - overlap), 3)
    return {
        "entropy": entropy,
        "conditionalEntropy": conditional,
        "novelty": round(conditional / entropy, 2) if entropy else 0.0,
        "redundancy": round(overlap, 2),
    }


# ---------------------------------------------------------------------------
# Ratings, facets, side bias and minimax
# ---------------------------------------------------------------------------


def plackett_luce_update(ratings: list[dict], order: list[int], learning_rate: float = 0.2, shrink: float = 0.97, scale: float = 3.0) -> list[dict]:
    clean = [{"mu": float(r.get("mu", 25)), "sigma": min(25 / 3, max(0.8, float(r.get("sigma", 25 / 3))))} for r in ratings]
    ranking = []
    for index in order:
        if isinstance(index, int) and 0 <= index < len(clean) and index not in ranking:
            ranking.append(index)
    if len(ranking) < 2:
        return clean
    next_ratings = [dict(r) for r in clean]
    for position in range(len(ranking) - 1):
        remaining = ranking[position:]
        weights = [math.exp(next_ratings[index]["mu"] / scale) for index in remaining]
        total = sum(weights) or 1.0
        for offset, index in enumerate(remaining):
            probability = weights[offset] / total
            outcome = 1.0 if offset == 0 else 0.0
            uncertainty = next_ratings[index]["sigma"] / (25 / 3)
            next_ratings[index]["mu"] = round(next_ratings[index]["mu"] + learning_rate * (outcome - probability) * scale * uncertainty, 2)
    return [{"mu": r["mu"], "sigma": round(max(0.8, r["sigma"] * shrink), 2)} for r in next_ratings]


def estimate_facets(scores: list[dict], iterations: int = 60, tolerance: float = 1e-6) -> dict:
    clean = [s for s in scores if s.get("judge") and s.get("speaker") and isinstance(s.get("score"), (int, float))][:5000]
    judges = sorted({s["judge"] for s in clean})
    speakers = sorted({s["speaker"] for s in clean})
    severity = {judge: 0.0 for judge in judges}
    ability = {speaker: 0.0 for speaker in speakers}
    performed = 0
    for iteration in range(iterations):
        performed = iteration + 1
        change = 0.0
        for speaker in speakers:
            rows = [s for s in clean if s["speaker"] == speaker]
            value = sum(s["score"] - severity[s["judge"]] for s in rows) / max(1, len(rows))
            change = max(change, abs(value - ability[speaker]))
            ability[speaker] = value
        for judge in judges:
            rows = [s for s in clean if s["judge"] == judge]
            value = sum(s["score"] - ability[s["speaker"]] for s in rows) / max(1, len(rows))
            change = max(change, abs(value - severity[judge]))
            severity[judge] = value
        offset = sum(severity.values()) / max(1, len(judges))
        for judge in judges:
            severity[judge] -= offset
        for speaker in speakers:
            ability[speaker] += offset
        if change < tolerance:
            break
    return {
        "judgeSeverity": {judge: round(value, 2) for judge, value in severity.items()},
        "speakerAbility": {speaker: round(value, 2) for speaker, value in ability.items()},
        "iterations": performed,
    }


def _sigmoid(value: float) -> float:
    value = min(20.0, max(-20.0, value))
    return 1 / (1 + math.exp(-value))


def fit_btl_side_bias(matches: list[dict], iterations: int = 500, learning_rate: float = 0.05, l2: float = 0.01) -> dict:
    clean = [m for m in matches if m.get("prop") and m.get("opp") and m["prop"] != m["opp"]][:2000]
    theta: dict[str, float] = {}
    for match in clean:
        theta.setdefault(match["prop"], 0.0)
        theta.setdefault(match["opp"], 0.0)
    gamma = 0.0
    for _ in range(iterations):
        gamma_gradient = 0.0
        gradient: dict[str, float] = {}
        for match in clean:
            probability = _sigmoid(gamma + theta[match["prop"]] - theta[match["opp"]])
            outcome = 1.0 if match["winner"] == "prop" else 0.0 if match["winner"] == "opp" else 0.5
            error = outcome - probability
            gamma_gradient += error
            gradient[match["prop"]] = gradient.get(match["prop"], 0.0) + error
            gradient[match["opp"]] = gradient.get(match["opp"], 0.0) - error
        scale = max(1, len(clean))
        gamma += learning_rate * (gamma_gradient / scale)
        for team in theta:
            theta[team] += learning_rate * (gradient.get(team, 0.0) / scale - l2 * theta[team])
        offset = sum(theta.values()) / max(1, len(theta))
        for team in theta:
            theta[team] -= offset
    decisive = [m for m in clean if m["winner"] != "draw"]
    prop_rate = (sum(1 for m in decisive if m["winner"] == "prop") / len(decisive)) if decisive else 0.5
    return {"sideBias": round(gamma, 3), "propWinRate": round(prop_rate, 3), "strengths": {team: round(value, 2) for team, value in theta.items()}}


def solve_zero_sum(payoff: list[list[float]], iterations: int = 3000) -> dict:
    matrix = [[float(value) if math.isfinite(float(value)) else 0.0 for value in row] for row in payoff if row]
    rows = len(matrix)
    cols = len(matrix[0]) if rows else 0
    if not rows or not cols:
        return {"value": 0.0, "rowStrategy": [], "colStrategy": []}
    row_counts = [0.0] * rows
    col_counts = [0.0] * cols
    for iteration in range(iterations):
        row_total = sum(row_counts) or 1
        col_total = sum(col_counts) or 1
        row_payoff = [sum(row_counts[r] * matrix[r][c] for r in range(rows)) / row_total for c in range(cols)]
        col_payoff = [sum(col_counts[c] * matrix[r][c] for c in range(cols)) / col_total for r in range(rows)]
        temperature = max(0.005, 0.5 / math.sqrt(iteration + 1))
        row_exp = [math.exp(max(-40, min(40, value / temperature))) for value in row_payoff]
        col_exp = [math.exp(max(-40, min(40, -value / temperature))) for value in col_payoff]
        row_scale = sum(row_exp) or 1
        col_scale = sum(col_exp) or 1
        for index in range(rows):
            row_counts[index] += row_exp[index] / row_scale
        for index in range(cols):
            col_counts[index] += col_exp[index] / col_scale
    row_strategy = [count / (sum(row_counts) or 1) for count in row_counts]
    col_strategy = [count / (sum(col_counts) or 1) for count in col_counts]
    value = sum(row_strategy[r] * sum(col_strategy[c] * matrix[r][c] for c in range(cols)) for r in range(rows))
    return {"value": round(value, 3), "rowStrategy": row_strategy, "colStrategy": col_strategy}
