import json

import networkx as nx
import pytest

from tests.assets.ocel_helpers import event as _event
from tests.assets.ocel_helpers import make_ocel as _make_ocel
from totem_lib.simulation.utils.resource_constraints import (
    generate_resource_constraints,
)
from totem_lib.variants.ocvariants import Variant, Variants


def _variant(executions):
    return Variant(
        vid="v0", support=len(executions), executions=executions, graph=nx.DiGraph()
    )


def _variants(*variant_list):
    return Variants(list(variant_list))


def _uniform_type_map(ocel, res_type="R"):
    """Map every resource id appearing in the log to a single resource type.

    Most tests use one resource type, so per-type mining collapses to the flat
    behaviour and the single type is addressed as ``["R"]``.
    """
    ids = set()
    for (attrs,) in ocel.events.select("_attributes").iter_rows():
        if attrs:
            for rid in json.loads(attrs).get("process_area_resources") or []:
                ids.add(rid)
    return {rid: res_type for rid in ids}


def _mine_variant(ocel, variant, resource_type_map=None, **kwargs):
    """Mine a single-variant log and return that variant's own constraints.

    The frequency guard is relaxed by default so single-execution test variants
    are mined on their own (rather than being pushed to the fallback pool). When
    no ``resource_type_map`` is given, every resource is treated as one type "R".
    """
    kwargs.setdefault("support_threshold_percentage", 0.8)
    kwargs.setdefault("min_variant_frequency", 0.0)
    kwargs.setdefault("min_variant_executions", 1)
    if resource_type_map is None:
        resource_type_map = _uniform_type_map(ocel)
    per_variant, _fallback = generate_resource_constraints(
        ocel, _variants(variant), resource_type_map, **kwargs
    )
    return per_variant.get(variant, {})


# --- relation detection (single resource type "R") ---


def test_same_resource_detected_and_symmetric():
    """
    Load and Unload always share the exact same resource set {r1, r2}.
    Expected: same_resource constraint present in both directions.
    """
    ocel = _make_ocel(
        [
            _event("e1", "Load", 1, [], ["r1", "r2"]),
            _event("e2", "Unload", 2, [], ["r1", "r2"]),
        ],
        [],
    )
    variant = _variant([["e1", "e2"]])

    constraints = _mine_variant(ocel, variant)
    assert constraints["Load"]["Unload"] == {"R": "same_resource"}
    assert constraints["Unload"]["Load"] == {"R": "same_resource"}


def test_disjoint_detected_and_symmetric():
    """
    Scan uses {r1}, Check uses {r2} — no overlap.
    Expected: disjoint constraint present in both directions.
    """
    ocel = _make_ocel(
        [
            _event("e1", "Scan", 1, [], ["r1"]),
            _event("e2", "Check", 2, [], ["r2"]),
        ],
        [],
    )
    variant = _variant([["e1", "e2"]])

    constraints = _mine_variant(ocel, variant)
    assert constraints["Scan"]["Check"] == {"R": "disjoint"}
    assert constraints["Check"]["Scan"] == {"R": "disjoint"}


def test_no_constraint_below_support_threshold():
    """
    Same resource in 1 of 3 executions, different in 2 of 3.
    Neither relation reaches the 80% threshold → no constraint.
    """
    ocel = _make_ocel(
        [
            # execution 0: same
            _event("e1", "A", 1, [], ["r1"]),
            _event("e2", "B", 2, [], ["r1"]),
            # execution 1: different
            _event("e3", "A", 3, [], ["r1"]),
            _event("e4", "B", 4, [], ["r2"]),
            # execution 2: different
            _event("e5", "A", 5, [], ["r1"]),
            _event("e6", "B", 6, [], ["r2"]),
        ],
        [],
    )
    variant = _variant([["e1", "e2"], ["e3", "e4"], ["e5", "e6"]])

    constraints = _mine_variant(ocel, variant)
    assert len(constraints) == 0


def test_aggregation_across_executions():
    """
    Same_resource holds across 3 executions.
    Counts should be aggregated and the constraint detected.
    """
    ocel = _make_ocel(
        [
            _event("e1", "Load", 1, [], ["r1"]),
            _event("e2", "Unload", 2, [], ["r1"]),
            _event("e3", "Load", 3, [], ["r1"]),
            _event("e4", "Unload", 4, [], ["r1"]),
            _event("e5", "Load", 5, [], ["r1"]),
            _event("e6", "Unload", 6, [], ["r1"]),
        ],
        [],
    )
    variant = _variant([["e1", "e2"], ["e3", "e4"], ["e5", "e6"]])

    constraints = _mine_variant(ocel, variant)
    assert constraints["Load"]["Unload"] == {"R": "same_resource"}


def test_subset_emits_inverse_superset():
    """
    A uses {r1}, B uses {r1, r2} → A ⊆ B, hence B ⊇ A.
    Expected: subset for (A, B) AND superset for the inverse (B, A) so the
    must_use path in the simulator is reachable regardless of firing order.
    """
    ocel = _make_ocel(
        [
            _event("e1", "A", 1, [], ["r1"]),
            _event("e2", "B", 2, [], ["r1", "r2"]),
        ],
        [],
    )
    variant = _variant([["e1", "e2"]])

    constraints = _mine_variant(ocel, variant)
    assert constraints["A"]["B"] == {"R": "subset"}
    assert constraints["B"]["A"] == {"R": "superset"}


def test_superset_detected_when_later_activity_is_subset():
    """
    A (first event) uses {r1, r2}, B uses {r1} → B ⊆ A. The pair (A, B) is
    evaluated first, so the reverse direction must be checked as well.
    Expected: superset for (A, B) and subset for (B, A).
    """
    ocel = _make_ocel(
        [
            _event("e1", "A", 1, [], ["r1", "r2"]),
            _event("e2", "B", 2, [], ["r1"]),
        ],
        [],
    )
    variant = _variant([["e1", "e2"]])

    constraints = _mine_variant(ocel, variant)
    assert constraints["A"]["B"] == {"R": "superset"}
    assert constraints["B"]["A"] == {"R": "subset"}


def test_no_subset_if_supported_in_both_directions():
    """
    7 x same, 1 x A ⊊ B, 1 x B ⊊ A, 1 x disjoint (θ = 0.8):
    same = 0.7 < θ, subset(A,B) = subset(B,A) = 0.8 ≥ θ, disjoint = 0.1.
    The direction is ambiguous, so no constraint is assigned.
    """
    events, executions = [], []
    pairs = (
        [(["r1"], ["r1"])] * 7
        + [(["r1"], ["r1", "r2"])]
        + [(["r1", "r2"], ["r1"])]
        + [(["r1"], ["r2"])]
    )
    for i, (res_a, res_b) in enumerate(pairs):
        events.append(_event(f"a{i}", "A", 2 * i, [], res_a))
        events.append(_event(f"b{i}", "B", 2 * i + 1, [], res_b))
        executions.append([f"a{i}", f"b{i}"])
    ocel = _make_ocel(events, [])
    variant = _variant(executions)

    constraints = _mine_variant(ocel, variant)
    assert "B" not in constraints.get("A", {})
    assert "A" not in constraints.get("B", {})


def test_empty_resources_yield_no_constraint():
    """
    Events with no resources have no resource type in common, so per-type mining
    emits nothing (there is no resource relationship to constrain).
    """
    ocel = _make_ocel(
        [
            _event("e1", "A", 1, []),
            _event("e2", "B", 2, []),
        ],
        [],
    )
    variant = _variant([["e1", "e2"]])

    constraints = _mine_variant(ocel, variant)
    assert len(constraints) == 0


def test_same_activity_same_resource_within_execution():
    """
    Load appears twice in one execution, both times with {r1}.
    Expected: same_resource constraint for ("Load", "Load").
    """
    ocel = _make_ocel(
        [
            _event("e1", "Load", 1, [], ["r1"]),
            _event("e2", "Load", 2, [], ["r1"]),
        ],
        [],
    )
    variant = _variant([["e1", "e2"]])

    constraints = _mine_variant(ocel, variant)
    assert constraints["Load"]["Load"] == {"R": "same_resource"}


def test_same_activity_different_resource_within_execution():
    """
    Load appears twice in one execution with different resources: {r1} and {r2}.
    Expected: disjoint constraint for ("Load", "Load").
    """
    ocel = _make_ocel(
        [
            _event("e1", "Load", 1, [], ["r1"]),
            _event("e2", "Load", 2, [], ["r2"]),
        ],
        [],
    )
    variant = _variant([["e1", "e2"]])

    constraints = _mine_variant(ocel, variant)
    assert constraints["Load"]["Load"] == {"R": "disjoint"}


# --- per-type separation ---


def test_relations_mined_independently_per_type():
    """
    Load and Unload share the same Forklift but use different Workers.
    Expected: same_resource on the Forklift type, disjoint on the Worker type —
    a mixed relation the type-agnostic (flat) mining would have discarded.
    """
    ocel = _make_ocel(
        [
            _event("e1", "Load", 1, [], ["F1", "WA"]),
            _event("e2", "Unload", 2, [], ["F1", "WB"]),
        ],
        [],
    )
    type_map = {"F1": "Forklift", "WA": "Worker", "WB": "Worker"}
    variant = _variant([["e1", "e2"]])

    constraints = _mine_variant(ocel, variant, resource_type_map=type_map)
    assert constraints["Load"]["Unload"] == {
        "Forklift": "same_resource",
        "Worker": "disjoint",
    }
    assert constraints["Unload"]["Load"] == {
        "Forklift": "same_resource",
        "Worker": "disjoint",
    }


def test_type_used_by_only_one_activity_carries_no_constraint():
    """
    Forklift is used by both activities; Worker only by Load. Only the shared
    Forklift type yields a relation — a type present at a single activity of the
    pair has nothing to compare against.
    """
    ocel = _make_ocel(
        [
            _event("e1", "Load", 1, [], ["F1", "WA"]),
            _event("e2", "Unload", 2, [], ["F1"]),
        ],
        [],
    )
    type_map = {"F1": "Forklift", "WA": "Worker"}
    variant = _variant([["e1", "e2"]])

    constraints = _mine_variant(ocel, variant, resource_type_map=type_map)
    assert constraints["Load"]["Unload"] == {"Forklift": "same_resource"}
    assert "Worker" not in constraints["Load"]["Unload"]


# --- support-threshold boundary ---

_BOUNDARY_CASES = [
    # The non-satisfying A event must break subset in both directions as well:
    # with ["r1", "r2"] B ⊆ A would hold in every pair and superset is correct.
    pytest.param(
        ["r1"],
        ["r2"],
        ["r1"],
        "same_resource",
        "same_resource",
        id="same_resource",
    ),
    pytest.param(["r2"], ["r1", "r3"], ["r1"], "disjoint", "disjoint", id="disjoint"),
    pytest.param(
        ["r1"], ["r1", "r4"], ["r1", "r2", "r3"], "subset", "superset", id="subset"
    ),
]


def _boundary_constraints(a_sat, a_neither, b_set, n_sat, n_neither):
    events, ids = [], []
    ts = 0
    for kind, res, count in (("sat", a_sat, n_sat), ("nei", a_neither, n_neither)):
        for _ in range(count):
            ts += 1
            eid = f"a_{kind}{ts}"
            events.append(_event(eid, "A", ts, [], list(res)))
            ids.append(eid)
    ts += 1
    events.append(_event("b", "B", ts, [], list(b_set)))
    ids.append("b")

    variant = _variant([ids])
    return _mine_variant(_make_ocel(events, []), variant)


@pytest.mark.parametrize(
    "a_sat, a_neither, b_set, expected_fwd, expected_inv", _BOUNDARY_CASES
)
def test_constraint_kept_at_support_threshold(
    a_sat, a_neither, b_set, expected_fwd, expected_inv
):
    # 4 of 5 pairs satisfy the relation -> support exactly 0.8 -> kept.
    constraints = _boundary_constraints(a_sat, a_neither, b_set, n_sat=4, n_neither=1)
    assert constraints["A"]["B"] == {"R": expected_fwd}
    assert constraints["B"]["A"] == {"R": expected_inv}


@pytest.mark.parametrize(
    "a_sat, a_neither, b_set, expected_fwd, expected_inv", _BOUNDARY_CASES
)
def test_constraint_dropped_below_support_threshold(
    a_sat, a_neither, b_set, expected_fwd, expected_inv
):
    # 3 of 4 pairs satisfy the relation -> support 0.75 < 0.8 -> nothing emitted.
    # This pins the support *fraction* for every variant; the earlier subset
    # operator-precedence bug would have wrongly kept the relation here.
    constraints = _boundary_constraints(a_sat, a_neither, b_set, n_sat=3, n_neither=1)
    assert "B" not in constraints.get("A", {})
    assert "A" not in constraints.get("B", {})


# --- frequency guard & fallback ---


def _load_unload_executions(prefix, count, res, start_ts):
    """Build `count` Load→Unload executions each using resource list `res`."""
    events, executions = [], []
    ts = start_ts
    for i in range(count):
        load, unload = f"{prefix}_l{i}", f"{prefix}_u{i}"
        ts += 1
        events.append(_event(load, "Load", ts, [], list(res)))
        ts += 1
        events.append(_event(unload, "Unload", ts, [], list(res)))
        executions.append([load, unload])
    return events, executions, ts


def test_frequent_variant_mined_specifically():
    """A variant meeting the guard is mined on its own executions."""
    events, executions, _ = _load_unload_executions("f", 5, ["r1"], 0)
    variant = _variant(executions)
    ocel = _make_ocel(events, [])

    per_variant, _fallback = generate_resource_constraints(
        ocel,
        _variants(variant),
        _uniform_type_map(ocel),
        support_threshold_percentage=0.8,
        min_variant_frequency=0.0,
        min_variant_executions=5,
    )

    assert variant in per_variant
    assert per_variant[variant]["Load"]["Unload"] == {"R": "same_resource"}


def test_infrequent_variant_absent_from_per_variant_uses_fallback():
    """
    A once-occurring variant fails the guard: it is absent from per_variant and the
    pooled fallback (mined over all executions) carries the same_resource relation.
    """
    freq_events, freq_execs, ts = _load_unload_executions("freq", 5, ["r1"], 0)
    rare_events, rare_execs, _ = _load_unload_executions("rare", 1, ["r1"], ts)
    frequent = _variant(freq_execs)
    rare = _variant(rare_execs)
    ocel = _make_ocel(freq_events + rare_events, [])

    per_variant, fallback = generate_resource_constraints(
        ocel,
        _variants(frequent, rare),
        _uniform_type_map(ocel),
        support_threshold_percentage=0.8,
        min_variant_frequency=0.0,
        min_variant_executions=5,
    )

    assert frequent in per_variant
    assert rare not in per_variant
    assert fallback["Load"]["Unload"] == {"R": "same_resource"}


def test_fallback_evidence_floor_drops_globally_rare_pair():
    """
    A pair present in fewer executions than min_variant_executions across the whole
    log is dropped from the fallback pool, even if consistent where it appears.
    """
    events, executions = [], []
    ts = 0
    # X and Y share {r1} in only 2 executions ...
    for i in range(2):
        x, y = f"x{i}", f"y{i}"
        ts += 1
        events.append(_event(x, "X", ts, [], ["r1"]))
        ts += 1
        events.append(_event(y, "Y", ts, [], ["r1"]))
        executions.append([x, y])
    # ... while 4 further executions contain an unrelated activity.
    for i in range(4):
        z = f"z{i}"
        ts += 1
        events.append(_event(z, "Z", ts, [], ["r1"]))
        executions.append([z])
    variant = _variant(executions)
    ocel = _make_ocel(events, [])

    _per_variant, fallback = generate_resource_constraints(
        ocel,
        _variants(variant),
        _uniform_type_map(ocel),
        support_threshold_percentage=0.8,
        min_variant_frequency=0.0,
        min_variant_executions=5,
    )

    # (X, Y) appears in 2 of 6 executions -> below the evidence floor of 5.
    assert "Y" not in fallback.get("X", {})
    assert "X" not in fallback.get("Y", {})


def test_combined_guard_excludes_low_frequency_variant():
    """A variant with enough executions but too small a case share is excluded."""
    freq_events, freq_execs, ts = _load_unload_executions("freq", 9, ["r1"], 0)
    rare_events, rare_execs, _ = _load_unload_executions("rare", 1, ["r1"], ts)
    frequent = _variant(freq_execs)
    rare = _variant(rare_execs)
    ocel = _make_ocel(freq_events + rare_events, [])

    per_variant, _fallback = generate_resource_constraints(
        ocel,
        _variants(frequent, rare),
        _uniform_type_map(ocel),
        support_threshold_percentage=0.8,
        min_variant_frequency=0.2,  # rare covers 1/10 = 10% < 20%
        min_variant_executions=1,
    )

    assert frequent in per_variant
    assert rare not in per_variant


def test_combined_guard_excludes_low_count_variant():
    """A variant covering 100% of cases but with too few executions is excluded."""
    events, executions, _ = _load_unload_executions("v", 3, ["r1"], 0)
    variant = _variant(executions)
    ocel = _make_ocel(events, [])

    per_variant, _fallback = generate_resource_constraints(
        ocel,
        _variants(variant),
        _uniform_type_map(ocel),
        support_threshold_percentage=0.8,
        min_variant_frequency=0.0,
        min_variant_executions=5,  # only 3 executions
    )

    assert variant not in per_variant
