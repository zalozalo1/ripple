"""Synthetic helper for the Valory MVP smoke test."""


def normalize_labels(labels):
    return sorted({label.strip().casefold() for label in labels if label.strip()})
