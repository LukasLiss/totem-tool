"""End-to-end tests for the state-space (advanced) playout strategy.

Drives ``StateSpacePlayoutStrategy`` through ``OCProcessAreaSimulationModel.run``
(assembled by hand — the ``for_advanced_simulation`` entrypoint is covered by
``test_advanced_simulation_entrypoint``) and checks that a simulated OCEL is
produced whose activities and object types come from the source log's vocabulary.
Each arrival draws an ``ObjectStructureVariant`` and the state space generates the
events over it, but the whole variant playout loop (resources/cooldowns/…) is
reused.
"""

import datetime as dt
import json
import random
from collections import defaultdict

import numpy as np
import polars as pl

from totem_lib.ocel.ocel import EVENTS_SCHEMA, OBJECTS_SCHEMA, ObjectCentricEventLog
from totem_lib.simulation.simulation import (
    OCProcessAreaSimulationConfiguration,
    OCProcessAreaSimulationModel,
    StateSpacePlayoutStrategy,
)
from totem_lib.simulation.utils.resource_calendar import WEEKDAYS
from totem_lib.simulation.utils.state_space import StateSpaceModel
from totem_lib.variants.state_space_executions import find_object_structure_variants

UTC = dt.timezone.utc
START = dt.datetime(2024, 1, 1, 10, 0, tzinfo=UTC)  # Monday 10:00
HOUR = 3600


# --- fixtures & helpers ---


def _ev(eid, activity, t, objs):
    return {
        "_eventId": eid,
        "_activity": activity,
        "_timestampUnix": t,
        "_objects": objs,
        "_qualifiers": [],
        "_attributes": "",
    }


def _ob(oid, otype):
    return {"_objId": oid, "_objType": otype, "_targetObjects": [], "_qualifiers": []}


def _order_items_log(n_cases=4):
    """A few identical Order + two Items cases (create/pick/pick/ship)."""
    events, objects, tid = [], [], 0
    base = int(START.timestamp())
    for c in range(n_cases):
        o, i1, i2 = f"o{c}", f"i{c}a", f"i{c}b"
        objects += [_ob(o, "Order"), _ob(i1, "Item"), _ob(i2, "Item")]
        for activity, objs in [
            ("create", [o]),
            ("pick", [o, i1]),
            ("pick", [o, i2]),
            ("ship", [o, i1, i2]),
        ]:
            events.append(_ev(f"e{tid}", activity, base + tid * 60, objs))
            tid += 1
    return ObjectCentricEventLog(
        events=pl.DataFrame(events, schema=EVENTS_SCHEMA),
        objects=pl.DataFrame(objects, schema=OBJECTS_SCHEMA),
    )


def _flat_arrival(rate=3.0):
    per_hour = {h: rate for h in range(24)}
    return {"avg_arrivals_per_hour": {day: per_hour for day in WEEKDAYS}}


def _advanced_model(ocel):
    model = StateSpaceModel.build(ocel)
    structure_variants = find_object_structure_variants(ocel)
    arrival = {sv: _flat_arrival() for sv in structure_variants}
    playout = StateSpacePlayoutStrategy(model, structure_variants, arrival)
    return OCProcessAreaSimulationModel(
        playout_strategy=playout,
        resource_constraints={},
        resource_allocation_strategy={},
        resource_cooldown_distribution={},
        needed_resources_per_activity={},  # no activity needs resources
        simulation_config=OCProcessAreaSimulationConfiguration(),
        source_log_start_unix=int(START.timestamp()),
        activity_delays={},
    )


# --- playout end-to-end ---


def test_state_space_playout_produces_events():
    """The advanced playout spawns, generates, and completes instances end-to-end."""
    random.seed(0)
    np.random.seed(0)
    model = _advanced_model(_order_items_log())
    ocel, finished, spawned = model.run(sim_duration_s=6 * HOUR, resource_pool={})

    assert spawned > 0
    assert finished > 0
    assert ocel.events.height > 0
    assert ocel.objects.height > 0
    # Activities and object types stay within the source log's vocabulary.
    assert set(ocel.events["_activity"].to_list()) <= {"create", "pick", "ship"}
    assert set(ocel.objects["_objType"].to_list()) <= {"Order", "Item"}


def test_state_space_playout_no_arrivals_is_empty():
    """A zero arrival rate spawns nothing."""
    random.seed(0)
    np.random.seed(0)
    ocel = _order_items_log()
    structure_variants = find_object_structure_variants(ocel)
    arrival = {sv: _flat_arrival(rate=0.0) for sv in structure_variants}
    playout = StateSpacePlayoutStrategy(
        StateSpaceModel.build(ocel), structure_variants, arrival
    )
    model = OCProcessAreaSimulationModel(
        playout_strategy=playout,
        resource_constraints={},
        resource_allocation_strategy={},
        resource_cooldown_distribution={},
        needed_resources_per_activity={},
        simulation_config=OCProcessAreaSimulationConfiguration(),
        source_log_start_unix=int(START.timestamp()),
        activity_delays={},
    )
    ocel, finished, spawned = model.run(sim_duration_s=6 * HOUR, resource_pool={})
    assert spawned == 0
    assert finished == 0
    assert ocel.events.height == 0


def test_next_event_is_generated_in_the_loop_with_runtime_context(monkeypatch):
    """The playout generates each next event by calling ``step`` inside the loop,
    handing it a runtime context (the seam for runtime-conditioned generation)."""
    from totem_lib.simulation.utils import state_space as ss

    captured = []
    original_step = ss.ExecutionGenerator.step

    def spy_step(self, runtime_context=None):
        captured.append(runtime_context)
        return original_step(self, runtime_context)

    monkeypatch.setattr(ss.ExecutionGenerator, "step", spy_step)

    random.seed(0)
    np.random.seed(0)
    model = _advanced_model(_order_items_log())
    model.run(sim_duration_s=6 * HOUR, resource_pool={"Worker": 2})

    # step was invoked (lazy, in-loop generation) with a live runtime context.
    assert captured
    contexts = [rc for rc in captured if rc is not None]
    assert contexts
    assert "resource_utilization" in contexts[0]
    assert "Worker" in contexts[0]["resource_utilization"]


def test_resource_demand_is_drawn_once_per_pending_event(monkeypatch):
    """A pending event keeps its drawn resource demand while it is blocked, so
    congestion cannot bias the demand towards draws that happen to fit. One
    Worker with a 10 min cooldown for 4 Worker events per case and 3 cases per
    hour blocks instances repeatedly; still, every generated event is drawn once.
    """
    from totem_lib.simulation import simulation as sim
    from totem_lib.simulation.utils import state_space as ss

    draws = []
    original_sample = sim._sample_needed_resources

    def spy_sample(activity_res_dist, resource_pool_expanded):
        draws.append(activity_res_dist)
        return original_sample(activity_res_dist, resource_pool_expanded)

    generated = []
    original_step = ss.ExecutionGenerator.step

    def spy_step(self, runtime_context=None):
        event = original_step(self, runtime_context)
        if event is not None:
            generated.append(event)
        return event

    monkeypatch.setattr(sim, "_sample_needed_resources", spy_sample)
    monkeypatch.setattr(ss.ExecutionGenerator, "step", spy_step)

    random.seed(0)
    np.random.seed(0)
    model = _advanced_model(_order_items_log())
    one_worker = {"Worker": {"count_distribution": {1: 1.0}}}
    activities = ("create", "pick", "ship")
    model.needed_resources_per_activity = {
        sv: {act: one_worker for act in activities}
        for sv in model.playout_strategy.structure_variants
    }
    model.resource_cooldown_distribution = {
        act: {"Worker": {"samples": [600.0]}} for act in activities
    }
    ocel, finished, spawned = model.run(
        sim_duration_s=6 * HOUR, resource_pool={"Worker": 1}
    )

    assert ocel.events.height > 0
    assert finished < spawned  # congested: the Worker is the bottleneck
    assert len(draws) == len(generated)


def test_delay_starts_at_the_latest_event_of_the_own_objects(monkeypatch):
    """The delay of an event starts at the latest previous event of its objects
    (its EOG predecessor), not at the previous event of the instance. After
    create(order, item), pick(item) waits 2 h; ship(order) only depends on create
    and is due 1 h after it, so it fires right after pick instead of 1 h later."""
    from totem_lib.simulation.utils import state_space as ss

    def scripted_step(self, runtime_context=None):
        order = next(o for o, t in self.object_type_map.items() if t == "Order")
        item = next(o for o, t in self.object_type_map.items() if t == "Item")
        script = [("create", [order, item]), ("pick", [item]), ("ship", [order])]
        if len(self.events) == len(script):
            return None
        event = script[len(self.events)]
        self.events.append(event)
        return event

    monkeypatch.setattr(ss.ExecutionGenerator, "step", scripted_step)

    random.seed(0)
    np.random.seed(0)
    model = _advanced_model(_order_items_log())
    model.activity_delays = {"pick": [2 * HOUR], "ship": [HOUR]}
    ocel, finished, _ = model.run(sim_duration_s=6 * HOUR, resource_pool={})

    assert finished > 0
    times = defaultdict(dict)
    for row in ocel.events.iter_rows(named=True):
        instance = row["_eventId"].split("_")[2]
        times[instance][row["_activity"]] = row["_timestampUnix"]
    complete = [t for t in times.values() if len(t) == 3]
    assert complete
    for t in complete:
        assert t["pick"] - t["create"] == 2 * HOUR
        # Counted from pick (the previous event of the instance), ship would
        # fire at pick + 1 h.
        assert t["ship"] - t["pick"] < HOUR


def test_same_resource_fixes_the_drawn_demand():
    """ship draws two Workers but create used one: a strict same_resource relation
    makes ship reuse create's Worker instead of blocking its instance forever."""
    random.seed(0)
    np.random.seed(0)
    model = _advanced_model(_order_items_log())
    model.needed_resources_per_activity = {
        sv: {
            "create": {"Worker": {"count_distribution": {1: 1.0}}},
            "ship": {"Worker": {"count_distribution": {2: 1.0}}},
        }
        for sv in model.playout_strategy.structure_variants
    }
    model.resource_constraints = {
        sv: {"ship": {"create": {"Worker": "same_resource"}}}
        for sv in model.playout_strategy.structure_variants
    }
    ocel, _, _ = model.run(sim_duration_s=6 * HOUR, resource_pool={"Worker": 5})

    resources = defaultdict(dict)
    for row in ocel.events.iter_rows(named=True):
        instance = row["_eventId"].split("_")[2]
        attributes = json.loads(row["_attributes"])
        resources[instance][row["_activity"]] = attributes["process_area_resources"]

    shipped = [acts for acts in resources.values() if "ship" in acts]
    assert shipped
    assert all(acts["ship"] == acts["create"] for acts in shipped)
