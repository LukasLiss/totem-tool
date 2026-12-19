"""Contract for the connected-object count (evaluation/log_stats.py)."""

from types import SimpleNamespace

import polars as pl
import pytest

from evaluation.log_stats import count_connected_object_pairs


def _ocel(events: list[list[str]], relations: dict[str, list[str]]):
    return SimpleNamespace(
        events=pl.DataFrame({"_objects": events}, schema={"_objects": pl.List(pl.Utf8)}),
        objects=pl.DataFrame(
            {"_objId": list(relations), "_targetObjects": list(relations.values())},
            schema={"_objId": pl.Utf8, "_targetObjects": pl.List(pl.Utf8)}),
    )


@pytest.mark.parametrize("batch_rows", [1, 5, 1_000])
def test_each_connected_pair_counts_once_whatever_connects_it(batch_rows):
    ocel = _ocel(
        # a-b twice, and b-c, a-c; a repeated object is not connected to itself
        events=[["a", "b"], ["b", "a", "c"], ["d", "d"], []],
        # a-b again and c-d both ways; e-e and the unknown object do not count
        relations={"a": ["b"], "b": [], "c": ["d"], "d": ["c"], "e": ["e", "unknown"]},
    )
    assert count_connected_object_pairs(ocel, batch_rows) == 4  # ab, ac, bc, cd


def test_a_log_without_connections_has_none():
    assert count_connected_object_pairs(_ocel([["a"], ["b"]], {"a": [], "b": []})) == 0
