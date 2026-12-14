"""Reading per-object traces out of a DuckDB-backed OCEL.

The second half of the decomposition (Park, Adams & van der Aalst, §4.2): the
object-centric log is projected onto one ordinary event log per object type,
``L_ot = [seq(o) | o in O, type(o) = ot]``.

Every event of the object is kept, including activities the model does not
know — those are exactly what becomes a log move during alignment. Dropping
them here would hide the deviation the user is looking for.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Iterator, List, Optional, Sequence, Tuple

from totem_lib.ocel.ocel_duckdb import OcelDuckDB

# Rows pulled from DuckDB per round trip. Traces are grouped from a sorted
# stream, so this bounds memory without bounding the log size.
_FETCH_BATCH = 50_000


@dataclass(frozen=True)
class ObjectTrace:
    """One object's event sequence, in log order.

    ``activities`` is ``trace(o)`` in the paper's notation; ``event_ids`` and
    ``timestamps`` keep the link back to the log so a deviation can name the
    events that caused it.
    """

    object_id: str
    object_type: str
    event_ids: Tuple[str, ...]
    activities: Tuple[str, ...]
    timestamps: Tuple[int, ...]

    def __len__(self) -> int:
        return len(self.activities)


def object_traces(
    ocel_db: OcelDuckDB,
    object_types: Optional[Sequence[str]] = None,
) -> Iterator[ObjectTrace]:
    """Yield one :class:`ObjectTrace` per object, grouped by object type.

    Ordering within an object is ``(timestamp_unix, event_id)`` — the same
    total order ``NewOCDFGDb.from_ocel_db`` uses to derive directly-follows
    edges, so a model discovered from a log replays on that log exactly.

    Objects with no events never appear: they contribute no behaviour and the
    join cannot produce a row for them.
    """
    params: List = []
    type_filter = ""
    if object_types is not None:
        wanted = list(dict.fromkeys(object_types))
        if not wanted:
            return
        placeholders = ", ".join(["?"] * len(wanted))
        type_filter = f"WHERE o.obj_type IN ({placeholders})"
        params = wanted

    sql = f"""
        SELECT o.obj_type, o.obj_id, e.event_id, e.activity, e.timestamp_unix
        FROM events e
        JOIN event_object eo ON e.event_id = eo.event_id
        JOIN objects o       ON eo.obj_id  = o.obj_id
        {type_filter}
        ORDER BY o.obj_type, o.obj_id, e.timestamp_unix, e.event_id
    """

    cursor = ocel_db.conn.execute(sql, params) if params else ocel_db.conn.execute(sql)

    current_key: Optional[Tuple[str, str]] = None
    event_ids: List[str] = []
    activities: List[str] = []
    timestamps: List[int] = []

    def flush() -> Optional[ObjectTrace]:
        if current_key is None:
            return None
        object_type, object_id = current_key
        return ObjectTrace(
            object_id=object_id,
            object_type=object_type,
            event_ids=tuple(event_ids),
            activities=tuple(activities),
            timestamps=tuple(timestamps),
        )

    while True:
        rows = cursor.fetchmany(_FETCH_BATCH)
        if not rows:
            break
        for object_type, object_id, event_id, activity, timestamp in rows:
            key = (object_type, object_id)
            if key != current_key:
                finished = flush()
                if finished is not None:
                    yield finished
                current_key = key
                event_ids = []
                activities = []
                timestamps = []
            event_ids.append(event_id)
            activities.append(activity)
            timestamps.append(timestamp)

    finished = flush()
    if finished is not None:
        yield finished


def object_type_counts(
    ocel_db: OcelDuckDB,
    object_types: Optional[Sequence[str]] = None,
) -> dict:
    """``{object_type: number of objects with at least one event}``.

    Used to report the denominator of a fitness figure without materialising
    every trace a second time.
    """
    params: List = []
    type_filter = ""
    if object_types is not None:
        wanted = list(dict.fromkeys(object_types))
        if not wanted:
            return {}
        placeholders = ", ".join(["?"] * len(wanted))
        type_filter = f"WHERE o.obj_type IN ({placeholders})"
        params = wanted

    sql = f"""
        SELECT o.obj_type, COUNT(DISTINCT o.obj_id) AS objects
        FROM events e
        JOIN event_object eo ON e.event_id = eo.event_id
        JOIN objects o       ON eo.obj_id  = o.obj_id
        {type_filter}
        GROUP BY o.obj_type
    """
    cursor = ocel_db.conn.execute(sql, params) if params else ocel_db.conn.execute(sql)
    return {object_type: int(count) for object_type, count in cursor.fetchall()}


def log_object_types(ocel_db: OcelDuckDB) -> Tuple[str, ...]:
    """Every object type present in the log, sorted."""
    rows = ocel_db.conn.execute(
        "SELECT DISTINCT obj_type FROM objects ORDER BY obj_type"
    ).fetchall()
    return tuple(row[0] for row in rows)
