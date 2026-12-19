import importlib.util
import pathlib
import unittest

MODULE_PATH = pathlib.Path(__file__).resolve().parents[1] / "api" / "py" / "debate_analyzer.py"
spec = importlib.util.spec_from_file_location("debate_analyzer", MODULE_PATH)
analyzer = importlib.util.module_from_spec(spec)
spec.loader.exec_module(analyzer)


class FallacyTests(unittest.TestCase):
    def test_flags_common_patterns_with_evidence(self):
        flags = analyzer.analyze_fallacies("You are wrong because you are too young. Next thing you know, there will be no freedom.")
        self.assertEqual(sorted(flag["id"] for flag in flags), ["ad-hominem", "slippery-slope"])
        for flag in flags:
            self.assertTrue(flag["evidence"].startswith("…"))
            self.assertTrue(flag["hint"])

    def test_clean_text_has_no_flags(self):
        self.assertEqual(analyzer.analyze_fallacies("The proposition claims X; we answer with two mechanisms."), [])


class ClashTests(unittest.TestCase):
    def test_clash_points_detect_response_language(self):
        points = analyzer.extract_clash_points(
            "However, the opposition assumes costs are fixed. Even if that were true, rural patients lose access.",
            "This House would fund clinics",
            ["Costs would rise for taxpayers."],
        )
        self.assertTrue(points)
        self.assertTrue(all(point["type"] in {"clash", "extension", "weighing"} for point in points))
        self.assertTrue(any(point["markers"] for point in points))


class GraphTests(unittest.TestCase):
    def test_mechanism_chains_score_higher_than_a_list(self):
        chained = analyzer.argument_graph("Clinics close. Because access falls, patients travel. As a result, they delay care. Therefore costs rise later.")
        listed = analyzer.argument_graph("Cars are bad. Schools are good. Trees are green.")
        self.assertGreater(chained["score"], listed["score"])
        self.assertGreaterEqual(chained["edges"], 2)
        self.assertEqual(listed["edges"], 0)


class AnalyzeTests(unittest.TestCase):
    def test_analyze_returns_the_full_contract(self):
        result = analyzer.analyze({
            "text": "Even if costs rise, because access improves for rural patients the benefit outweighs the fee.",
            "motion": "This House would fund clinics",
            "opposing_points": ["Costs rise."],
        })
        self.assertEqual(result["engine"], "python-debate-analyzer")
        for key in ("fallacies", "clash_points", "graph", "nuance_score"):
            self.assertIn(key, result)
        self.assertGreaterEqual(result["nuance_score"], 0)
        self.assertLessEqual(result["nuance_score"], 100)

    def test_malformed_payloads_do_not_crash(self):
        for payload in ({}, {"text": 42}, {"opposing_points": "nope"}):
            self.assertIn("graph", analyzer.analyze(payload))


if __name__ == "__main__":
    unittest.main()
