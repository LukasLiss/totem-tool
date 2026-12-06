"""Tests for the OC-DFG token animation steps (ocdfg_flows_from_ocel_db)."""

import sys
from collections import Counter
from pathlib import Path

import duckdb
import pytest

sys.path.insert(0, str(Path(__file__).parent.parent.parent / "src"))

from totem_lib.dfg.ocdfg_db import NewOCDFGDb
from totem_lib.dfg.ocdfg_flows import ocdfg_flows_from_ocel_db
from totem_lib.ocel.importer_db import import_ocel_db
from totem_lib.ocel.ocel_duckdb import OcelDuckDB, create_ocel_schema

TEST_DATA = Path(__file__).parent.parent.parent / "test_data" / "small"
DATASET = TEST_DATA / "container_logistics.json"


def _db(events, objects, relations):
    """A synthetic in-memory log: events (id, activity, ts), objects (id, type), (event, object)."""
    conn = duckdb.connect(":memory:")
    create_ocel_schema(conn, [], [])
    conn.executemany("INSERT INTO events VALUES (?, ?, ?)", events)
    conn.executemany("INSERT INTO objects VALUES (?, ?)", objects)
    conn.executemany("INSERT INTO event_object VALUES (?, ?, NULL)", relations)
    return OcelDuckDB._from_prepared_connection(conn, [], [])


@pytest.fixture
def small_db():
    # o1 (order): create@0 -> pack@100 -> ship@100 (same timestamp: 0 s step)
    # i1, i2 (item): pack@100 -> ship@400; i2 also pick@50 before pack
    # i3 (item): only one event, so no step
    db = _db(
        events=[
            ("e1", "create", 0),
            ("e2", "pick", 50),
            ("e3", "pack", 100),
            ("e4", "ship", 100),
            ("e5", "ship", 400),
            ("e6", "pick", 500),
        ],
        objects=[("o1", "order"), ("i1", "item"), ("i2", "item"), ("i3", "item")],
        relations=[
            ("e1", "o1"),
            ("e3", "o1"),
            ("e4", "o1"),
            ("e2", "i2"),
            ("e3", "i1"),
            ("e3", "i2"),
            ("e5", "i1"),
            ("e5", "i2"),
            ("e6", "i3"),
        ],
    )
    yield db
    db.conn.close()


def _steps(result):
    """Decode the column-oriented result into (object_type, source, target, start, duration) rows."""
    acts = result["activities"]
    types = result["object_types"]
    obj_types = result["objects"]["type"]
    f = result["flows"]
    return [
        (types[obj_types[o]], acts[s], acts[t], start, dur)
        for o, s, t, start, dur in zip(f["object"], f["source"], f["target"], f["start"], f["duration"])
    ]


def test_steps_of_a_small_log(small_db):
    result = ocdfg_flows_from_ocel_db(small_db)
    assert sorted(_steps(result)) == sorted([
        ("order", "create", "pack", 0, 100),
        ("order", "pack", "ship", 100, 0),
        ("item", "pick", "pack", 50, 50),
        ("item", "pack", "ship", 100, 300),
        ("item", "pack", "ship", 100, 300),
    ])
    # i3 has a single event: no step, and it is not counted.
    assert result["total_objects"] == 3
    assert result["objects"]["variant_rank"] is None


def test_steps_are_sorted_by_start(small_db):
    starts = ocdfg_flows_from_ocel_db(small_db)["flows"]["start"]
    assert starts == sorted(starts)


def test_object_type_filter(small_db):
    result = ocdfg_flows_from_ocel_db(small_db, object_types=["order"])
    assert {row[0] for row in _steps(result)} == {"order"}
    assert result["total_objects"] == 1


def test_variant_ranks(small_db):
    result = ocdfg_flows_from_ocel_db(small_db, variant_ranks=True)
    objects = result["objects"]
    types = result["object_types"]
    ranks = {}
    for index, (type_index, rank) in enumerate(zip(objects["type"], objects["variant_rank"])):
        ranks.setdefault(types[type_index], []).append(rank)
    # order: one variant. The three item variants occur once each, so the
    # tie is broken by trace: "pack|ship" (i1) < "pick" (i3) < "pick|pack|ship" (i2).
    # i3 has no step but is listed too (for its start and end), after the others.
    assert ranks["order"] == [1]
    assert sorted(ranks["item"]) == [1, 2, 3]
    assert objects["variant_rank"][-1] == 2


@pytest.fixture
def tied_db():
    """Three item variants, two objects each: a→b, a→c, a→d (listed out of order)."""
    events, relations = [], []
    for n, (obj, second) in enumerate([("x1", "d"), ("x2", "b"), ("x3", "c"), ("x4", "d"), ("x5", "b"), ("x6", "c")]):
        events += [(f"{obj}-1", "a", n), (f"{obj}-2", second, n + 10)]
        relations += [(f"{obj}-1", obj), (f"{obj}-2", obj)]
    db = _db(events=events, objects=[(f"x{i}", "item") for i in range(1, 7)], relations=relations)
    yield db
    db.conn.close()


def test_equally_frequent_variants_are_ranked_by_trace(tied_db):
    variants = NewOCDFGDb.compute_variants(tied_db)["item"]["variants"]
    assert [v["trace"] for v in variants] == [["a", "b"], ["a", "c"], ["a", "d"]]
    assert [v["count"] for v in variants] == [2, 2, 2]


def test_graph_and_animation_rank_ties_alike(tied_db):
    graph, _ = NewOCDFGDb.from_ocel_db_with_variant_ranks(tied_db)
    arc_rank = {v: graph.edges["a", v, "item"]["variant_rank"] for v in ("b", "c", "d")}
    assert arc_rank == {"b": 1, "c": 2, "d": 3}

    result = ocdfg_flows_from_ocel_db(tied_db, variant_ranks=True)
    acts = result["activities"]
    flows = result["flows"]
    for obj, target in zip(flows["object"], flows["target"]):
        # Every variant here has one arc of its own, so the ranks must match.
        assert result["objects"]["variant_rank"][obj] == arc_rank[acts[target]]


def test_single_event_objects_only():
    db = _db(events=[("e1", "a", 0)], objects=[("o1", "t")], relations=[("e1", "o1")])
    try:
        result = ocdfg_flows_from_ocel_db(db, variant_ranks=True)
        assert result["flows"]["object"] == []
        assert result["total_objects"] == 0
        # No step, but the object starts and ends at its one event.
        assert result["objects"]["type"] == [0]
        assert result["starts"] == {"object": [0], "activity": [0], "time": [0]}
        assert result["ends"] == {"object": [0], "activity": [0], "time": [0]}
    finally:
        db.conn.close()


def test_empty_result():
    db = _db(events=[("e1", "a", 0)], objects=[("o1", "t")], relations=[("e1", "o1")])
    try:
        # A type without objects: nothing at all.
        result = ocdfg_flows_from_ocel_db(db, object_types=["other"], variant_ranks=True)
        assert result["flows"]["object"] == []
        assert result["starts"]["object"] == []
        assert result["ends"]["object"] == []
        assert result["total_objects"] == 0
        assert result["objects"]["variant_rank"] == []
    finally:
        db.conn.close()


def _events(result, key):
    """Decode starts or ends into (object id index, object type, activity, time) rows."""
    acts = result["activities"]
    types = result["object_types"]
    obj_types = result["objects"]["type"]
    e = result[key]
    return [(o, types[obj_types[o]], acts[a], t) for o, a, t in zip(e["object"], e["activity"], e["time"])]


def test_first_and_last_events(small_db):
    result = ocdfg_flows_from_ocel_db(small_db)
    starts = [(t, a, time) for _, t, a, time in _events(result, "starts")]
    ends = [(t, a, time) for _, t, a, time in _events(result, "ends")]
    assert sorted(starts) == sorted([
        ("order", "create", 0), ("item", "pick", 50), ("item", "pack", 100), ("item", "pick", 500),
    ])
    assert sorted(ends) == sorted([
        ("order", "ship", 100), ("item", "ship", 400), ("item", "ship", 400), ("item", "pick", 500),
    ])
    # Sorted by time, each object once.
    for key in ("starts", "ends"):
        assert result[key]["time"] == sorted(result[key]["time"])
        assert len(set(result[key]["object"])) == len(result["objects"]["type"]) == 4
    # Objects with a step keep their place: their indices come first.
    assert result["total_objects"] == 3


def _dfg_terminal_arc_weights(graph):
    """(kind, object type, activity) -> weight of every start and end arc."""
    weights = {}
    for u, v, otype, data in graph.edges(keys=True, data=True):
        if str(u).startswith("__start__:"):
            weights[("start", otype, v)] = data["weight"]
        elif str(v).startswith("__end__:"):
            weights[("end", otype, u)] = data["weight"]
    return weights


def _terminal_counts(result):
    counts = Counter(("start", t, a) for _, t, a, _ in _events(result, "starts"))
    counts.update(("end", t, a) for _, t, a, _ in _events(result, "ends"))
    return dict(counts)


@pytest.mark.parametrize("object_types", [None, ["order"]])
def test_starts_and_ends_add_up_to_the_dfg_terminal_arcs_small(small_db, object_types):
    graph = NewOCDFGDb.from_ocel_db(small_db, object_types=object_types)
    result = ocdfg_flows_from_ocel_db(small_db, object_types=object_types)
    assert _terminal_counts(result) == _dfg_terminal_arc_weights(graph)


def _dfg_activity_arc_weights(graph):
    """(object type, source, target) -> weight of every arc between two activities."""
    weights = {}
    for u, v, otype, data in graph.edges(keys=True, data=True):
        if str(u).startswith(("__start__:", "__end__:")) or str(v).startswith(("__start__:", "__end__:")):
            continue
        weights[(otype, u, v)] = data["weight"]
    return weights


@pytest.mark.parametrize("object_types", [None, ["order"]])
def test_steps_add_up_to_the_dfg_arcs_small(small_db, object_types):
    graph = NewOCDFGDb.from_ocel_db(small_db, object_types=object_types)
    counts = Counter((t, s, g) for t, s, g, _, _ in _steps(ocdfg_flows_from_ocel_db(small_db, object_types=object_types)))
    assert dict(counts) == _dfg_activity_arc_weights(graph)


def test_steps_add_up_to_the_dfg_arcs_dataset():
    db = import_ocel_db(str(DATASET))
    try:
        graph = NewOCDFGDb.from_ocel_db(db)
        result = ocdfg_flows_from_ocel_db(db, variant_ranks=True)
        counts = Counter((t, s, g) for t, s, g, _, _ in _steps(result))
        assert dict(counts) == _dfg_activity_arc_weights(graph)
        assert all(d >= 0 for d in result["flows"]["duration"])
        assert len(result["objects"]["variant_rank"]) == len(result["objects"]["type"])
        assert _terminal_counts(result) == _dfg_terminal_arc_weights(graph)
    finally:
        db.close()
