"""Temporal train/test split.

Following Chapela-Campa et al., executions that span the split point are
removed. An execution is a connected component of the scenario's business
objects. When that removal leaves too little of the scenario in the test set
(executions that run for months, as in the entire OM log), the split falls back
to removing only the objects whose lifecycle spans the split point.

Only scenario events are touched by the removal. Events outside the scenario
are merely cut at the split point: they stay in the training log as context for
resource discovery (calendars, cooldowns, external load).
"""

import polars as pl

from .common import components, with_events


def compute_t_split(ocel, train_share: float) -> int:
    """Timestamp below which ``train_share`` of all events lie."""
    timestamps = ocel.events.get_column("_timestampUnix").sort().to_list()
    return int(timestamps[int(train_share * len(timestamps))])


def _classify(unit_of_event, timestamps, t_split):
    """Per unit: ``train``, ``test`` or ``spanning`` from its event times."""
    span = {}
    for unit, ts in zip(unit_of_event, timestamps, strict=True):
        if unit is not None:
            lo, hi = span.get(unit, (ts, ts))
            span[unit] = (min(lo, ts), max(hi, ts))
    return {
        unit: "train" if hi < t_split else "test" if lo >= t_split else "spanning"
        for unit, (lo, hi) in span.items()
    }


def split_scenario(ocel, object_types, activities, t_split, min_test_event_share):
    """Splits an unfiltered log for one scenario at ``t_split``.

    Returns:
        ``(train, test, t_end, stats)``; ``stats`` holds the mode
        (``execution``/``object``), unit counts and scenario event counts.
    """
    events = ocel.events
    type_map = ocel.obj_type_map
    timestamps = events.get_column("_timestampUnix").to_list()
    types = set(object_types)
    acts = set(activities) if activities is not None else None
    scenario_objects = [
        (
            []
            if acts is not None and activity not in acts
            else [o for o in objs or [] if type_map.get(o) in types]
        )
        for activity, objs in events.select(["_activity", "_objects"]).iter_rows()
    ]
    n_scenario_events = sum(1 for objs in scenario_objects if objs)

    component = components(scenario_objects)
    unit_of_event = [component[objs[0]] if objs else None for objs in scenario_objects]
    unit_class = _classify(unit_of_event, timestamps, t_split)
    event_class = [unit_class.get(u) for u in unit_of_event]
    test_share = event_class.count("test") / max(n_scenario_events, 1)

    mode = "execution"
    if test_share < min_test_event_share:
        mode = "object"
        unit_class = _classify(
            [o for objs in scenario_objects for o in objs],
            [
                ts
                for objs, ts in zip(scenario_objects, timestamps, strict=True)
                for _ in objs
            ],
            t_split,
        )
        spanning = {o for o, c in unit_class.items() if c == "spanning"}
    else:
        spanning = {
            o for o, root in component.items() if unit_class[root] == "spanning"
        }

    kept_objects, kept_qualifiers, keep = [], [], []
    for objs, quals, scen_objs in zip(
        events.get_column("_objects").to_list(),
        events.get_column("_qualifiers").to_list(),
        scenario_objects,
        strict=True,
    ):
        pairs = [
            (o, q)
            for o, q in zip(objs or [], quals or [], strict=False)
            if not scen_objs or o not in spanning
        ]
        kept_objects.append([o for o, _ in pairs])
        kept_qualifiers.append([q for _, q in pairs])
        keep.append(not scen_objs or any(o not in spanning for o in scen_objs))
    events = events.with_columns(
        pl.Series("_objects", kept_objects, dtype=pl.List(pl.Utf8)),
        pl.Series("_qualifiers", kept_qualifiers, dtype=pl.List(pl.Utf8)),
    ).filter(pl.Series(keep))

    is_train = pl.col("_timestampUnix") < t_split
    train = with_events(ocel, events.filter(is_train))
    test = with_events(ocel, events.filter(~is_train))

    kept_ts = [
        ts
        for objs, k, ts in zip(scenario_objects, keep, timestamps, strict=True)
        if objs and k
    ]
    classes = list(unit_class.values())
    stats = {
        "mode": mode,
        "units_train": classes.count("train"),
        "units_test": classes.count("test"),
        "units_spanning": classes.count("spanning"),
        "scenario_events": n_scenario_events,
        "scenario_events_train": sum(1 for ts in kept_ts if ts < t_split),
        "scenario_events_test": sum(1 for ts in kept_ts if ts >= t_split),
        "test_share_by_execution": round(test_share, 4),
    }
    return train, test, int(max(timestamps)), stats
