"""Run acceptance examples and a separate review probe. Input comes from the adapter."""
import json
import sys
import unittest

from pagination import list_page


def verify(decision):
    suite = unittest.TestSuite()
    for index, example in enumerate(decision["examples"]):
        def check(case=example):
            actual = list_page(case["items"], case["offset"], case["limit"])
            unittest.TestCase().assertEqual(actual, case["expected"])

        suite.addTest(unittest.FunctionTestCase(check, description=f"decision example {index + 1}"))
    if not suite.countTestCases():
        raise ValueError("decision has no acceptance examples")
    result = unittest.TextTestRunner(verbosity=2).run(suite)
    if not result.wasSuccessful():
        raise SystemExit(1)
    probe = {"items": ["a", "b"], "offset": -1, "limit": 1}
    return {
        "acceptanceExamplesPassed": result.testsRun,
        "reviewProbe": {"input": probe, "observed": list_page(**probe)},
        "missingNegativeOffsetExample": all(case["offset"] >= 0 for case in decision["examples"]),
    }


if __name__ == "__main__":
    print(json.dumps(verify(json.load(sys.stdin))))
