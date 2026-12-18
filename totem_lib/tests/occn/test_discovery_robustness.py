"""
Shapes of large public logs that made OCCN discovery crash, scaled down:

* events with too many binding partitions were dropped from one side of
  binding mining only, leaving markers without a counterpart, and the
  marker-group filter failed with "no candidate marker group"
  (angular-github-commits; bundestag for some orders of equal timestamps);
* long repair chains in the marker-group filter and events with ~1000
  obligations overflowed the recursion limit (windows-events);
* the Polars and DuckDB logs of one file gave different nets, because the
  Polars log repeats an event-object pair per qualifier and equal timestamps
  were left in read order (bundestag).
"""

import json
import sys
import warnings

import pandas as pd

from totem_lib import OCCausalNet, discover_occn, extract_occn_input, import_ocel
from totem_lib.occn.discover import OCCNDiscoveryInput, _generate_partitions
from totem_lib.occn.serialization import occn_to_dict
from totem_lib.occn.utils.filter import filter4
from totem_lib.ocel.importer_db import import_ocel_db

Marker = OCCausalNet.Marker
MarkerGroup = OCCausalNet.MarkerGroup


def _input(traces):
    """
    One object of type "ot" per trace, its events one second apart; every
    event belongs to its trace's object only.
    """
    events, relations = [], []
    second = 0
    for obj, activities in traces.items():
        for activity in activities:
            second += 1
            event_id = f"e{second}"
            timestamp = pd.Timestamp(second, unit="s")
            events.append((event_id, activity, timestamp))
            relations.append((activity, timestamp, obj, "ot", event_id))
    return OCCNDiscoveryInput(
        event_log=pd.DataFrame(events, columns=["event_id", "event_activity", "event_timestamp"]),
        event_log_for_miner=pd.DataFrame(
            relations,
            columns=["event_activity", "event_timestamp", "object", "object_type", "event_id"],
        ),
    )


def _assert_markers_have_counterparts(occn):
    """Every output marker a -> b is met by an input marker of b from a, and back."""
    def pairs(groups):
        return {
            act: {(m.related_activity, m.object_type) for g in gs for m in g.markers}
            for act, gs in groups.items()
        }

    outputs, inputs = pairs(occn.output_marker_groups), pairs(occn.input_marker_groups)
    for act, related in outputs.items():
        for other, ot in related:
            if other in inputs and inputs[other]:
                assert (act, ot) in inputs[other], (act, other, ot)
    for act, related in inputs.items():
        for other, ot in related:
            if other in outputs and outputs[other]:
                assert (act, ot) in outputs[other], (other, act, ot)


def test_event_with_too_many_partitions_keeps_its_bindings():
    # A -> B and A -> C are arcs, B and C cancel each other out. In both
    # traces the object of A moves on to B and to C, so A's two obligations
    # share the object and need two parts: more partitions than a
    # combo_threshold of 1 allows. A used to be dropped from output mining
    # while B and C kept their input markers from A.
    occn_input = _input({"o1": "ABC", "o2": "ACB"})
    with warnings.catch_warnings():
        warnings.simplefilter("ignore")
        occn = discover_occn(occn_input, 0, {"combo_threshold": 1})
    _assert_markers_have_counterparts(occn)
    related = {
        m.related_activity for g in occn.output_marker_groups["A"] for m in g.markers
    }
    assert {"B", "C"} <= related


def test_greedy_partition_keeps_parts_disjoint():
    shared, alone = frozenset({"o1"}), frozenset({"o2"})
    seq = [["B", "ot", 1, shared], ["C", "ot", 1, shared], ["D", "ot", 1, alone]]
    with warnings.catch_warnings():
        warnings.simplefilter("ignore")
        partitions, used_fallback = _generate_partitions(seq, 1, "e1")
    assert used_fallback
    assert len(partitions) == 1
    parts = {}
    for part in partitions[0]:
        for activity, _, _, key in part:
            parts.setdefault(key, set()).add(activity)
    # B and C share o1, so they never share a part (a marker key).
    assert not any({"B", "C"} <= acts for acts in parts.values())


def test_partitions_of_many_obligations_do_not_recurse():
    # One part holds them all, but the recursive enumeration needed one
    # stack frame per obligation.
    n = sys.getrecursionlimit() + 500
    seq = [[f"A{i}", "ot", 1, frozenset({f"o{i}"})] for i in range(n)]
    partitions, used_fallback = _generate_partitions(seq, 1000, "e1")
    assert not used_fallback
    assert len(partitions) == 1 and len(partitions[0]) == 1
    assert len(partitions[0][0]) == n


def test_long_repair_chain_filters_without_recursion_error():
    # A_i outputs to itself and to A_(i+1); A_i takes input from A_(i-1) and
    # from itself. Keeping the first output group pulls in, group by group,
    # the whole chain: one level of recursion per group in the old filter.
    n = sys.getrecursionlimit()
    acts = [f"A{i}" for i in range(n)]

    def group(*related):
        return MarkerGroup([Marker(a, "ot", (1, 1), 1) for a in related], support_count=1)

    outputs = {a: [group(a, acts[i + 1]) if i + 1 < n else group(a)] for i, a in enumerate(acts)}
    inputs = {a: [group(acts[i - 1], a) if i else group(a)] for i, a in enumerate(acts)}
    kept_inputs, kept_outputs = filter4(inputs, outputs, 0.5, {a: 1 for a in acts})
    assert kept_outputs == outputs and kept_inputs == inputs


def _write_log(path):
    """
    Two objects; e1 names o1 twice (two qualifiers) and e2/e3 share a
    timestamp, listed against id order.
    """
    def event(eid, activity, time, *rels):
        return {
            "id": eid, "type": activity, "time": time, "attributes": [],
            "relationships": [{"objectId": o, "qualifier": q} for o, q in rels],
        }

    log = {
        "eventTypes": [{"name": a, "attributes": []} for a in ("Create", "Check", "Ship")],
        "objectTypes": [{"name": "order", "attributes": []}],
        "events": [
            event("e1", "Create", "2023-01-01T00:00:00Z", ("o1", "new"), ("o1", "main"), ("o2", "new")),
            event("e3", "Ship", "2023-01-02T00:00:00Z", ("o2", "x"), ("o1", "x")),
            event("e2", "Check", "2023-01-02T00:00:00Z", ("o1", "x"), ("o2", "x")),
            event("e4", "Ship", "2023-01-03T00:00:00Z", ("o1", "x")),
        ],
        "objects": [
            {"id": o, "type": "order", "attributes": [], "relationships": []}
            for o in ("o1", "o2")
        ],
    }
    path.write_text(json.dumps(log))


def test_polars_and_duckdb_logs_give_the_same_input_and_net(tmp_path):
    path = tmp_path / "log.json"
    _write_log(path)
    from_polars = extract_occn_input(import_ocel(str(path)))
    ocel_db = import_ocel_db(str(path))
    try:
        from_db = extract_occn_input(ocel_db)
    finally:
        ocel_db.close()

    relations = from_polars.event_log_for_miner
    assert not relations.duplicated(["event_id", "object"]).any()
    # Equal timestamps are ordered by event id, whatever order rows came in.
    assert list(relations["event_id"]) == ["e1", "e1", "e2", "e2", "e3", "e3", "e4"]
    pd.testing.assert_frame_equal(relations, from_db.event_log_for_miner)

    assert occn_to_dict(discover_occn(from_polars, 0)) == occn_to_dict(
        discover_occn(from_db, 0)
    )
