"""Contract for OC-DFG conformance checking.

This pins the behaviour the rest of the stack reads, in four ways:

1. **An independent oracle.** ``_brute_force_cost`` enumerates every alignment
   of a short trace and takes the cheapest, so the 0-1 BFS is checked against
   something that shares none of its code.
2. **The paper's own worked example.** Table 2 / Fig. 4 / Fig. 5(g) of Park,
   Adams & van der Aalst have published expected output, so the hard half of
   the algorithm is pinned against the publication rather than against itself.
3. **Frozen canonical fixtures** that round-trip through the backend's asset
   validator, plus the "no data is None, not 0.0" and empty-model cases.
4. **A JSON determinism contract** — the payload survives
   ``allow_nan=False`` and is stably ordered.
"""

import json
import sys
from itertools import product
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).parent.parent.parent / "src"))

from totem_lib.dfg.conformance import (  # noqa: E402
    LOG_MOVE,
    LOG_MOVE_ARC,
    MODEL_MOVE,
    MODEL_MOVE_ARC,
    NO_ALIGNMENT,
    OPTIMAL,
    SYNC_MOVE,
    aggregate_deviations,
    align_trace,
    conformance_of_ocdfg,
    deviation_arcs_for_alignment,
    min_model_length,
    project_ocdfg_asset,
)
from totem_lib.dfg.conformance.traces import ObjectTrace  # noqa: E402
from totem_lib.dfg.ocdfg_db import NewOCDFGDb  # noqa: E402
from totem_lib.ocel.importer_db import import_ocel_db  # noqa: E402

TEST_DATA = Path(__file__).parent.parent.parent / "test_data" / "small"
CONTAINER_LOG = TEST_DATA / "container_logistics.json"


# ---------------------------------------------------------------------------
# The paper's running example (Fig. 1, Fig. 3, Table 2, Fig. 4, Fig. 5(g))
# ---------------------------------------------------------------------------

PO, CA, CI, PI, PA, CP, DP = (
    "place order",
    "check availability",
    "cancel item",
    "pick item",
    "pack items",
    "create package",
    "deliver package",
)
II, RI = "inspect item", "report item"


def paper_model():
    """Fig. 3(a): the OC-DFG of the running example, item and package layers."""
    return {
        "schema": "ocdfg",
        "version": 1,
        "name": "order handling",
        "object_types": ["item", "package"],
        "activities": [PO, CA, CI, PI, PA, CP, DP],
        "edges": [
            {"source": "__start__:item", "target": PO, "object_type": "item"},
            {"source": PO, "target": CA, "object_type": "item"},
            {"source": CA, "target": PI, "object_type": "item"},
            {"source": CA, "target": CI, "object_type": "item"},
            {"source": CI, "target": "__end__:item", "object_type": "item"},
            {"source": PI, "target": PA, "object_type": "item"},
            {"source": PA, "target": "__end__:item", "object_type": "item"},
            {"source": "__start__:package", "target": CP, "object_type": "package"},
            {"source": CP, "target": PA, "object_type": "package"},
            {"source": PA, "target": DP, "object_type": "package"},
            {"source": DP, "target": "__end__:package", "object_type": "package"},
        ],
    }


# Table 2, projected per object (§4.2).
PAPER_TRACES = {
    "item1": [PO, CA, PI, PA],
    "item2": [PO, CA, PI, PI, II, RI, PA],
    "item3": [PO, CA, PA],
    "package1": [CP, PA, DP],
}


def test_the_papers_alignments_are_reproduced_exactly():
    """Fig. 4: the optimal alignments of package1 and item1-3."""
    layers = project_ocdfg_asset(paper_model())
    item, package = layers["item"], layers["package"]

    # Fig. 4 writes alignments without the silent tau transition into the end
    # node; it is free, carries no position and is never drawn, so compare the
    # visible moves.
    def visible(alignment):
        return [move.kind for move in alignment.moves if not move.silent]

    # item1 fits: every move is synchronous.
    item1 = align_trace(item, PAPER_TRACES["item1"])
    assert item1.status == OPTIMAL
    assert item1.cost == 0
    assert visible(item1) == [SYNC_MOVE] * 4

    # item2 has log moves at e17 (pi), e18 (ii) and e19 (ri).
    item2 = align_trace(item, PAPER_TRACES["item2"])
    assert item2.cost == 3
    assert visible(item2) == [
        SYNC_MOVE, SYNC_MOVE, SYNC_MOVE, LOG_MOVE, LOG_MOVE, LOG_MOVE, SYNC_MOVE
    ]
    assert [m.log_activity for m in item2.moves if m.kind == LOG_MOVE] == [PI, II, RI]

    # item3 has a model move at pick item.
    item3 = align_trace(item, PAPER_TRACES["item3"])
    assert item3.cost == 1
    assert visible(item3) == [SYNC_MOVE, SYNC_MOVE, MODEL_MOVE, SYNC_MOVE]
    assert [
        m.model_node for m in item3.moves if m.kind == MODEL_MOVE and not m.silent
    ] == [PI]

    # package1 fits.
    assert align_trace(package, PAPER_TRACES["package1"]).cost == 0


def test_the_papers_drawn_deviations_are_reproduced_exactly():
    """Fig. 5(g): a self-loop with 1, an arc with 2, and one double line with 1."""
    layers = project_ocdfg_asset(paper_model())
    pairs = [
        (
            ObjectTrace(name, "item" if name.startswith("item") else "package",
                        tuple(), tuple(trace), tuple()),
            align_trace(layers["item" if name.startswith("item") else "package"], trace),
        )
        for name, trace in PAPER_TRACES.items()
    ]
    arcs = {(arc.source, arc.target, arc.kind): arc for arc in aggregate_deviations(pairs, layers)}

    # item2's e17 is a pick item event where the model is already past pick
    # item, so it is a dotted self-loop carrying one event.
    self_loop = arcs[(PI, PI, LOG_MOVE_ARC)]
    assert self_loop.object_type == "item"
    assert (self_loop.objects, self_loop.events) == (1, 1)

    # e18 and e19 become one dotted pick item -> pack items arc with two events.
    between = arcs[(PI, PA, LOG_MOVE_ARC)]
    assert (between.objects, between.events) == (1, 2)
    assert between.activities == (II, RI)

    # item3's model move is a double line bypassing pick item.
    bypass = arcs[(CA, PA, MODEL_MOVE_ARC)]
    assert (bypass.objects, bypass.events) == (1, 0)
    assert bypass.skipped_nodes == (PI,)

    # Nothing else is drawn: item1 and package1 fit.
    assert len(arcs) == 3


# ---------------------------------------------------------------------------
# Independent oracle
# ---------------------------------------------------------------------------


def _brute_force_cost(dfg, trace, max_model_moves=4):
    """Cheapest alignment by exhaustive search, sharing no code with the BFS."""
    best = None
    nodes = list(dfg.nodes)

    def walk(index, node, cost, model_moves):
        nonlocal best
        if best is not None and cost >= best:
            return
        if index == len(trace) and node == dfg.end_node:
            best = cost if best is None else min(best, cost)
            return
        if model_moves > max_model_moves:
            return
        if index < len(trace):
            activity = trace[index]
            if dfg.has_edge(node, activity):
                walk(index + 1, activity, cost, model_moves)
            walk(index + 1, node, cost + 1, model_moves)
        for target in dfg.successors_of(node):
            step = 0 if target == dfg.end_node else 1
            walk(index, target, cost + step, model_moves + 1)

    walk(0, dfg.start_node, 0, 0)
    return best


@pytest.mark.parametrize(
    "trace",
    [
        tuple(combo)
        for length in (0, 1, 2, 3)
        for combo in product([PO, CA, PI, PA, II], repeat=length)
    ],
)
def test_the_search_matches_an_exhaustive_oracle(trace):
    item = project_ocdfg_asset(paper_model())["item"]
    expected = _brute_force_cost(item, trace)
    actual = align_trace(item, trace)
    if expected is None:
        assert actual.status == NO_ALIGNMENT
    else:
        assert actual.status == OPTIMAL
        assert actual.cost == expected


def test_the_moves_of_an_alignment_actually_spell_out_its_cost_and_trace():
    """Whatever path is chosen must be a *valid* alignment, not just a number."""
    item = project_ocdfg_asset(paper_model())["item"]
    for trace in PAPER_TRACES.values():
        alignment = align_trace(item, trace)
        if not alignment.found:
            continue
        assert sum(move.cost for move in alignment.moves) == alignment.cost
        replayed = [
            move.log_activity
            for move in alignment.moves
            if move.kind in (SYNC_MOVE, LOG_MOVE)
        ]
        assert replayed == list(trace)


def test_the_chosen_alignment_is_deterministic():
    item = project_ocdfg_asset(paper_model())["item"]
    trace = [PO, CA, II, PA]
    first = align_trace(item, trace)
    for _ in range(5):
        assert align_trace(item, trace).moves == first.moves


# ---------------------------------------------------------------------------
# Edge cases the paper leaves open
# ---------------------------------------------------------------------------


def test_a_trace_with_no_synchronous_moves_is_drawn_start_to_end():
    layers = project_ocdfg_asset(paper_model())
    item = layers["item"]
    alignment = align_trace(item, [II, RI])

    arcs = deviation_arcs_for_alignment(alignment, item.start_node, item.end_node)
    log_arcs = [arc for arc in arcs if arc.kind == LOG_MOVE_ARC]
    assert {(arc.source, arc.target) for arc in log_arcs} == {
        ("__start__:item", "__end__:item")
    }


def test_consecutive_model_moves_collapse_into_one_bypass():
    layers = project_ocdfg_asset(paper_model())
    item = layers["item"]
    # po then pa: the model demands ca and pi in between.
    alignment = align_trace(item, [PO, PA])
    arcs = deviation_arcs_for_alignment(alignment, item.start_node, item.end_node)
    bypasses = [arc for arc in arcs if arc.kind == MODEL_MOVE_ARC]

    assert len(bypasses) == 1, "a chain of model moves is one arc, not several"
    assert bypasses[0].source == PO
    assert bypasses[0].target == PA
    assert bypasses[0].skipped_nodes == (CA, PI)


def test_a_log_move_matching_the_following_activity_is_a_self_loop_on_it():
    """The second special case, reached only when the first does not apply."""
    layers = project_ocdfg_asset(paper_model())
    item = layers["item"]
    # ca appears twice: the first is synchronous, the second cannot be.
    alignment = align_trace(item, [PO, CA, CA, PI, PA])
    arcs = deviation_arcs_for_alignment(alignment, item.start_node, item.end_node)
    log_arcs = [arc for arc in arcs if arc.kind == LOG_MOVE_ARC]

    assert len(log_arcs) == 1
    assert log_arcs[0].source == log_arcs[0].target == CA


def test_an_unreachable_end_node_yields_no_alignment_not_a_bad_score():
    model = {
        "schema": "ocdfg",
        "version": 1,
        "object_types": ["item"],
        "activities": [PO],
        "edges": [{"source": "__start__:item", "target": PO, "object_type": "item"}],
    }
    item = project_ocdfg_asset(model)["item"]

    assert min_model_length(item) is None
    alignment = align_trace(item, [PO])
    assert alignment.status == NO_ALIGNMENT
    assert alignment.worst_case_cost is None


def test_an_empty_layer_has_no_model_length():
    model = {
        "schema": "ocdfg",
        "version": 1,
        "object_types": ["ghost"],
        "activities": [],
        "edges": [],
    }
    assert min_model_length(project_ocdfg_asset(model)["ghost"]) is None


# ---------------------------------------------------------------------------
# End to end, against a real log
# ---------------------------------------------------------------------------


def asset_from_discovered(graph, name="discovered"):
    """Turn a discovered NewOCDFGDb into the canonical asset JSON."""
    from totem_lib.dfg.conformance import split_pseudo_node

    object_types, activities = set(), set()
    for node in graph.nodes():
        role, object_type = split_pseudo_node(str(node))
        if role:
            object_types.add(object_type)
        else:
            activities.add(str(node))
    edges = sorted(
        {(str(u), str(v), str(key)) for u, v, key in graph.edges(keys=True)}
    )
    return {
        "schema": "ocdfg",
        "version": 1,
        "name": name,
        "object_types": sorted(object_types),
        "activities": sorted(activities),
        "edges": [
            {"source": source, "target": target, "object_type": object_type}
            for source, target, object_type in edges
        ],
    }


def test_a_discovered_model_is_perfectly_fitting_on_its_own_log():
    """The single most valuable check: discovery and conformance must agree."""
    db = import_ocel_db(str(CONTAINER_LOG))
    try:
        asset = asset_from_discovered(NewOCDFGDb.from_ocel_db(db))
        result = conformance_of_ocdfg(asset, db)

        assert result.deviation_arcs == (), "a discovered model has no deviations"
        assert result.fitness == 1.0
        assert result.truncated is False
        assert result.object_types_not_in_model == ()
        assert result.object_types_not_in_log == ()
        assert result.unmapped_activities == ()
        for metrics in result.object_type_metrics:
            assert metrics.objects > 0
            assert metrics.deviating_objects == 0
            assert metrics.unalignable_objects == 0
            assert metrics.fitness == 1.0
    finally:
        db.close()


def test_removing_an_arc_from_the_model_produces_exactly_one_kind_of_deviation():
    db = import_ocel_db(str(CONTAINER_LOG))
    try:
        asset = asset_from_discovered(NewOCDFGDb.from_ocel_db(db))
        # Drop one ordinary activity-to-activity edge.
        droppable = next(
            edge
            for edge in asset["edges"]
            if not edge["source"].startswith("__")
            and not edge["target"].startswith("__")
        )
        asset["edges"] = [edge for edge in asset["edges"] if edge != droppable]

        result = conformance_of_ocdfg(asset, db)
        assert result.deviation_arcs, "removing a used arc must show up"
        assert result.fitness is not None and result.fitness < 1.0
        assert {arc.object_type for arc in result.deviation_arcs} == {
            droppable["object_type"]
        }
    finally:
        db.close()


def test_an_object_type_only_in_the_log_is_reported_not_ignored():
    db = import_ocel_db(str(CONTAINER_LOG))
    try:
        asset = asset_from_discovered(NewOCDFGDb.from_ocel_db(db))
        dropped = asset["object_types"][0]
        asset["object_types"] = [t for t in asset["object_types"] if t != dropped]
        asset["edges"] = [e for e in asset["edges"] if e["object_type"] != dropped]

        result = conformance_of_ocdfg(asset, db)
        assert dropped in result.object_types_not_in_model
        assert dropped not in {m.object_type for m in result.object_type_metrics}
    finally:
        db.close()


def test_an_object_type_only_in_the_model_gets_none_not_zero():
    db = import_ocel_db(str(CONTAINER_LOG))
    try:
        asset = asset_from_discovered(NewOCDFGDb.from_ocel_db(db))
        asset["object_types"].append("ghost")
        asset["activities"].append("haunt")
        asset["edges"].append(
            {"source": "__start__:ghost", "target": "haunt", "object_type": "ghost"}
        )
        asset["edges"].append(
            {"source": "haunt", "target": "__end__:ghost", "object_type": "ghost"}
        )

        result = conformance_of_ocdfg(asset, db)
        ghost = next(m for m in result.object_type_metrics if m.object_type == "ghost")
        assert ghost.objects == 0
        assert ghost.fitness is None, "no data is None, never 0.0"
        assert "ghost" in result.object_types_not_in_log
        assert result.fitness == 1.0, "an absent type must not drag the score down"
    finally:
        db.close()


# ---------------------------------------------------------------------------
# Wire contract
# ---------------------------------------------------------------------------


def test_a_layer_with_no_route_to_its_end_is_reported_not_silent():
    """Otherwise it is indistinguishable from "nothing to report".

    Found while verifying against a real log: deleting the only arc of a
    two-activity layer left every object unalignable, so the result was a
    dash for fitness and zero deviations, with nothing saying why.
    """
    db = import_ocel_db(str(CONTAINER_LOG))
    try:
        asset = asset_from_discovered(NewOCDFGDb.from_ocel_db(db))
        # Sever a type's only internal arc, cutting its start from its end.
        internal = [
            edge
            for edge in asset["edges"]
            if not edge["source"].startswith("__")
            and not edge["target"].startswith("__")
        ]
        by_type = {}
        for edge in internal:
            by_type.setdefault(edge["object_type"], []).append(edge)
        severed, edges = min(by_type.items(), key=lambda item: len(item[1]))
        asset["edges"] = [e for e in asset["edges"] if e not in edges]

        result = conformance_of_ocdfg(asset, db)
        assert severed in result.object_types_without_path
        metrics = next(
            m for m in result.object_type_metrics if m.object_type == severed
        )
        assert metrics.unalignable_objects == metrics.objects
        assert metrics.fitness is None
    finally:
        db.close()


def test_a_reachable_model_reports_no_severed_layers():
    db = import_ocel_db(str(CONTAINER_LOG))
    try:
        asset = asset_from_discovered(NewOCDFGDb.from_ocel_db(db))
        assert conformance_of_ocdfg(asset, db).object_types_without_path == ()
    finally:
        db.close()


def test_the_payload_is_json_clean_and_stably_ordered():
    db = import_ocel_db(str(CONTAINER_LOG))
    try:
        asset = asset_from_discovered(NewOCDFGDb.from_ocel_db(db))
        asset["edges"] = asset["edges"][:-1]
        payload = conformance_of_ocdfg(asset, db).to_dict()

        encoded = json.dumps(payload, allow_nan=False, sort_keys=True)
        assert json.loads(encoded) == payload

        arcs = payload["deviation_arcs"]
        keys = [(a["object_type"], a["source"], a["target"], a["kind"]) for a in arcs]
        assert keys == sorted(keys), "arcs are sorted, so the drawing is stable"
    finally:
        db.close()


def test_the_payload_shape_is_pinned():
    layers_asset = paper_model()
    db = import_ocel_db(str(CONTAINER_LOG))
    try:
        payload = conformance_of_ocdfg(layers_asset, db).to_dict()
    finally:
        db.close()

    assert sorted(payload) == [
        "deviation_arcs",
        "fitness",
        "fitness_by_object_type",
        "object_counts",
        "object_type_metrics",
        "object_types_not_in_log",
        "object_types_not_in_model",
        "object_types_without_path",
        "truncated",
        "unmapped_activities",
    ]
    assert sorted(payload["object_type_metrics"]) == ["item", "package"]
    assert sorted(next(iter(payload["object_type_metrics"].values()))) == [
        "deviating_objects",
        "fitness",
        "fitting_objects",
        "objects",
        "total_cost",
        "unalignable_objects",
    ]
