"""Parity tests: Python mirrors against fixtures generated from the TypeScript engines."""

import importlib.util
import json
import pathlib
import unittest

ROOT = pathlib.Path(__file__).resolve().parents[1]
MODULE_PATH = ROOT / "python" / "verdict_math.py"
spec = importlib.util.spec_from_file_location("verdict_math", MODULE_PATH)
verdict_math = importlib.util.module_from_spec(spec)
spec.loader.exec_module(verdict_math)

FIXTURE = json.loads((pathlib.Path(__file__).resolve().parent / "math_parity_fixture.json").read_text(encoding="utf-8"))


class DungParityTests(unittest.TestCase):
    def test_chain_extensions_match_typescript(self):
        data = FIXTURE["dung"]["chain"]
        framework = verdict_math.normalize_framework(data["arguments"], data["attacks"])
        self.assertEqual(verdict_math.complete_extensions(framework), data["complete"])
        self.assertEqual(verdict_math.stable_extensions(framework), data["stable"])
        self.assertEqual(verdict_math.semi_stable_extension(framework), data["semiStable"])
        self.assertEqual(verdict_math.preferred_extensions(framework), data["preferred"])

    def test_mutual_attack_extensions_match_typescript(self):
        data = FIXTURE["dung"]["mutual"]
        framework = verdict_math.normalize_framework(data["arguments"], data["attacks"])
        self.assertEqual(verdict_math.complete_extensions(framework), data["complete"])
        self.assertEqual(sorted(verdict_math.stable_extensions(framework)), sorted(data["stable"]))
        self.assertEqual(verdict_math.semi_stable_extension(framework), data["semiStable"])


class VafParityTests(unittest.TestCase):
    def test_audience_weighting_matches_typescript(self):
        data = FIXTURE["vaf"]
        framework = verdict_math.normalize_framework(["a", "b"], [("a", "b"), ("b", "a")])
        rights = next(audience for audience in data["audiences"] if audience["id"] == "rights")
        security = next(audience for audience in data["audiences"] if audience["id"] == "security")
        self.assertEqual(verdict_math.vaf_grounded(framework, data["values"], rights["values"]), data["groundedRights"])
        self.assertEqual(verdict_math.vaf_grounded(framework, data["values"], security["values"]), data["groundedSecurity"])


class ImpactParityTests(unittest.TestCase):
    def test_expected_utility_and_bayes_update_match(self):
        data = FIXTURE["impact"]
        self.assertAlmostEqual(verdict_math.expected_utility(data["chain"]), data["utility"], places=2)
        self.assertAlmostEqual(verdict_math.log_odds_update(0.5, 4), data["updated"], places=6)


class ClashParityTests(unittest.TestCase):
    def test_js_divergence_matches(self):
        data = FIXTURE["clash"]
        left = verdict_math.term_distribution(data["opponent"], data["vocabulary"])
        right = verdict_math.term_distribution(data["response"], data["vocabulary"])
        self.assertAlmostEqual(verdict_math.jensen_shannon_divergence(left, right), data["divergence"], places=6)


class EntropyParityTests(unittest.TestCase):
    def test_entropy_and_novelty_match(self):
        data = FIXTURE["entropy"]
        self.assertAlmostEqual(verdict_math.shannon_entropy(data["text"]), data["entropy"], places=6)
        novelty = verdict_math.marginal_novelty(data["previous"], data["current"])
        self.assertAlmostEqual(novelty["entropy"], data["novelty"]["entropy"], places=6)
        self.assertAlmostEqual(novelty["novelty"], data["novelty"]["novelty"], places=2)
        self.assertAlmostEqual(novelty["redundancy"], data["novelty"]["redundancy"], places=2)


class RatingsParityTests(unittest.TestCase):
    def test_plackett_luce_matches_typescript(self):
        data = FIXTURE["ratings"]
        output = verdict_math.plackett_luce_update(data["input"], data["order"])
        for mirrored, expected in zip(output, data["output"]):
            self.assertAlmostEqual(mirrored["mu"], expected["mu"], delta=0.06)
            self.assertAlmostEqual(mirrored["sigma"], expected["sigma"], delta=0.06)


class FacetsParityTests(unittest.TestCase):
    def test_mfrm_severity_matches_typescript(self):
        data = FIXTURE["mfrm"]
        result = verdict_math.estimate_facets(data["scores"])
        for judge, expected in data["severity"].items():
            self.assertAlmostEqual(result["judgeSeverity"][judge], expected, delta=0.06)


class BtlParityTests(unittest.TestCase):
    def test_side_bias_matches_typescript(self):
        data = FIXTURE["btl"]
        result = verdict_math.fit_btl_side_bias(data["matches"])
        self.assertAlmostEqual(result["sideBias"], data["sideBias"], delta=0.08)


class MinimaxParityTests(unittest.TestCase):
    def test_zero_sum_solution_matches_typescript(self):
        data = FIXTURE["minimax"]
        result = verdict_math.solve_zero_sum(data["payoff"], 1500)
        self.assertAlmostEqual(result["value"], data["value"], delta=0.06)
        for mirrored, expected in zip(result["rowStrategy"], data["rowStrategy"]):
            self.assertAlmostEqual(mirrored, expected, delta=0.1)


if __name__ == "__main__":
    unittest.main()
