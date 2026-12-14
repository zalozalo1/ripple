from unittest import TestCase

from valory_mvp_smoke_a37ba1db.fixture import normalize_labels


class SmokeTests(TestCase):
    def test_deduplicates_normalized_labels(self):
        self.assertEqual(normalize_labels([" QA ", "qa", "Backend", " "]), ["backend", "qa"])

    def test_empty_input(self):
        self.assertEqual(normalize_labels([]), [])
