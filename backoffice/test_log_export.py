"""Enhetstester för backoffice/pages/log_export.py.

Fokus: per-kind-fel (`skipped`) från `scripts/db/dump-logs.mjs` får inte se ut
som en tom tabell.
"""

from __future__ import annotations

import unittest

import re

from backoffice import REPO_ROOT
from backoffice.pages import log_export as le


class SkippedWarningsTests(unittest.TestCase):
    def test_each_skipped_kind_becomes_a_warning(self) -> None:
        payload = {
            "kinds": ["errors", "drain"],
            "counts": {"errors": 0, "drain": 0},
            "skipped": {
                "errors": 'relation "engine_version_error_logs" does not exist',
                "drain": "ej chattfiltrerbar: tabellen saknar chatt-kolumn",
            },
            "data": {"errors": [], "drain": []},
        }
        warnings = le._skipped_warnings(payload)
        self.assertEqual(len(warnings), 2)
        self.assertIn("`errors`", warnings[0])
        self.assertIn("does not exist", warnings[0])
        self.assertIn("ej chattfiltrerbar", warnings[1])

    def test_no_skipped_means_no_warnings(self) -> None:
        self.assertEqual(le._skipped_warnings({"skipped": {}}), [])
        self.assertEqual(le._skipped_warnings({}), [])
        self.assertEqual(le._skipped_warnings({"skipped": None}), [])
        self.assertEqual(le._skipped_warnings({"skipped": ["bad-shape"]}), [])


class KindParityTests(unittest.TestCase):
    """Sidans val ska vara exakt de typer `dump-logs.mjs` kan hämta."""

    def test_labels_match_kind_specs(self) -> None:
        source = (REPO_ROOT / "scripts" / "db" / "dump-logs.mjs").read_text(encoding="utf-8")
        block = source.split("const KIND_SPECS = {", 1)[1].split("\n};", 1)[0]
        kinds = set(re.findall(r"^  ([a-z]+): \{", block, flags=re.MULTILINE))
        self.assertIn("defects", kinds)
        self.assertEqual(set(le._KIND_LABELS), kinds)


if __name__ == "__main__":
    unittest.main()
