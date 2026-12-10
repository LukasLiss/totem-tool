"""Projection of an OC-DFG asset and of a log into per-object-type pieces."""

import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).parent.parent.parent / "src"))

from totem_lib.dfg.conformance import (  # noqa: E402
    OCDFGModelError,
    end_node,
    model_activities,
    object_traces,
    object_type_counts,
    project_ocdfg_asset,
    split_pseudo_node,
    start_node,
)
from totem_lib.ocel.importer_db import import_ocel_db  # noqa: E402

TEST_DATA = Path(__file__).parent.parent.parent / "test_data" / "small"
CONTAINER_LOG = TEST_DATA / "container_logistics.json"


def two_type_model():
    """An order/item model, deliberately asymmetric between the two layers."""
    return {
        "schema": "ocdfg",
        "version": 1,
        "name": "orders",
        "object_types": ["item", "order"],
        "activities": ["place order", "check availability", "pick item", "pack items"],
        "edges": [
            {"source": "__start__:order", "target": "place order", "object_type": "order"},
            {"source": "place order", "target": "pack items", "object_type": "order"},
            {"source": "pack items", "target": "__end__:order", "object_type": "order"},
            {"source": "__start__:item", "target": "place order", "object_type": "item"},
            {"source": "place order", "target": "check availability", "object_type": "item"},
            {"source": "check availability", "target": "pick item", "object_type": "item"},
            {"source": "pick item", "target": "pack items", "object_type": "item"},
            {"source": "pack items", "target": "__end__:item", "object_type": "item"},
        ],
    }


def test_each_object_type_becomes_its_own_layer():
    layers = project_ocdfg_asset(two_type_model())

    assert sorted(layers) == ["item", "order"]

    order = layers["order"]
    assert order.start_node == "__start__:order"
    assert order.end_node == "__end__:order"
    assert order.activities == ("pack items", "place order")
    assert order.edges == frozenset(
        {
            ("__start__:order", "place order"),
            ("place order", "pack items"),
            ("pack items", "__end__:order"),
        }
    )

    item = layers["item"]
    # "check availability" and "pick item" belong to the item layer only.
    assert item.activities == (
        "check availability",
        "pack items",
        "pick item",
        "place order",
    )
    assert not order.has_edge("check availability", "pick item")
    assert item.has_edge("check availability", "pick item")


def test_successors_are_sorted_so_model_moves_are_deterministic():
    model = two_type_model()
    model["activities"].append("cancel item")
    model["edges"].append(
        {"source": "check availability", "target": "cancel item", "object_type": "item"}
    )
    item = project_ocdfg_asset(model)["item"]

    # Two outgoing edges; a fixed order keeps the chosen alignment stable.
    assert item.successors_of("check availability") == ("cancel item", "pick item")
    assert item.successors_of("pack items") == ("__end__:item",)
    assert item.successors_of("nothing here") == ()


def test_object_types_argument_restricts_the_projection():
    layers = project_ocdfg_asset(two_type_model(), object_types=["order"])
    assert list(layers) == ["order"]

    # An unknown name is ignored rather than raising: the caller reports
    # object types the model lacks, it does not fail the whole check.
    assert project_ocdfg_asset(two_type_model(), object_types=["nope"]) == {}


def test_a_declared_type_with_no_edges_still_gets_an_empty_layer():
    model = two_type_model()
    model["object_types"].append("package")
    layers = project_ocdfg_asset(model)

    assert "package" in layers
    assert layers["package"].is_empty()
    assert layers["package"].activities == ()
    assert layers["package"].nodes == ("__start__:package", "__end__:package")


def test_a_layer_of_only_start_and_end_is_projected():
    model = {
        "schema": "ocdfg",
        "version": 1,
        "object_types": ["blank"],
        "activities": [],
        "edges": [
            {"source": "__start__:blank", "target": "__end__:blank", "object_type": "blank"}
        ],
    }
    layer = project_ocdfg_asset(model)["blank"]

    assert layer.activities == ()
    assert not layer.is_empty()
    assert layer.has_edge("__start__:blank", "__end__:blank")


def test_pseudo_node_helpers_round_trip():
    assert start_node("item") == "__start__:item"
    assert end_node("item") == "__end__:item"
    assert split_pseudo_node("__start__:item") == ("start", "item")
    assert split_pseudo_node("__end__:item") == ("end", "item")
    assert split_pseudo_node("pick item") == (None, None)


def test_model_activities_lists_every_declared_activity():
    assert model_activities(two_type_model()) == frozenset(
        {"place order", "check availability", "pick item", "pack items"}
    )
    assert model_activities({"activities": "not a list"}) == frozenset()


@pytest.mark.parametrize(
    "mutate, message",
    [
        (lambda m: m.update(schema="totem"), 'must declare "schema"'),
        (lambda m: m.update(version=2), "Unsupported OC-DFG schema version"),
        (lambda m: m.update(object_types="item"), '"object_types" must be a list'),
        (lambda m: m.update(activities={}), '"activities" must be a list'),
        (lambda m: m.update(edges={}), '"edges" must be a list'),
        (lambda m: m["object_types"].append("   "), "non-empty name"),
    ],
)
def test_malformed_models_are_rejected(mutate, message):
    model = two_type_model()
    mutate(model)
    with pytest.raises(OCDFGModelError, match=message):
        project_ocdfg_asset(model)


def test_an_edge_referencing_an_unknown_activity_is_rejected():
    model = two_type_model()
    model["edges"].append(
        {"source": "pick item", "target": "teleport", "object_type": "item"}
    )
    with pytest.raises(OCDFGModelError, match='unknown activity "teleport"'):
        project_ocdfg_asset(model)


def test_an_edge_touching_another_types_pseudo_node_is_rejected():
    model = two_type_model()
    model["edges"].append(
        {"source": "__start__:order", "target": "pick item", "object_type": "item"}
    )
    with pytest.raises(OCDFGModelError, match='the start node of "order"'):
        project_ocdfg_asset(model)


def test_a_non_mapping_model_is_rejected():
    with pytest.raises(OCDFGModelError, match="must be a JSON object"):
        project_ocdfg_asset(["not", "a", "model"])


# ---------------------------------------------------------------------------
# Log projection
# ---------------------------------------------------------------------------


def test_object_traces_are_grouped_and_ordered():
    db = import_ocel_db(str(CONTAINER_LOG))
    try:
        traces = list(object_traces(db))
        assert traces

        seen_objects = {trace.object_id for trace in traces}
        assert len(seen_objects) == len(traces), "each object appears exactly once"

        for trace in traces:
            assert len(trace.event_ids) == len(trace.activities) == len(trace.timestamps)
            assert len(trace) == len(trace.activities)
            assert trace.activities, "an object with no events is never yielded"
            # Log order: non-decreasing timestamps within one object.
            assert list(trace.timestamps) == sorted(trace.timestamps)
    finally:
        db.close()


def test_object_traces_can_be_restricted_to_object_types():
    db = import_ocel_db(str(CONTAINER_LOG))
    try:
        all_types = {trace.object_type for trace in object_traces(db)}
        one_type = sorted(all_types)[0]

        restricted = list(object_traces(db, object_types=[one_type]))
        assert restricted
        assert {trace.object_type for trace in restricted} == {one_type}

        # An empty selection means "nothing", not "everything".
        assert list(object_traces(db, object_types=[])) == []
    finally:
        db.close()


def test_object_type_counts_match_the_traces():
    db = import_ocel_db(str(CONTAINER_LOG))
    try:
        counted = object_type_counts(db)
        from collections import Counter

        grouped = Counter(trace.object_type for trace in object_traces(db))
        assert counted == dict(grouped)
        assert object_type_counts(db, object_types=[]) == {}
    finally:
        db.close()


def test_traces_reproduce_the_directly_follows_edges_of_discovery():
    """A model discovered from a log must replay on that log.

    This is the invariant the whole feature rests on, so it is pinned at the
    projection level too: every directly-follows pair the traces produce is an
    edge the discovery finds, and vice versa.
    """
    from totem_lib.dfg.ocdfg_db import NewOCDFGDb

    db = import_ocel_db(str(CONTAINER_LOG))
    try:
        discovered = NewOCDFGDb.from_ocel_db(db)
        discovered_edges = {
            (source, target, key) for source, target, key in discovered.edges(keys=True)
        }

        from_traces = set()
        for trace in object_traces(db):
            nodes = (
                [start_node(trace.object_type)]
                + list(trace.activities)
                + [end_node(trace.object_type)]
            )
            for source, target in zip(nodes, nodes[1:]):
                from_traces.add((source, target, trace.object_type))

        assert from_traces == discovered_edges
    finally:
        db.close()
