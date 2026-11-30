"""Step 3: scoring a simulated run against the test log.

The simulated log is first restricted to the test window, the way the test log
was cut from the source log:

- executions that start before the split point are dropped (the engine starts
  at the full hour before it), as are executions that start after ``t_end``
  (they arrive in the extra run time of logs with only completed cases);
- at the end, events after ``t_end`` are cut, mirroring the extraction cut of
  the real log; for logs that contain only completed cases, executions that
  end after ``t_end`` are dropped entirely instead.

Control-flow, temporal and congestion metrics follow Chapela-Campa et al.
(BPM 2023); counts, object-centric and resource metrics are the extensions of
this thesis. Every row is ``(metric, detail, value)``; ``detail`` names the
object/resource type or which log a raw figure belongs to.
"""

import math

import polars as pl

from totem_lib import ObjectCentricEventLog
from totem_lib.simulation.evaluation import (
    absolute_event_distribution_distance,
    active_hour_share_distance,
    cardinality_distribution_distance,
    circadian_event_distribution_distance,
    count_summary_distance,
    cycle_time_distribution_distance,
    cycle_time_summary,
    execution_arrival_distribution_distance,
    interarrival_time_distribution_distance,
    n_gram_distance_absolute,
    n_gram_distance_relative,
    object_count_distance,
    object_graph_edit_distance,
    object_lifecycle_distance,
    relative_event_distribution_distance,
    resource_distribution_distance,
)
from totem_lib.simulation.evaluation._eval_utils import get_variants
from totem_lib.simulation.evaluation.object_centric import most_frequent_variants

from .common import execution_ids, execution_spans, with_events
from .config import GED_MAX_VARIANTS, GED_TIMEOUT_S, NGRAM_N


def restrict_to_window(
    ocel: ObjectCentricEventLog, t_start: int, t_end: int, drop_unfinished: bool
) -> tuple[ObjectCentricEventLog, dict]:
    """The test-window rules (see module docstring); returns the log and the
    numbers of dropped executions and cut events."""
    events = ocel.events
    if events.height == 0:
        return ocel, {
            "executions_before_start": 0,
            "executions_after_end": 0,
            "executions_unfinished": 0,
            "events_cut": 0,
        }
    ids = execution_ids(ocel)
    spans = execution_spans(ocel, ids)
    early = {cc for cc, (first, _) in spans.items() if first < t_start}
    late = {cc for cc, (first, _) in spans.items() if first > t_end}
    unfinished = {cc for cc, (_, last) in spans.items() if last > t_end} - early - late
    drop = early | late
    if drop_unfinished:
        drop |= unfinished
    keep = [cc is not None and cc not in drop for cc in ids]
    kept = events.filter(pl.Series(keep))
    n_before_cut = kept.height
    kept = kept.filter(pl.col("_timestampUnix") <= t_end)
    stats = {
        "executions_before_start": len(early),
        "executions_after_end": len(late),
        "executions_unfinished": len(unfinished),
        "events_cut": n_before_cut - kept.height,
    }
    return with_events(ocel, kept), stats


def _top_coverage(log) -> float:
    """Share of executions in the variants the graph edit distance compares."""
    variants = list(get_variants(log))
    total = sum(v.support for v in variants)
    top = most_frequent_variants(variants, GED_MAX_VARIANTS)
    return sum(v.support for v in top) / total if total else math.nan


def _clean(value):
    if value is None:
        return math.nan
    value = float(value)
    return math.nan if math.isinf(value) else value


def evaluate_pair(
    actual,
    simulated,
    actual_type_map: dict,
    simulated_type_map: dict,
    object_centric: bool,
    with_resources: bool,
    window: tuple[int, int],
) -> list[tuple[str, str, float]]:
    """All metrics of one windowed simulated log against the filtered test log.
    Object-centric metrics (incl. GED) only for object-centric logs; resource
    metrics only with resources; ``window`` is the reference period of the
    active-hour share."""
    rows = [
        ("ngd_absolute", "", n_gram_distance_absolute(actual, simulated, n=NGRAM_N)),
        ("ngd_relative", "", n_gram_distance_relative(actual, simulated, n=NGRAM_N)),
        (
            "absolute_event_distribution",
            "",
            absolute_event_distribution_distance(actual, simulated),
        ),
        (
            "circadian_event_distribution",
            "",
            circadian_event_distribution_distance(actual, simulated),
        ),
        (
            "relative_event_distribution",
            "",
            relative_event_distribution_distance(actual, simulated),
        ),
        (
            "cycle_time_distribution",
            "",
            cycle_time_distribution_distance(actual, simulated),
        ),
        (
            "interarrival_time_distribution",
            "",
            interarrival_time_distribution_distance(actual, simulated),
        ),
        (
            "execution_arrival_distribution",
            "",
            execution_arrival_distribution_distance(actual, simulated),
        ),
    ]
    for log_name, log in (("actual", actual), ("simulated", simulated)):
        summary = cycle_time_summary(log)
        rows.append(("cycle_time_mean_s", log_name, summary.get("mean_s")))
        rows.append(("cycle_time_std_s", log_name, summary.get("std_s")))
    for metric, values in count_summary_distance(actual, simulated).items():
        rows.append((f"count_{metric}", "actual", values["actual"]))
        rows.append((f"count_{metric}", "simulated", values["simulated"]))
        rows.append((f"count_{metric}", "rel_diff", values["rel_diff"]))

    if object_centric:
        for otype, values in object_count_distance(actual, simulated).items():
            rows.append(("object_count", f"{otype}|actual", values["actual"]))
            rows.append(("object_count", f"{otype}|simulated", values["simulated"]))
        for (anchor, related), emd in cardinality_distribution_distance(
            actual, simulated
        ).items():
            rows.append(("cardinality_distribution", f"{anchor}->{related}", emd))
        for otype, values in object_lifecycle_distance(actual, simulated).items():
            rows.append(("object_lifecycle_length", otype, values["length_1wd"]))
            rows.append(("object_lifecycle_time_s", otype, values["time_s_1wd"]))
        ged = object_graph_edit_distance(
            actual,
            simulated,
            timeout_s=GED_TIMEOUT_S,
            max_variants=GED_MAX_VARIANTS,
        )
        rows.append(("graph_edit_distance", "", ged))
        for log_name, log in (("actual", actual), ("simulated", simulated)):
            rows.append(("ged_variant_coverage", log_name, _top_coverage(log)))

    if with_resources:
        distance = resource_distribution_distance(
            actual,
            simulated,
            actual_obj_type_map=actual_type_map,
            simulated_obj_type_map=simulated_type_map,
        )
        for rtype, values in distance.items():
            rows.append(
                ("resource_distribution", rtype, values["events_per_resource_1wd"])
            )
        shares = active_hour_share_distance(
            actual,
            simulated,
            *window,
            actual_obj_type_map=actual_type_map,
            simulated_obj_type_map=simulated_type_map,
        )
        for rtype, values in shares.items():
            rows.append(("active_hour_share", rtype, values["share_1wd"]))
            rows.append(
                ("active_hour_share_mean", f"{rtype}|actual", values["mean_actual"])
            )
            rows.append(
                (
                    "active_hour_share_mean",
                    f"{rtype}|simulated",
                    values["mean_simulated"],
                )
            )

    return [(metric, detail, _clean(value)) for metric, detail, value in rows]


def score_run(split, actual, actual_type_map, simulated, simulated_type_map):
    """All metrics of one simulated run of ``split``, plus the ``window_*``
    counts of what the test window removed."""
    meta = split.meta
    windowed, removed = restrict_to_window(
        simulated, meta["t_split"], meta["t_end"], meta["complete_cases_only"]
    )
    rows = evaluate_pair(
        actual,
        windowed,
        actual_type_map,
        simulated_type_map,
        object_centric=split.object_centric,
        with_resources=bool(meta["resource_types"]),
        window=(meta["t_split"], meta["t_end"]),
    )
    return rows + [(f"window_{k}", "", float(v)) for k, v in removed.items()]
