"""
Resource-oriented evaluation measures.

- ``resource_distribution`` — per resource type: number of distinct resources
  used and the count of event participations per individual resource.
- ``resource_distribution_distance`` — per-type participation-count 1WD.
- ``resource_utilization_rate`` — span between first and last event per
  resource relative to the log span (used by the interactive tool).
- ``resource_active_hour_share`` / ``active_hour_share_distance`` — share of
  the hours of a window in which a resource takes part in an event, compared
  per resource type (used by the evaluation).
"""

import statistics
from collections import defaultdict

from scipy.stats import wasserstein_distance

from ..utils.event_resources import event_resource_ids

SECONDS_PER_HOUR = 3600


def _events_with_resources(ocel, obj_type_map: dict | None = None) -> list[dict]:
    """
    Returns a list of {timestamp, activity, resources: [(rid, rtype), ...]}
    dicts, one per event.

    Resources are read from the ``process_area_resources`` attribute when
    present.
    """
    if obj_type_map is None:
        obj_type_map = ocel.obj_type_map
    out = []
    resource_ids_by_event = event_resource_ids(ocel)

    rows = ocel.events.select(["_eventId", "_timestampUnix", "_activity"]).iter_rows(
        named=True
    )

    for row in rows:
        ts = row["_timestampUnix"]
        if ts is None:
            continue
        resources = [
            (rid, obj_type_map.get(rid))
            for rid in resource_ids_by_event[row["_eventId"]]
        ]
        out.append(
            {
                "timestamp": int(ts),
                "activity": row["_activity"],
                "resources": resources,
            }
        )
    return out


def resource_distribution(ocel, obj_type_map: dict | None = None) -> dict[str, dict]:
    """
    Per resource type, the number of distinct resources used and the
    participation count per individual resource.

    Args:
        ocel:         log to evaluate.
        obj_type_map: optional resource-id -> type map (see
                      ``_events_with_resources``); defaults to
                      ``ocel.obj_type_map``.

    Returns:
        ``{res_type: {
            "n_resources":             int,                # distinct rids
            "n_event_participations":  int,                # total events
            "events_per_resource":     {rid: count},
        }}``.
    """
    events = _events_with_resources(ocel, obj_type_map)

    per_type_rids: dict[str, set] = defaultdict(set)
    per_type_event_count: dict[str, int] = defaultdict(int)
    per_resource_event_count: dict[str, int] = defaultdict(int)

    for ev in events:
        for rid, rtype in ev["resources"]:
            if rtype is None:
                continue
            per_type_rids[rtype].add(rid)
            per_type_event_count[rtype] += 1
            per_resource_event_count[rid] += 1

    result = {}
    for rtype in sorted(per_type_rids):
        result[rtype] = {
            "n_resources": len(per_type_rids[rtype]),
            "n_event_participations": per_type_event_count[rtype],
            "events_per_resource": {
                rid: per_resource_event_count[rid] for rid in per_type_rids[rtype]
            },
        }
    return result


def resource_distribution_distance(
    actual_ocel,
    simulated_ocel,
    actual_obj_type_map: dict | None = None,
    simulated_obj_type_map: dict | None = None,
) -> dict[str, dict]:
    """
    Per resource type, compares the distribution of "events per resource"
    between actual and simulated log via 1-Wasserstein distance

    Args:
        actual_ocel:            reference log.
        simulated_ocel:         simulated log.
        actual_obj_type_map:    optional resource-id -> type map for the actual
                                log; defaults to ``actual_ocel.obj_type_map``.
        simulated_obj_type_map: optional resource-id -> type map for the
                                simulated log; defaults to
                                ``simulated_ocel.obj_type_map``.

    Returns:
        ``{res_type: {
            "n_resources_actual":      int,
            "n_resources_simulated":   int,
            "events_per_resource_1wd": float,
        }}``.
    """
    actual_dist = resource_distribution(actual_ocel, actual_obj_type_map)
    sim_dist = resource_distribution(simulated_ocel, simulated_obj_type_map)

    result = {}
    for rtype in sorted(set(actual_dist) | set(sim_dist)):
        a = actual_dist.get(rtype, {})
        s = sim_dist.get(rtype, {})
        a_counts = list((a.get("events_per_resource") or {}).values())
        s_counts = list((s.get("events_per_resource") or {}).values())
        result[rtype] = {
            "n_resources_actual": a.get("n_resources", 0),
            "n_resources_simulated": s.get("n_resources", 0),
            "events_per_resource_1wd": (
                0.0
                if not a_counts and not s_counts
                else (
                    float("inf")
                    if not a_counts or not s_counts
                    else float(wasserstein_distance(a_counts, s_counts))
                )
            ),
        }
    return result


def resource_utilization_rate(
    ocel,
    observation_window_s: int | None = None,
    obj_type_map: dict | None = None,
) -> dict:
    """
    Resource utilization = (busy time) / (observation window).
    Args:
        ocel:                  log to evaluate.
        observation_window_s:  optional window length in seconds (defaults to
                               the span of all events in the log).
        obj_type_map:          optional resource-id -> type map (see
                               ``_events_with_resources``); defaults to
                               ``ocel.obj_type_map``.

    Returns:
        ``{
            "observation_window_s": int,
            "per_resource":  {rid: {"busy_s": float, "utilization": float,
                                    "n_events": int, "type": str}},
            "per_type":      {res_type: {"mean_utilization": float,
                                          "n_resources": int}},
        }``
    """
    events = _events_with_resources(ocel, obj_type_map)
    if not events:
        return {"observation_window_s": 0, "per_resource": {}, "per_type": {}}

    if observation_window_s is None:
        ts_min = min(ev["timestamp"] for ev in events)
        ts_max = max(ev["timestamp"] for ev in events)
        observation_window_s = max(1, ts_max - ts_min)

    timestamps_per_resource: dict[str, list[int]] = defaultdict(list)
    type_of_resource: dict[str, str] = {}

    for ev in events:
        for rid, rtype in ev["resources"]:
            if rtype is None:
                continue
            type_of_resource[rid] = rtype
            timestamps_per_resource[rid].append(ev["timestamp"])

    per_resource = {}
    for rid, timestamps in timestamps_per_resource.items():
        busy_s = float(max(timestamps) - min(timestamps))
        per_resource[rid] = {
            "type": type_of_resource[rid],
            "n_events": len(timestamps),
            "busy_s": busy_s,
            "utilization": busy_s / observation_window_s,
        }

    per_type_util: dict[str, list[float]] = defaultdict(list)
    for info in per_resource.values():
        per_type_util[info["type"]].append(info["utilization"])

    per_type = {
        rtype: {
            "mean_utilization": float(statistics.mean(utils)) if utils else 0.0,
            "n_resources": len(utils),
        }
        for rtype, utils in per_type_util.items()
    }

    return {
        "observation_window_s": observation_window_s,
        "per_resource": per_resource,
        "per_type": per_type,
    }


def resource_active_hour_share(
    ocel,
    t_start: int,
    t_end: int,
    obj_type_map: dict | None = None,
) -> dict[str, dict[str, float]]:
    """
    Active-hour share per resource: the share of the hours of the window
    ``[t_start, t_end]`` in which the resource takes part in at least one event.

    Unlike a utilization, this needs no busy time and can therefore be computed
    from single event timestamps in the same way for a source and a simulated
    log. Only resources with at least one event in the window are considered.

    Args:
        ocel:         log to evaluate.
        t_start:      start of the window (Unix seconds).
        t_end:        end of the window (Unix seconds).
        obj_type_map: optional resource-id -> type map (see
                      ``_events_with_resources``); defaults to
                      ``ocel.obj_type_map``.

    Returns:
        ``{res_type: {rid: share}}`` with shares in [0, 1].
    """
    first_hour = t_start // SECONDS_PER_HOUR
    n_hours = t_end // SECONDS_PER_HOUR - first_hour + 1
    if n_hours <= 0:
        return {}

    active_hours: dict[str, set[int]] = defaultdict(set)
    type_of_resource: dict[str, str] = {}
    for ev in _events_with_resources(ocel, obj_type_map):
        if not t_start <= ev["timestamp"] <= t_end:
            continue
        for rid, rtype in ev["resources"]:
            if rtype is None:
                continue
            type_of_resource[rid] = rtype
            active_hours[rid].add(ev["timestamp"] // SECONDS_PER_HOUR)

    result: dict[str, dict[str, float]] = defaultdict(dict)
    for rid, hours in active_hours.items():
        result[type_of_resource[rid]][rid] = len(hours) / n_hours
    return dict(result)


def active_hour_share_distance(
    actual_ocel,
    simulated_ocel,
    t_start: int,
    t_end: int,
    actual_obj_type_map: dict | None = None,
    simulated_obj_type_map: dict | None = None,
) -> dict[str, dict]:
    """
    Per resource type, the 1-Wasserstein distance between the active-hour
    shares of the resources in the actual and the simulated log.

    Returns:
        ``{res_type: {
            "mean_actual":    float,   # mean share over the actual resources
            "mean_simulated": float,   # mean share over the simulated resources
            "share_1wd":      float,   # distance between the two distributions
        }}``. A type present in only one log gets ``inf`` as distance.
    """
    actual = resource_active_hour_share(
        actual_ocel, t_start, t_end, actual_obj_type_map
    )
    sim = resource_active_hour_share(
        simulated_ocel, t_start, t_end, simulated_obj_type_map
    )

    result = {}
    for rtype in sorted(set(actual) | set(sim)):
        a = list(actual.get(rtype, {}).values())
        s = list(sim.get(rtype, {}).values())
        result[rtype] = {
            "mean_actual": float(statistics.mean(a)) if a else float("nan"),
            "mean_simulated": float(statistics.mean(s)) if s else float("nan"),
            "share_1wd": (
                float(wasserstein_distance(a, s)) if a and s else float("inf")
            ),
        }
    return result
