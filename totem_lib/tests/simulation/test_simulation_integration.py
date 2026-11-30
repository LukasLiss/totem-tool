"""End-to-end effect tests for the individual simulation-model components.

Each section drives the full ``VariantPlayoutStrategy.run`` and asserts that one
model component (calendars, the resource pool, constraints + violation degree,
cooldowns, the arrival distribution, activity durations) actually changes the
simulated outcome in the expected way.

Determinism: runs are seeded and the scenarios are built so the asserted effect
is structural (an activity can/cannot fire, a resource must/must not be reused),
not a fragile probabilistic margin.
"""

import datetime as dt
import json
import random
from collections import defaultdict
from itertools import pairwise

import networkx as nx
import numpy as np
import pytest

from tests.assets.ocel_helpers import event as _ev
from tests.assets.ocel_helpers import make_ocel as _mk
from tests.assets.ocel_helpers import obj as _ob
from totem_lib.simulation.simulation import (
    MIN_EVENT_SPACING_S,
    OCProcessAreaSimulationConfiguration,
    OCProcessAreaSimulationModel,
    VariantPlayoutStrategy,
    _available_queues,
    _CalendarGate,
    _DelayClock,
    _ExternalLoadGate,
    _next_assignable_hour,
    _next_resource_free,
    _release_elapsed_cooldowns,
    generate_arrival_schedule,
)
from totem_lib.simulation.utils.resource_calendar import WEEKDAYS

UTC = dt.timezone.utc
START = dt.datetime(2024, 1, 1, 10, 0, tzinfo=UTC)  # Monday 10:00
HOUR = 3600


def _cd(value: float) -> dict:
    """A single-sample cooldown entry: ``sample_cooldown`` always returns
    ``value``, keeping cooldown-driven runs deterministic in tests."""
    return {"samples": [float(value)]}


# --- test scaffolding ---


class _Variant:
    """Minimal variant: a node-labelled DiGraph plus a ``support`` attribute.

    ``nodes`` maps node id -> activity label; ``edges`` is a list of
    ``(src, dst, object_type, [object_ids])`` used both for the DFG structure
    (predecessor gating) and to seed the instance's objects.
    """

    def __init__(self, nodes, edges=None):
        self.graph = nx.DiGraph()
        for nid, label in nodes.items():
            self.graph.add_node(nid, label=label)
        for src, dst, otype, objs in edges or []:
            self.graph.add_edge(src, dst, type=otype, objects=list(objs))
        self.support = 1


def _single(activity="Load"):
    """One-activity variant (node ``n0``)."""
    return _Variant({"n0": activity})


def _chain(a="A", b="B"):
    """Two-activity variant ``a -> b`` carrying one Order object."""
    return _Variant({"n0": a, "n1": b}, [("n0", "n1", "Order", ["o1"])])


def _slot_arrivals(variant, rate=5.0, weekday="Monday", hour=10):
    """Arrivals concentrated in a single weekday/hour slot."""
    return {variant: {"avg_arrivals_per_hour": {weekday: {hour: rate}}}}


def _flat_arrivals(variant, rate):
    """Constant arrival rate in every weekday/hour slot."""
    per_hour = {h: rate for h in range(24)}
    return {variant: {"avg_arrivals_per_hour": {day: per_hour for day in WEEKDAYS}}}


def _needs(activity_to_types):
    """Build a needed-resources map: {activity: {res_type: count}} -> engine form."""
    return {
        act: {
            rtype: {"count_distribution": {count: 1.0}}
            for rtype, count in types.items()
        }
        for act, types in activity_to_types.items()
    }


def _build_model(
    variant,
    *,
    needed,
    arrivals=None,
    constraints=None,
    cooldowns=None,
    allocation=None,
    delays=None,
    config=None,
    type_calendars=None,
    resource_calendars=None,
    shift_patterns=None,
    pa_capacity_shares=None,
    activity_resource_types=None,
):
    return OCProcessAreaSimulationModel(
        playout_strategy=VariantPlayoutStrategy(
            [variant], arrivals or _slot_arrivals(variant)
        ),
        resource_constraints=constraints or {},
        resource_allocation_strategy=allocation or {},
        resource_cooldown_distribution=cooldowns or {},
        needed_resources_per_activity={variant: needed},
        simulation_config=config or OCProcessAreaSimulationConfiguration(),
        source_log_start_unix=int(START.timestamp()),
        activity_delays=delays or {},
        type_calendars=type_calendars,
        resource_calendars=resource_calendars,
        shift_patterns=shift_patterns,
        pa_capacity_shares=pa_capacity_shares,
        activity_resource_types=activity_resource_types,
    )


def _run(model, *, pool, duration_s=HOUR, seed=42, start=None):
    random.seed(seed)
    np.random.seed(seed)
    return model.run(
        sim_duration_s=duration_s,
        resource_pool=pool,
        start_datetime=start,
    )


def _records(ocel):
    """Flatten the simulated OCEL into per-event dicts.

    Event ids are ``sim_e_{instance}_{node}``; resources live in the JSON
    ``_attributes`` under ``process_area_resources``.
    """
    rows = []
    for r in ocel.events.iter_rows(named=True):
        _, _, inst, node = r["_eventId"].split("_", 3)
        attrs = json.loads(r["_attributes"]) if r["_attributes"] else {}
        rows.append(
            {
                "inst": inst,
                "node": node,
                "activity": r["_activity"],
                "ts": r["_timestampUnix"],
                "resources": attrs.get("process_area_resources", []),
            }
        )
    return rows


def _by_instance(ocel):
    """Group events by instance id: {inst: {activity: record}}."""
    grouped = defaultdict(dict)
    for rec in _records(ocel):
        grouped[rec["inst"]][rec["activity"]] = rec
    return grouped


def _activities(ocel):
    return set(ocel.events["_activity"].to_list())


# --- resource calendars ---


def test_calendar_all_on_lets_activity_fire():
    """A Worker calendar that is on in every slot behaves like no gate at all."""
    variant = _single("Load")
    cals = {"Worker": {day: [1.0] * 24 for day in WEEKDAYS}}
    model = _build_model(
        variant, needed=_needs({"Load": {"Worker": 1}}), type_calendars=cals
    )
    ocel, finished, spawned = _run(model, pool={"Worker": 2})
    assert spawned > 0
    assert finished > 0
    assert ocel.events.height > 0


def test_calendar_all_off_blocks_activity():
    """An all-off Worker calendar means the Worker is never on shift, so the
    Worker-requiring activity can never fire even though arrivals happen."""
    variant = _single("Load")
    cals = {"Worker": {day: [0.0] * 24 for day in WEEKDAYS}}
    model = _build_model(
        variant, needed=_needs({"Load": {"Worker": 1}}), type_calendars=cals
    )
    ocel, finished, spawned = _run(model, pool={"Worker": 2})
    assert spawned > 0  # same arrivals as the all-on run
    assert finished == 0  # but no instance can obtain a Worker
    assert ocel.events.height == 0


def test_calendar_absent_matches_all_on():
    """Without calendars the gate is inert -> identical outcome to an all-on one."""
    variant = _single("Load")
    needed = _needs({"Load": {"Worker": 1}})
    _, fin_none, spawn_none = _run(
        _build_model(variant, needed=needed, type_calendars=None), pool={"Worker": 2}
    )
    cals = {"Worker": {day: [1.0] * 24 for day in WEEKDAYS}}
    _, fin_on, spawn_on = _run(
        _build_model(variant, needed=needed, type_calendars=cals), pool={"Worker": 2}
    )
    assert spawn_none == spawn_on
    assert fin_none == fin_on and fin_none > 0


# --- resource pool availability ---


def test_pool_sufficient_when_demand_met():
    """One Worker suffices for an activity that needs exactly one."""
    variant = _single("Load")
    model = _build_model(variant, needed=_needs({"Load": {"Worker": 1}}))
    _, finished, spawned = _run(model, pool={"Worker": 1})
    assert spawned > 0 and finished > 0


def test_pool_too_small_blocks_activity():
    """An activity needing two Workers can never fire from a pool of one, but
    fires once the pool is large enough (same arrivals, same seed)."""
    needed = _needs({"Load": {"Worker": 2}})
    _, fin_small, spawned = _run(
        _build_model(_single("Load"), needed=needed), pool={"Worker": 1}
    )
    _, fin_ok, _ = _run(
        _build_model(_single("Load"), needed=needed), pool={"Worker": 2}
    )
    assert spawned > 0
    assert fin_small == 0
    assert fin_ok > 0


@pytest.mark.parametrize("count", [0, -1])
def test_pool_not_strictly_positive_is_rejected(count):
    """A run with a count below one does not start, and the error names the type."""
    model = _build_model(_single("Load"), needed=_needs({"Load": {"Worker": 1}}))
    with pytest.raises(ValueError, match="Forklift"):
        _run(model, pool={"Worker": 2, "Forklift": count})


def test_pool_missing_type_does_not_block():
    """A type missing from the pool is not modelled, so its demand is skipped."""
    needed = _needs({"Load": {"Worker": 1, "Forklift": 1}})
    _, finished, spawned = _run(
        _build_model(_single("Load"), needed=needed), pool={"Worker": 2}
    )
    assert spawned > 0
    assert finished > 0


# --- resource constraints & violation degree ---


def test_disjoint_constraint_blocks_second_activity_when_strict():
    """B is disjoint from A on Worker. With a single Worker and strict enforcement
    (violation degree 0), B can never obtain a Worker different from A's -> only A
    ever fires and no instance completes."""
    variant = _chain("A", "B")
    model = _build_model(
        variant,
        needed=_needs({"A": {"Worker": 1}, "B": {"Worker": 1}}),
        constraints={variant: {"B": {"A": {"Worker": "disjoint"}}}},
    )
    ocel, finished, spawned = _run(model, pool={"Worker": 1})
    assert spawned > 0
    assert finished == 0
    assert _activities(ocel) == {"A"}  # B is starved by the disjoint constraint


def test_violation_degree_one_ignores_constraint():
    """The same disjoint scenario with violation degree 1 skips constraints
    entirely, so B reuses the single Worker and instances complete."""
    variant = _chain("A", "B")
    model = _build_model(
        variant,
        needed=_needs({"A": {"Worker": 1}, "B": {"Worker": 1}}),
        constraints={variant: {"B": {"A": {"Worker": "disjoint"}}}},
        config=OCProcessAreaSimulationConfiguration(
            resource_constraint_violation_degree=1.0
        ),
    )
    ocel, finished, spawned = _run(model, pool={"Worker": 1})
    assert finished > 0
    assert _activities(ocel) == {"A", "B"}


def test_disjoint_constraint_uses_distinct_resources_when_feasible():
    """With two Workers the strict disjoint constraint is satisfiable: within each
    instance A and B must be served by different Workers."""
    variant = _chain("A", "B")
    model = _build_model(
        variant,
        needed=_needs({"A": {"Worker": 1}, "B": {"Worker": 1}}),
        constraints={variant: {"B": {"A": {"Worker": "disjoint"}}}},
    )
    ocel, finished, _ = _run(model, pool={"Worker": 2})
    assert finished > 0
    completed = [
        acts for acts in _by_instance(ocel).values() if "A" in acts and "B" in acts
    ]
    assert completed
    for acts in completed:
        assert set(acts["A"]["resources"]).isdisjoint(acts["B"]["resources"])


def _same_resource_run(a_count, b_count, pool_size):
    """Strict A -> B run with a same_resource Worker relation; the demand of B
    deliberately disagrees with A's assignment."""
    variant = _chain("A", "B")
    model = _build_model(
        variant,
        needed=_needs({"A": {"Worker": a_count}, "B": {"Worker": b_count}}),
        constraints={variant: {"B": {"A": {"Worker": "same_resource"}}}},
    )
    ocel, _, _ = _run(model, pool={"Worker": pool_size}, duration_s=6 * HOUR)
    return _by_instance(ocel)


@pytest.mark.parametrize("pool_size", [1, 5])
def test_same_resource_demand_above_reference_set_does_not_block(pool_size):
    """B draws two Workers but A used one: the reference set fixes the count, so
    B reuses exactly A's Worker instead of waiting for a pick it cannot afford.
    The pool of one also covers the availability check before the allocation."""
    instances = _same_resource_run(a_count=1, b_count=2, pool_size=pool_size)
    assert instances
    for acts in instances.values():
        assert "B" in acts
        assert acts["B"]["resources"] == acts["A"]["resources"]


def test_same_resource_demand_below_reference_set_takes_whole_set():
    """B draws one Worker but A used two: B still gets A's complete set."""
    instances = _same_resource_run(a_count=2, b_count=1, pool_size=5)
    assert instances
    for acts in instances.values():
        assert set(acts["B"]["resources"]) == set(acts["A"]["resources"])


# --- resource cooldown ---


def test_cooldown_delays_reuse_of_the_same_resource():
    """A same_resource constraint forces B onto A's exact Worker; a cooldown after
    A therefore blocks B until the cooldown elapses. The A->B gap must exceed the
    cooldown, whereas without a cooldown B follows almost immediately.

    Isolating the cooldown per instance (via same_resource) makes the gap
    independent of arrival timing and pool contention.
    """
    cooldown_s = 600
    needed = _needs({"A": {"Worker": 1}, "B": {"Worker": 1}})
    constraints_same = {"B": {"A": {"Worker": "same_resource"}}}

    def run_with(cooldowns):
        variant = _chain("A", "B")
        model = _build_model(
            variant,
            needed=needed,
            constraints={variant: constraints_same},
            cooldowns=cooldowns,
        )
        ocel, _, _ = _run(model, pool={"Worker": 2}, duration_s=2 * HOUR)
        return [
            acts["B"]["ts"] - acts["A"]["ts"]
            for acts in _by_instance(ocel).values()
            if "A" in acts and "B" in acts
        ]

    with_cd = run_with({"A": {"Worker": _cd(cooldown_s)}})
    without_cd = run_with({})

    assert with_cd and without_cd
    # cooldown run: B waits out the (exact) cooldown before reusing A's Worker.
    assert all(gap >= cooldown_s for gap in with_cd)
    # no cooldown: A's Worker frees immediately, B follows almost at once.
    assert all(gap < cooldown_s for gap in without_cd)


def test_release_appends_resources_in_cooldown_order():
    """Resources released together (the clock jumped past several cooldown ends)
    rejoin the queue in the order their cooldowns ended, so FIFO/LIFO still see
    the queue sorted by idle time."""
    ends = list(range(10, 210, 10))
    random.seed(3)
    random.shuffle(ends)
    blocked = {(f"Worker_{i}", end) for i, end in enumerate(ends)}
    blocked.add(("Worker_late", 500))
    queues = {"Worker": []}
    type_map = {rid: "Worker" for rid, _ in blocked}

    still_blocked = _release_elapsed_cooldowns(blocked, 300, queues, type_map)

    by_end = dict((rid, end) for rid, end in blocked)
    assert [by_end[rid] for rid in queues["Worker"]] == sorted(ends)
    assert still_blocked == {("Worker_late", 500)}


def test_zero_cooldown_wakes_blocked_instance_one_step_later():
    """A resource blocked with a zero cooldown at ``tick`` is released by the next
    Phase B, so a waiting instance wakes one time step later instead of sleeping
    until the horizon."""
    type_map = {"Worker_1": "Worker", "Worker_2": "Worker"}
    workers = {"Worker"}
    assert (
        _next_resource_free({("Worker_1", 100)}, 100, workers, type_map)
        == 100 + MIN_EVENT_SPACING_S
    )
    assert (
        _next_resource_free(
            {("Worker_1", 100), ("Worker_2", 400)}, 50, workers, type_map
        )
        == 100
    )
    assert _next_resource_free(set(), 100, workers, type_map) is None


def test_release_of_an_unneeded_type_does_not_wake_a_blocked_instance():
    """An instance waiting for a Worker sleeps through a Forklift release: only
    releases of the types its event needs can change its allocation."""
    type_map = {"Forklift_1": "Forklift", "Worker_1": "Worker"}
    blocked = {("Forklift_1", 50), ("Worker_1", 300)}
    assert _next_resource_free(blocked, 0, {"Worker"}, type_map) == 300
    assert _next_resource_free(blocked, 0, {"Worker", "Forklift"}, type_map) == 50
    assert _next_resource_free(blocked, 0, {"Crane"}, type_map) is None


def test_blocked_instance_wakes_at_the_release_of_its_own_type():
    """End to end: B needs a Worker and waits out the Worker's cooldown, while a
    much shorter Forklift cooldown runs in parallel. B still fires exactly when
    the Worker frees, so the type filter loses no wake-up it needs."""
    variant = _chain("A", "B")
    model = _build_model(
        variant,
        needed=_needs({"A": {"Worker": 1, "Forklift": 1}, "B": {"Worker": 1}}),
        constraints={variant: {"B": {"A": {"Worker": "same_resource"}}}},
        cooldowns={"A": {"Worker": _cd(900), "Forklift": _cd(60)}},
    )
    ocel, _, _ = _run(model, pool={"Worker": 50, "Forklift": 50}, duration_s=2 * HOUR)
    gaps = [
        acts["B"]["ts"] - acts["A"]["ts"]
        for acts in _by_instance(ocel).values()
        if "A" in acts and "B" in acts
    ]
    assert gaps
    assert all(gap == 900 for gap in gaps)


@pytest.mark.parametrize(
    ("cooldown_s", "delay_s"),
    [
        pytest.param(1800, 600, id="cooldown_binds"),
        pytest.param(600, 1800, id="delay_binds"),
    ],
)
def test_cooldown_and_delay_compose_as_maximum(cooldown_s, delay_s):
    """B reuses A's Worker: it fires once its delay has passed AND the Worker's
    reuse distance after A has elapsed. Both run from A in parallel, so the
    A->B gap is the larger of the two, not their sum."""
    variant = _chain("A", "B")
    model = _build_model(
        variant,
        needed=_needs({"A": {"Worker": 1}, "B": {"Worker": 1}}),
        constraints={variant: {"B": {"A": {"Worker": "same_resource"}}}},
        cooldowns={"A": {"Worker": _cd(cooldown_s)}},
        delays={"B": [delay_s]},
    )
    ocel, _, _ = _run(model, pool={"Worker": 50}, duration_s=2 * HOUR)
    gaps = [
        acts["B"]["ts"] - acts["A"]["ts"]
        for acts in _by_instance(ocel).values()
        if "A" in acts and "B" in acts
    ]
    assert gaps
    assert all(gap == max(cooldown_s, delay_s) for gap in gaps)


def test_cooldown_does_not_delay_successors_without_the_resource():
    """A cooldown blocks only the next use of the resource; it is not a processing
    time of A. B needs no Worker, so it follows A after its own delay although
    A's Worker is still blocked."""
    variant = _chain("A", "B")
    model = _build_model(
        variant,
        needed=_needs({"A": {"Worker": 1}, "B": {}}),
        cooldowns={"A": {"Worker": _cd(2 * HOUR)}},
        delays={"B": [600]},
    )
    ocel, _, _ = _run(model, pool={"Worker": 50}, duration_s=2 * HOUR)
    gaps = [
        acts["B"]["ts"] - acts["A"]["ts"]
        for acts in _by_instance(ocel).values()
        if "A" in acts and "B" in acts
    ]
    assert gaps
    assert all(gap == 600 for gap in gaps)


def test_cooldown_burns_only_during_available_hours():
    """A calendar off block *inside* a cooldown extends the wall-clock block.

    The cooldown is working time, so an absence in the middle of it (here the
    Worker is off Monday 11:00-12:00) must pause the countdown and push the reuse
    past the off hour: a 2h cooldown starting in hour 10 frees the Worker at 13:00
    (2 working hours 10-11 + 12-13), a 3h A->B gap, versus a flat 2h gap when the
    Worker is always on. A generous pool removes contention so the gap is purely
    the per-resource cooldown burn-down.
    """
    cooldown_s = 2 * HOUR
    needed = _needs({"A": {"Worker": 1}, "B": {"Worker": 1}})
    constraints_same = {"B": {"A": {"Worker": "same_resource"}}}
    cooldowns = {"A": {"Worker": _cd(cooldown_s)}}

    on = [1.0] * 24
    off_at_11 = [1.0] * 24
    off_at_11[11] = 0.0
    all_on = {"Worker": {day: list(on) for day in WEEKDAYS}}
    off_block = {"Worker": {day: list(off_at_11) for day in WEEKDAYS}}

    def run_with(type_calendars):
        variant = _chain("A", "B")
        model = _build_model(
            variant,
            needed=needed,
            constraints={variant: constraints_same},
            cooldowns=cooldowns,
            type_calendars=type_calendars,
        )
        # Plenty of Workers -> no queueing; each B reuses its own A's Worker.
        ocel, _, _ = _run(model, pool={"Worker": 50}, duration_s=5 * HOUR)
        return [
            acts["B"]["ts"] - acts["A"]["ts"]
            for acts in _by_instance(ocel).values()
            if "A" in acts and "B" in acts
        ]

    all_on_gaps = run_with(all_on)
    off_block_gaps = run_with(off_block)

    assert all_on_gaps and off_block_gaps
    # Always on: the gap is the flat 2h cooldown (plus contention for the Worker).
    assert all(cooldown_s - 120 <= gap <= cooldown_s + 240 for gap in all_on_gaps)
    # Off block inside the cooldown: the countdown skips the missing hour, so the
    # Worker frees ~1h later and every reuse gap grows by roughly that hour.
    assert min(off_block_gaps) > max(all_on_gaps) + HOUR - 240


# --- shift patterns: one realized calendar per resource instance ---


def _hours_by_resource(ocel):
    """{resource_id: set of UTC clock hours in which it appears}."""
    hours = defaultdict(set)
    for rec in _records(ocel):
        h = dt.datetime.fromtimestamp(rec["ts"], tz=UTC).hour
        for rid in rec["resources"]:
            hours[rid].add(h)
    return hours


def _pattern(start, end, share):
    """A binary Mon-Sun ``[start, end)`` shift pattern dict with no spread."""
    hours = [1.0 if start <= h < end else 0.0 for h in range(24)]
    return {
        "probability": {day: list(hours) for day in WEEKDAYS},
        "spread": {day: [0.0] * 24 for day in WEEKDAYS},
        "share": share,
        "member_ids": [],
    }


def test_shift_patterns_give_each_instance_one_shift():
    """A 50/50 morning (08-12) / afternoon (12-16) mixture over two Workers puts
    one Worker on each shift for the whole day: every Worker's events fall into
    exactly one of the two blocks. The type mean alone (0.5 across 08-16) has
    both Workers flickering through both blocks."""
    variant = _single("Load")
    needed = _needs({"Load": {"Worker": 1}})
    arrivals = _flat_arrivals(variant, rate=6.0)
    mean = {day: [0.5 if 8 <= h < 16 else 0.0 for h in range(24)] for day in WEEKDAYS}
    patterns = {"Worker": [_pattern(8, 12, 0.5), _pattern(12, 16, 0.5)]}
    midnight = START.replace(hour=0)
    morning, afternoon = set(range(8, 12)), set(range(12, 16))

    with_patterns = _build_model(
        variant,
        needed=needed,
        arrivals=arrivals,
        type_calendars={"Worker": mean},
        shift_patterns=patterns,
    )
    ocel, _, _ = _run(
        with_patterns, pool={"Worker": 2}, duration_s=24 * HOUR, start=midnight
    )
    hours = _hours_by_resource(ocel)
    assert set(hours) == {"Worker_1", "Worker_2"}
    assert all(h <= morning or h <= afternoon for h in hours.values())
    assert sorted(len(h) for h in hours.values()) == [4, 4]

    mean_only = _build_model(
        variant, needed=needed, arrivals=arrivals, type_calendars={"Worker": mean}
    )
    ocel, _, _ = _run(
        mean_only, pool={"Worker": 2}, duration_s=24 * HOUR, start=midnight
    )
    hours = _hours_by_resource(ocel)
    assert any(h & morning and h & afternoon for h in hours.values())


def test_shift_patterns_scale_with_the_pool():
    """The mixture is applied proportionally to whatever pool size the user
    picks: 75/25 over four Workers is three mornings and one afternoon."""
    variant = _single("Load")
    needed = _needs({"Load": {"Worker": 1}})
    patterns = {"Worker": [_pattern(8, 12, 0.75), _pattern(12, 16, 0.25)]}
    model = _build_model(
        variant,
        needed=needed,
        arrivals=_flat_arrivals(variant, rate=20.0),
        shift_patterns=patterns,
    )
    ocel, _, _ = _run(
        model, pool={"Worker": 4}, duration_s=24 * HOUR, start=START.replace(hour=0)
    )
    hours = _hours_by_resource(ocel)
    mornings = [rid for rid, h in hours.items() if h <= set(range(8, 12))]
    afternoons = [rid for rid, h in hours.items() if h <= set(range(12, 16))]
    assert len(mornings) == 3 and len(afternoons) == 1


def test_explicit_instance_calendar_beats_shift_pattern():
    """A per-instance calendar on the model (user override) wins over the
    pattern the instance would have drawn: Worker_1 is forced onto afternoons
    although the type's only pattern is the morning shift."""
    variant = _single("Load")
    needed = _needs({"Load": {"Worker": 1}})
    afternoon = _pattern(12, 16, 1.0)["probability"]
    model = _build_model(
        variant,
        needed=needed,
        arrivals=_flat_arrivals(variant, rate=6.0),
        shift_patterns={"Worker": [_pattern(8, 12, 1.0)]},
        resource_calendars={"Worker_1": afternoon},
    )
    ocel, _, _ = _run(
        model, pool={"Worker": 1}, duration_s=24 * HOUR, start=START.replace(hour=0)
    )
    hours = _hours_by_resource(ocel)
    assert hours["Worker_1"] and hours["Worker_1"] <= set(range(12, 16))


# --- arrival distribution ---


def test_no_arrivals_produces_empty_log():
    """An arrival distribution of zero everywhere spawns nothing."""
    variant = _single("Load")
    arrivals = _slot_arrivals(variant, rate=0.0)
    model = _build_model(
        variant, needed=_needs({"Load": {"Worker": 1}}), arrivals=arrivals
    )
    ocel, finished, spawned = _run(model, pool={"Worker": 1})
    assert spawned == 0 and finished == 0 and ocel.events.height == 0


def test_arrival_duration_stops_arrivals_but_not_the_playout():
    """Instances arrive only in the first two hours; the chain still plays out
    over the full run."""
    variant = _chain("A", "B")
    model = _build_model(
        variant,
        needed=_needs({"A": {}, "B": {}}),
        arrivals=_flat_arrivals(variant, 3.0),
        delays={"B": [3 * HOUR]},
    )
    random.seed(7)
    np.random.seed(7)
    ocel, finished, spawned = model.run(
        sim_duration_s=8 * HOUR,
        resource_pool={},
        start_datetime=START,
        arrival_duration_s=2 * HOUR,
    )
    starts = [r["ts"] for r in _records(ocel) if r["activity"] == "A"]
    assert spawned > 0 and finished == spawned
    assert max(starts) < int(START.timestamp()) + 2 * HOUR
    assert ocel.events["_timestampUnix"].max() >= int(START.timestamp()) + 3 * HOUR


def test_higher_arrival_rate_spawns_more_instances():
    """A tenfold arrival rate spawns markedly more instances over the same span.

    The activity needs no resources, so spawning is decoupled from the pool and
    every arrival immediately completes.
    """
    variant = _single("Load")
    needed = _needs({"Load": {}})  # resource-free activity
    _, _, spawn_low = _run(
        _build_model(variant, needed=needed, arrivals=_flat_arrivals(variant, 1.0)),
        pool={},
        duration_s=24 * HOUR,
    )
    _, _, spawn_high = _run(
        _build_model(variant, needed=needed, arrivals=_flat_arrivals(variant, 10.0)),
        pool={},
        duration_s=24 * HOUR,
    )
    assert spawn_low > 0
    assert spawn_high > 3 * spawn_low


def test_start_is_floored_to_clock_hour():
    """A start inside an hour begins at that hour's start, so the Monday-10 rate
    only produces arrivals within Monday 10:00-11:00."""
    variant = _single("Load")
    model = _build_model(
        variant, needed=_needs({"Load": {}}), arrivals=_slot_arrivals(variant)
    )
    ocel, _, spawned = _run(
        model, pool={}, duration_s=HOUR, start=START + dt.timedelta(minutes=37)
    )
    timestamps = ocel.events["_timestampUnix"].to_list()
    assert spawned > 0
    assert int(START.timestamp()) <= min(timestamps)
    assert max(timestamps) < int(START.timestamp()) + HOUR


def test_arrival_schedule_only_fills_slots_with_a_rate():
    """Arrivals fall only into the weekday/hour slots with a positive rate, lie
    inside the horizon and are sorted by time. Over one week from Monday 10:00,
    the Monday-10 slot occurs exactly once: in the first hour."""
    random.seed(1)
    np.random.seed(1)
    variant = _single("Load")
    schedule = generate_arrival_schedule(
        [variant], _slot_arrivals(variant, rate=5.0), START, 7 * 24 * HOUR
    )
    times = [t for t, _ in schedule]
    assert schedule
    assert times == sorted(times)
    assert all(0 <= t < HOUR for t in times)


def test_arrival_schedule_assigns_payloads_by_their_slot_rate():
    """Each arrival carries a payload with a positive rate in its slot; a
    payload without a rate in that slot never arrives there."""
    random.seed(2)
    np.random.seed(2)
    a, b = _single("A"), _single("B")
    arrivals = {
        **_slot_arrivals(a, rate=20.0, hour=10),
        **_slot_arrivals(b, rate=20.0, hour=11),
    }
    schedule = generate_arrival_schedule([a, b], arrivals, START, 2 * HOUR)
    assert {payload for t, payload in schedule if t < HOUR} == {a}
    assert {payload for t, payload in schedule if t >= HOUR} == {b}


def test_arrival_schedule_count_follows_the_hourly_rate():
    """The arrivals per slot are Poisson with the slot rate, so their mean over
    many weeks approaches the rate."""
    random.seed(3)
    np.random.seed(3)
    variant = _single("Load")
    weeks = 200
    schedule = generate_arrival_schedule(
        [variant], _slot_arrivals(variant, rate=3.0), START, weeks * 7 * 24 * HOUR
    )
    assert abs(len(schedule) / weeks - 3.0) < 0.5


# --- activity durations ---


def test_activity_duration_model_delays_successor():
    """B is held back by a sampled inter-activity delay. Resource-free so the gap
    is pure timing.
    """
    delay_s = 1800
    needed = _needs({"A": {}, "B": {}})
    variant = _chain("A", "B")
    model = _build_model(variant, needed=needed, delays={"B": [delay_s]})
    ocel, _, _ = _run(model, pool={}, duration_s=2 * HOUR)
    gaps = [
        acts["B"]["ts"] - acts["A"]["ts"]
        for acts in _by_instance(ocel).values()
        if "A" in acts and "B" in acts
    ]

    assert gaps
    assert all(gap == delay_s for gap in gaps)


def test_causal_successor_never_shares_its_predecessors_timestamp():
    """A zero delay still spaces B one time step after A, so the event order of
    the output log never falls back to the tie-break by event id."""
    needed = _needs({"A": {}, "B": {}})
    variant = _chain("A", "B")
    model = _build_model(variant, needed=needed, delays={"B": [0]})
    ocel, _, _ = _run(model, pool={}, duration_s=2 * HOUR)
    gaps = [
        acts["B"]["ts"] - acts["A"]["ts"]
        for acts in _by_instance(ocel).values()
        if "A" in acts and "B" in acts
    ]
    assert gaps
    assert all(gap == MIN_EVENT_SPACING_S for gap in gaps)


def _day_shift(start=8, end=17):
    """Mon-Fri ``[start, end)`` binary calendar."""
    cal = {day: [0.0] * 24 for day in WEEKDAYS}
    for day in WEEKDAYS[:5]:
        for h in range(start, end):
            cal[day][h] = 1.0
    return cal


def test_delay_clock_adds_the_closed_hours_a_delay_spans():
    """One working hour from Monday 16:30 under an 08-17 window ends Tuesday
    08:30: the 15 closed hours of the night come on top."""
    base = int(START.timestamp())  # Monday 10:00
    clock = _DelayClock({"B": _day_shift()}, base)
    enabling = int(6.5 * HOUR)  # Monday 16:30

    assert clock.wall_clock("B", enabling, HOUR) == 16 * HOUR
    assert clock.wall_clock("B", 0, HOUR) == HOUR  # inside the window
    assert clock.wall_clock("C", enabling, HOUR) == HOUR  # no window


def test_working_time_delay_is_replayed_across_the_night():
    """B is done by a Worker on an 08-17 shift and carries one working hour of
    delay. Every case arrives Monday 16:xx, so B lands Tuesday morning exactly
    16 h after A, not one hour plus the gate's wait until 08:00."""
    needed = _needs({"A": {}, "B": {"Worker": 1}})
    variant = _chain("A", "B")
    model = _build_model(
        variant,
        needed=needed,
        arrivals=_slot_arrivals(variant, rate=2.0, hour=16),
        delays={"B": [HOUR]},
        type_calendars={"Worker": _day_shift()},
        activity_resource_types={"B": ["Worker"]},
    )
    ocel, _, _ = _run(model, pool={"Worker": 10}, duration_s=30 * HOUR)
    gaps = [
        acts["B"]["ts"] - acts["A"]["ts"]
        for acts in _by_instance(ocel).values()
        if "A" in acts and "B" in acts
    ]

    assert gaps
    assert all(gap == 16 * HOUR for gap in gaps)


def test_discovered_delays_are_working_time():
    """Discovery measures a delay over the night in the working time of the
    resource type that performs the activity."""
    monday = int(START.timestamp()) - 10 * HOUR  # Monday 00:00
    events = [
        _ev("e1", "A", monday + int(16.5 * HOUR), ["o1"], []),
        _ev("e2", "B", monday + int(32.5 * HOUR), ["o1"], ["w1"]),
    ]
    ocel = _mk([*events], [_ob("o1", "Order")])

    delays, types = OCProcessAreaSimulationModel.discover_activity_delays(
        ocel, {"w1": "Worker"}, {"Worker": _day_shift()}
    )

    assert types == {"B": ["Worker"]}
    assert delays == {"B": [HOUR]}


# --- calendar gate: one realized schedule per (resource, hour) ---


def test_gate_cooldown_end_skips_absent_hours():
    """A deterministic (p in {0,1}) calendar: the cooldown burns present hours and
    pauses on absent ones. Start Monday 10:00, hour 11 off, 2h cooldown -> the
    Worker frees at 13:00 (working hours 10-11 and 12-13)."""
    on = [1.0] * 24
    on[11] = 0.0
    cals = {"Worker": {day: list(on) for day in WEEKDAYS}}
    gate = _CalendarGate(cals, {})
    start = int(START.timestamp())  # Monday 10:00, hour-aligned
    end = gate.cooldown_end("Worker_1", "Worker", start, 2 * HOUR)
    assert end == start + 3 * HOUR


def test_gate_cooldown_end_is_wallclock_without_a_calendar():
    """No calendar for the resource (or an inactive gate) -> flat wall-clock."""
    start = int(START.timestamp())
    assert _CalendarGate({}, {}).cooldown_end("Worker_1", "Worker", start, 1234) == (
        start + 1234
    )
    active_other = _CalendarGate({"Other": {day: [1.0] * 24 for day in WEEKDAYS}}, {})
    assert active_other.cooldown_end("Worker_1", "Worker", start, 1234) == start + 1234


def test_gate_hour_decision_is_stable_and_shared_with_cooldown():
    """A fractional-p slot is drawn once per (resource, hour): repeated allocation
    checks never re-flip within the hour, and the cooldown burn-down reuses the
    exact same realized bit rather than drawing independently."""
    cals = {"Worker": {day: [0.5] * 24 for day in WEEKDAYS}}
    random.seed(7)
    gate = _CalendarGate(cals, {})
    start = int(START.timestamp())
    hour = start // 3600
    first = gate.is_available("Worker_1", "Worker", hour, start)
    assert all(
        gate.is_available("Worker_1", "Worker", hour, start) == first for _ in range(50)
    )
    gate.cooldown_end("Worker_1", "Worker", start, 5 * HOUR)
    assert gate._shift[("Worker_1", hour)] == first


def _office_hours(start_hour=9, end_hour=17):
    """Worker calendar: present Monday-Friday from ``start_hour`` to ``end_hour``."""
    day = [1.0 if start_hour <= h < end_hour else 0.0 for h in range(24)]
    off = [0.0] * 24
    return {
        "Worker": {
            d: list(off) if d in ("Saturday", "Sunday") else list(day) for d in WEEKDAYS
        }
    }


def test_next_assignable_hour_skips_to_the_next_shift():
    """An absent Worker at Monday 18:00 next turns present Tuesday 09:00; the
    lookahead jumps straight there instead of waking every hour overnight."""
    gate = _CalendarGate(_office_hours(), {})
    no_load = _ExternalLoadGate({})
    monday_18 = int(dt.datetime(2024, 1, 1, 18, 0, tzinfo=UTC).timestamp()) // HOUR
    tuesday_09 = int(dt.datetime(2024, 1, 2, 9, 0, tzinfo=UTC).timestamp()) // HOUR
    candidates = [("Worker_1", "Worker")]
    assert (
        _next_assignable_hour(gate, no_load, candidates, monday_18, monday_18 + 48)
        == tuesday_09
    )
    assert (
        _next_assignable_hour(gate, no_load, candidates, monday_18, monday_18 + 10)
        is None
    )


def test_next_assignable_hour_ignores_resources_already_present():
    """A Worker that is present now cannot unblock anything by staying present."""
    no_load = _ExternalLoadGate({})
    monday_10 = int(START.timestamp()) // HOUR
    candidates = [("Worker_1", "Worker")]
    assert (
        _next_assignable_hour(
            _CalendarGate(_office_hours(), {}),
            no_load,
            candidates,
            monday_10,
            monday_10 + 48,
        )
        is None
    )
    assert (
        _next_assignable_hour(
            _CalendarGate({}, {}), no_load, candidates, monday_10, monday_10 + 48
        )
        is None
    )


def test_calendar_blocked_activity_fires_at_shift_start():
    """Arrivals at Monday 10:xx need a Worker whose shift starts at 12:00: every
    event fires at 12:00:00 sharp, the first second the Worker is present."""
    variant = _single("Load")
    model = _build_model(
        variant,
        needed=_needs({"Load": {"Worker": 1}}),
        type_calendars=_office_hours(start_hour=12),
    )
    ocel, finished, spawned = _run(model, pool={"Worker": 50}, duration_s=4 * HOUR)
    noon = int(dt.datetime(2024, 1, 1, 12, 0, tzinfo=UTC).timestamp())
    assert spawned > 0 and finished == spawned
    assert set(ocel.events["_timestampUnix"].to_list()) == {noon}


# --- external load: hours reserved for work outside the process area ---


def _fixed_load_gate(bits, share=0.5):
    """An external-load gate for Worker whose bits are preset: ``bits`` maps
    ``(rid, absolute hour)`` to free (True) or reserved (False)."""
    gate = _ExternalLoadGate({"Worker": share})
    gate._free.update(bits)
    return gate


def test_external_load_gate_hour_decision_is_stable():
    """A fractional share is drawn once per (resource, hour): repeated checks
    never re-flip within the hour."""
    random.seed(7)
    gate = _ExternalLoadGate({"Worker": 0.5})
    hour = int(START.timestamp()) // HOUR
    first = gate.is_free("Worker_1", "Worker", hour)
    assert all(gate.is_free("Worker_1", "Worker", hour) == first for _ in range(50))


def test_external_load_gate_without_load_draws_nothing():
    """A share of 1 (or no share) is no external load: the gate is inactive,
    every resource is free, and the random stream is left untouched so runs stay
    identical to runs without the gate."""
    hour = int(START.timestamp()) // HOUR
    for shares in ({}, {"Worker": 1.0}):
        gate = _ExternalLoadGate(shares)
        state = random.getstate()
        assert not gate.active
        assert gate.is_free("Worker_1", "Worker", hour)
        assert random.getstate() == state


def test_reserved_resource_is_not_assignable():
    """A free Worker reserved for external work this hour is filtered out of the
    queue; a free, unreserved one stays."""
    hour = int(START.timestamp()) // HOUR
    gate = _fixed_load_gate({("Worker_1", hour): False, ("Worker_2", hour): True})
    queues = {"Worker": ["Worker_1", "Worker_2"]}
    available = _available_queues(
        _CalendarGate({}, {}), gate, queues, {"Worker": 1}, hour
    )
    assert available == {"Worker": ["Worker_2"]}


def test_external_load_cannot_make_an_absent_resource_assignable():
    """Free of external work but off shift: the calendar still blocks it."""
    monday_18 = int(dt.datetime(2024, 1, 1, 18, 0, tzinfo=UTC).timestamp()) // HOUR
    gate = _fixed_load_gate({("Worker_1", monday_18): True})
    available = _available_queues(
        _CalendarGate(_office_hours(), {}),
        gate,
        {"Worker": ["Worker_1"]},
        {"Worker": 1},
        monday_18,
    )
    assert available == {"Worker": []}


def test_next_assignable_hour_waits_for_the_reservation_to_end():
    """A Worker reserved now and in the next hour is first assignable two hours
    later; the lookahead reads the same preset bits the allocation will."""
    hour = int(START.timestamp()) // HOUR
    gate = _fixed_load_gate(
        {
            ("Worker_1", hour): False,
            ("Worker_1", hour + 1): False,
            ("Worker_1", hour + 2): True,
        }
    )
    candidates = [("Worker_1", "Worker")]
    assert (
        _next_assignable_hour(_CalendarGate({}, {}), gate, candidates, hour, hour + 48)
        == hour + 2
    )


def test_next_assignable_hour_skips_a_type_that_is_never_free():
    """A share of 0 reserves every hour, so no lookahead can unblock it."""
    hour = int(START.timestamp()) // HOUR
    gate = _ExternalLoadGate({"Worker": 0.0})
    candidates = [("Worker_1", "Worker")]
    assert (
        _next_assignable_hour(_CalendarGate({}, {}), gate, candidates, hour, hour + 48)
        is None
    )


def test_external_load_off_matches_no_load():
    """A share of 1 is the old behaviour: the same seed gives the same log."""
    variant = _single("Load")
    needed = _needs({"Load": {"Worker": 1}})
    cooldowns = {"Load": {"Worker": _cd(1800)}}
    arrivals = _flat_arrivals(variant, 5.0)

    def events(shares):
        model = _build_model(
            variant,
            needed=needed,
            arrivals=arrivals,
            cooldowns=cooldowns,
            pa_capacity_shares=shares,
        )
        ocel, _, _ = _run(model, pool={"Worker": 1}, duration_s=12 * HOUR)
        return _records(ocel)

    baseline = events(None)
    assert baseline
    assert events({"Worker": 1.0}) == baseline


def test_full_external_load_blocks_activity():
    """A share of 0 reserves the Worker in every hour: arrivals happen, nothing
    fires, and the run still ends at the horizon."""
    variant = _single("Load")
    model = _build_model(
        variant,
        needed=_needs({"Load": {"Worker": 1}}),
        pa_capacity_shares={"Worker": 0.0},
    )
    ocel, finished, spawned = _run(model, pool={"Worker": 2}, duration_s=24 * HOUR)
    assert spawned > 0
    assert finished == 0
    assert ocel.events.height == 0


def test_external_load_reduces_throughput():
    """Under a permanent backlog a lower share leaves the Worker fewer hours for
    the process area, so fewer events fire."""
    variant = _single("Load")

    def fired(share):
        model = _build_model(
            variant,
            needed=_needs({"Load": {"Worker": 1}}),
            arrivals=_flat_arrivals(variant, 20.0),
            cooldowns={"Load": {"Worker": _cd(1800)}},
            pa_capacity_shares={"Worker": share},
        )
        ocel, _, _ = _run(model, pool={"Worker": 1}, duration_s=24 * HOUR)
        return ocel.events.height

    assert fired(0.3) < fired(1.0)


def test_external_load_does_not_interrupt_a_running_cooldown():
    """The reservation only blocks the start of a new assignment. With a
    permanent backlog the single Worker is reused exactly when its 90 min
    cooldown ends, or, if that hour is reserved, at the start of the next free
    hour. A cooldown paused by external hours would end off the hour."""
    variant = _single("Load")
    cooldown_s = 90 * 60
    model = _build_model(
        variant,
        needed=_needs({"Load": {"Worker": 1}}),
        arrivals=_flat_arrivals(variant, 20.0),
        cooldowns={"Load": {"Worker": _cd(cooldown_s)}},
        pa_capacity_shares={"Worker": 0.5},
    )
    ocel, _, _ = _run(model, pool={"Worker": 1}, duration_s=24 * HOUR)
    times = sorted(ocel.events["_timestampUnix"].to_list())
    gaps = list(pairwise(times))
    assert gaps
    assert all(t2 - t1 >= cooldown_s for t1, t2 in gaps)
    assert all(t2 - t1 == cooldown_s or t2 % HOUR == 0 for t1, t2 in gaps)
    assert any(t2 - t1 > cooldown_s for t1, t2 in gaps)


def test_external_load_is_reproducible_with_a_seed():
    """The reservations are drawn from the seeded random stream."""
    variant = _single("Load")

    def events():
        model = _build_model(
            variant,
            needed=_needs({"Load": {"Worker": 1}}),
            arrivals=_flat_arrivals(variant, 5.0),
            cooldowns={"Load": {"Worker": _cd(1800)}},
            pa_capacity_shares={"Worker": 0.5},
        )
        ocel, _, _ = _run(model, pool={"Worker": 2}, duration_s=12 * HOUR)
        return _records(ocel)

    assert events() == events()
