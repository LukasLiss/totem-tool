"""The situation table: one row per decision, with the features the user chose.

Every feature uses only what was known when the token arrived at the decision
point: the object's first ``known_events`` events. Later events are never
looked at, so the model can't see the future (no data leakage).
"""

from __future__ import annotations

import math
from collections import defaultdict
from dataclasses import dataclass
from datetime import datetime, timezone
from typing import Dict, List, Mapping, Optional, Sequence, Tuple

import pandas as pd

from .decision_points import DecisionPointRows, DecisionRow
from .object_attributes import _quoted, object_attributes_of_type

BASIC_FEATURES = (
    "last_activity",
    "num_events",
    "time_since_start",
    "time_since_last_event",
    "weekday",
    "hour",
)
RELATED_PREFIX = "related_count:"
ATTRIBUTE_PREFIX = "object_attribute:"
HOUR = 3600


class UnknownFeatureError(ValueError):
    """A feature id the backend doesn't know."""


@dataclass(frozen=True)
class Event:
    event_id: str
    activity: str
    time: int  # unix seconds


# object id -> its events, in the SAME order as the replay used
Traces = Mapping[str, Sequence[Event]]
# event id -> [(object id, object type)] of the objects in that event
EventObjects = Mapping[str, Sequence[Tuple[str, str]]]
# object id -> [(unix seconds, {attribute: value})] in time order, only changed values
AttributeHistory = Mapping[str, Sequence[Tuple[int, Mapping[str, object]]]]


def _names_after(prefix: str, features: Sequence[str]) -> List[str]:
    return [f[len(prefix):] for f in features if f.startswith(prefix)]


def _check_features(features: Sequence[str]) -> None:
    for f in features:
        if f in BASIC_FEATURES:
            continue
        if f.startswith(RELATED_PREFIX) and len(f) > len(RELATED_PREFIX):
            continue
        if f.startswith(ATTRIBUTE_PREFIX) and len(f) > len(ATTRIBUTE_PREFIX):
            continue
        raise UnknownFeatureError(f'Unknown feature "{f}".')


def _value_at(history: Sequence[Tuple[int, Mapping[str, object]]], name: str, now: int):
    """The attribute's last value set at or before ``now``; None if not set yet."""
    value = None
    for t, values in history:
        if t > now:
            break
        if values.get(name) is not None:
            value = values[name]
    return value


def _features_of(
    row: DecisionRow,
    trace: Sequence[Event],
    features: Sequence[str],
    event_objects: EventObjects,
    history: Sequence[Tuple[int, Mapping[str, object]]],
) -> Dict[str, object]:
    seen = trace[: row.known_events]                    # what had happened at the arrival
    now = seen[-1].time if seen else row.arrived        # the moment we predict
    when = datetime.fromtimestamp(now, tz=timezone.utc)

    # Related objects: shared an event with this object, up to now (first level)
    related_types = _names_after(RELATED_PREFIX, features)
    related: Dict[str, set] = {t: set() for t in related_types}
    if related_types:
        for event in seen:
            for other_id, other_type in event_objects.get(event.event_id, ()):
                if other_id != row.object_id and other_type in related:
                    related[other_type].add(other_id)

    values: Dict[str, object] = {}
    for f in features:
        if f == "last_activity":
            values[f] = seen[-1].activity if seen else None
        elif f == "num_events":
            values[f] = len(seen)
        elif f == "time_since_start":
            values[f] = (now - seen[0].time) / HOUR if seen else 0.0
        elif f == "time_since_last_event":
            # 1a: how long the last activity took after the event before it
            values[f] = (seen[-1].time - seen[-2].time) / HOUR if len(seen) >= 2 else math.nan
        elif f == "weekday":
            values[f] = when.weekday()  # 0 = Monday
        elif f == "hour":
            values[f] = when.hour
        elif f.startswith(RELATED_PREFIX):
            values[f] = len(related[f[len(RELATED_PREFIX):]])
        else:  # object_attribute:<name>
            values[f] = _value_at(history, f[len(ATTRIBUTE_PREFIX):], now)
    return values


def situation_table(
    rows: Sequence[DecisionRow],
    traces: Traces,
    features: Sequence[str],
    *,
    event_objects: Optional[EventObjects] = None,
    attribute_history: Optional[AttributeHistory] = None,
) -> pd.DataFrame:
    """One line per decision: object_id, arrived, decided, the features, branch.

    ``branch`` is what the model learns to predict. ``arrived``/``decided``
    are kept for the train/test split, not as features.
    """
    _check_features(features)
    event_objects = event_objects or {}
    attribute_history = attribute_history or {}

    records = []
    for row in rows:
        record: Dict[str, object] = {
            "object_id": row.object_id,
            "arrived": row.arrived,
            "decided": row.decided,
        }
        record.update(
            _features_of(
                row,
                traces.get(row.object_id, ()),
                features,
                event_objects,
                attribute_history.get(row.object_id, ()),
            )
        )
        record["branch"] = row.branch
        records.append(record)

    table = pd.DataFrame.from_records(
        records, columns=["object_id", "arrived", "decided", *features, "branch"]
    )
    # Attribute values are often stored as text: make a column numeric
    # when every value in it is a number
    for f in features:
        if f.startswith(ATTRIBUTE_PREFIX):
            as_number = pd.to_numeric(table[f], errors="coerce")
            if as_number.notna().sum() == table[f].notna().sum():
                table[f] = as_number
    return table


# Must order the events exactly like _TIMED_TRACES_SQL in decision_points.py,
# otherwise known_events points at the wrong events.
_TRACES_SQL = """
SELECT eo.obj_id,
       list(e.event_id       ORDER BY e.timestamp_unix, e.event_id),
       list(e.activity       ORDER BY e.timestamp_unix, e.event_id),
       list(e.timestamp_unix ORDER BY e.timestamp_unix, e.event_id)
FROM event_object eo
JOIN events e  ON e.event_id = eo.event_id
JOIN objects o ON o.obj_id  = eo.obj_id
WHERE o.obj_type = ?
GROUP BY eo.obj_id
"""

# For every event of our objects: the objects of the wanted types in it
_EVENT_OBJECTS_SQL = """
SELECT DISTINCT mine.event_id, other.obj_id, o2.obj_type
FROM event_object mine
JOIN objects o1         ON o1.obj_id = mine.obj_id AND o1.obj_type = ?
JOIN event_object other ON other.event_id = mine.event_id
JOIN objects o2         ON o2.obj_id = other.obj_id
WHERE list_contains(?, o2.obj_type)
"""


def situation_table_db(
    ocel_db, result: DecisionPointRows, features: Sequence[str]
) -> pd.DataFrame:
    """:func:`situation_table` for the rows of :func:`decision_point_rows_db`."""
    _check_features(features)
    conn = ocel_db.conn
    object_type = result.object_type

    traces = {
        obj_id: [Event(*e) for e in zip(ids, activities, times)]
        for obj_id, ids, activities, times in conn.execute(_TRACES_SQL, [object_type]).fetchall()
    }

    event_objects: Dict[str, list] = defaultdict(list)
    related_types = _names_after(RELATED_PREFIX, features)
    if related_types:
        for event_id, obj_id, obj_type in conn.execute(
            _EVENT_OBJECTS_SQL, [object_type, related_types]
        ).fetchall():
            event_objects[event_id].append((obj_id, obj_type))

    history: Dict[str, list] = defaultdict(list)
    names = _names_after(ATTRIBUTE_PREFIX, features)
    if names:
        allowed = set(object_attributes_of_type(ocel_db, object_type))
        unknown = [n for n in names if n not in allowed]
        if unknown:
            raise UnknownFeatureError(f"Unknown object attributes: {', '.join(unknown)}.")
        columns = ", ".join(f"h.{_quoted(n)}" for n in names)
        for obj_id, t, *values in conn.execute(
            f"SELECT h.obj_id, h.timestamp_unix, {columns} "
            "FROM object_attribute_history h "
            "JOIN objects o ON o.obj_id = h.obj_id "
            "WHERE o.obj_type = ? "
            "ORDER BY h.obj_id, h.timestamp_unix",
            [object_type],
        ).fetchall():
            history[obj_id].append((t or 0, dict(zip(names, values))))  # no time = initial value

    return situation_table(
        result.rows, traces, features,
        event_objects=event_objects, attribute_history=history,
    )