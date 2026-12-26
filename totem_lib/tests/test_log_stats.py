"""Contract for the connected-object count (evaluation/log_stats.py)."""

from types import SimpleNamespace

import duckdb
import polars as pl
import pytest

from evaluation.log_stats import compute_statistics_db, count_connected_object_pairs
from totem_lib.ocel.ocel_duckdb import create_ocel_schema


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


def _count_in_duckdb(events: list[list[str]], relations: dict[str, list[str]]) -> int:
    """num_connected_object_pairs of the same small log, loaded into DuckDB tables."""
    conn = duckdb.connect()
    create_ocel_schema(conn, [], [])
    for i, objects in enumerate(events):
        conn.execute("INSERT INTO events VALUES (?, 'a', ?)", [f"e{i}", i])
        for obj in sorted(set(objects)):
            conn.execute("INSERT INTO event_object VALUES (?, ?, NULL)", [f"e{i}", obj])
    for obj, targets in relations.items():
        conn.execute("INSERT INTO objects VALUES (?, 't')", [obj])
        for target in targets:
            conn.execute("INSERT INTO object_relations VALUES (?, ?, NULL)", [obj, target])
    return compute_statistics_db(SimpleNamespace(conn=conn)).num_connected_object_pairs


def test_duckdb_counts_the_same_connected_pairs():
    events = [["a", "b"], ["b", "a", "c"], ["d", "d"], ["a", "unknown"], []]
    relations = {"a": ["b"], "b": [], "c": ["d"], "d": ["c"], "e": ["e", "unknown"]}
    assert _count_in_duckdb(events, relations) == 4  # ab, ac, bc, cd
    assert count_connected_object_pairs(_ocel(events, relations)) == 4


def test_a_case_centric_log_connects_no_objects():
    """One object per event and no object-to-object relations: measured, and zero."""
    assert _count_in_duckdb([["a"], ["a"], ["b"]], {"a": [], "b": []}) == 0
