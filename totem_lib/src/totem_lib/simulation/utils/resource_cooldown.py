import logging
import random
from collections import defaultdict

from .resource_calendar import available_seconds_between

logger = logging.getLogger(__name__)


def resource_cooldown_distribution(
    ocel,
    objects_to_analyze: list[str],
    activities: list[str],
    calendars: dict[str, dict] | None = None,
) -> dict:
    """
    For each activity in the list and each resource type in the list, computes the
    distribution of the reuse distance of a resource of that type after performing
    that activity: how long it is blocked before it can take part in another event.
    A cooldown is not the processing time of the activity; events are points in
    time and the cooldown only limits the next use of the resource.

    The distance is measured from the current event to the next event in which the
    same resource appears. To end an interval all activites are considered, not only the tracked ones.
    Although the simulation mainly uses filtered logs, this function considers the entire log to accurately capture resource cooldowns.

    Only the part of that gap that the missing preconditions of the next event do
    not explain is attributed to the resource: the interval starts no earlier than
    the next event's enabling time, i.e. the latest preceding event of any of its
    objects that are not of an analysed resource type. Before that, the next event
    was not yet possible for process reasons. An event without such predecessors
    keeps the full gap. Since the result never exceeds the observed gap, the
    source log itself respects every sampled reuse distance.

    When ``calendars`` is given, an interval's duration is the resource's
    *available* (working) time in the gap rather than the raw wall-clock span:
    the time the resource is simply not present (nights, weekends) is discounted.
    The gap is discounted against the calendar of the resource that produced it,
    so the samples become calendar-free working time that is comparable across
    resources with different shifts.

    Args:
        ocel: ObjectCentricEventLog
        objects_to_analyze: list of object types to consider as resources
        activities: list of activity names to analyse
        calendars: Optional ``{key: {weekday: [24 floats]}}`` calendar
            probabilities keyed by resource id (preferred) or resource type
            (fallback). A resource with neither falls back to wall-clock time.

    Returns:
        dict: {
            activity: {
                resource_type: {
                    "samples":        list[float],  # observed cooldowns in seconds
                    "min_duration_s": float,
                    "max_duration_s": float,
                    "sample_count":   int,
                }
            }
        }
    """

    open_cooldowns: dict[str, tuple[int, str]] = {}
    last_seen: dict[str, int] = {}
    finished_intervals: dict[tuple[str, str], list[float]] = defaultdict(list)

    activities_set = set(activities)
    calendars = calendars or {}

    if ocel.events.is_empty():
        logger.warning(
            "Cannot compute resource cooldown distribution on an empty event log."
        )
        return {}

    sorted_events = ocel.events.sort(["_timestampUnix", "_eventId"])

    for row in sorted_events.iter_rows(named=True):
        timestamp = row["_timestampUnix"]
        activity = row["_activity"]
        objects = row["_objects"]
        others = [
            o for o in objects if ocel.obj_type_map.get(o) not in objects_to_analyze
        ]
        enabling = max((last_seen[o] for o in others if o in last_seen), default=None)
        for obj_id in others:
            last_seen[obj_id] = timestamp

        for obj_id in objects:
            resource_type = ocel.obj_type_map.get(obj_id)
            if resource_type not in objects_to_analyze:
                continue

            if obj_id in open_cooldowns:
                # Any event closes an open interval, regardless of whether its activity is tracked
                start_ts, start_act = open_cooldowns.pop(obj_id)
                if enabling is not None:
                    start_ts = max(start_ts, enabling)
                calendar = calendars.get(obj_id) or calendars.get(resource_type)
                duration = (
                    available_seconds_between(calendar, start_ts, timestamp)
                    if calendar
                    else timestamp - start_ts
                )
                finished_intervals[(start_act, resource_type)].append(duration)

            if activity in activities_set:
                # Only tracked activities open a new interval
                open_cooldowns[obj_id] = (timestamp, activity)

    result: dict[str, dict] = defaultdict(dict)
    for (activity, resource_type), durations in finished_intervals.items():
        result[activity][resource_type] = {
            "samples": [float(d) for d in durations],
            "min_duration_s": min(durations),
            "max_duration_s": max(durations),
            "sample_count": len(durations),
        }

    return result


def sample_cooldown(entry: dict, rng: random.Random = random) -> float:
    """Draw a cooldown (seconds) from an empirical cooldown-distribution entry.

    The draw is a non-parametric bootstrap: one of the entry's observed
    ``samples`` is picked uniformly at random. No distributional shape is
    assumed and no binning is applied. An entry without samples yields ``0.0``
    — i.e. no cooldown.

    Args:
        entry: One ``{resource_type: stats}`` value from
            ``resource_cooldown_distribution``.
        rng: Random source; pass a seeded ``random.Random`` for reproducibility.

    Returns:
        A non-negative cooldown in seconds.
    """
    samples = entry.get("samples") if entry else None
    if not samples:
        return 0.0
    return float(rng.choice(samples))
