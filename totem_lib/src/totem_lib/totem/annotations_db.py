"""Descriptive annotations for a discovered TOTeM model, computed in DuckDB.

A TOTeM relation condenses many observations into one symbol (``1..*``, "during",
...). The annotations keep the distributions behind those symbols so a viewer can
explain them. They never influence the model: they are a separate, JSON-compatible
object that travels next to it.

Counting follows :func:`totemDiscovery_db` exactly (same connections between
objects, same totals), so an annotation always adds up to the histogram its
symbol was derived from.
"""

from __future__ import annotations

from collections import defaultdict
from typing import Any, Iterable

from ..ocel.ocel_duckdb import OcelDuckDB
from ..progress import as_progress
from .histograms_db import _AGGREGATE_CONNECTIONS_CTE

TOTEM_ANNOTATIONS_VERSION = 1

#: Columns of the lifespan heatmap.
LIFESPAN_BINS = 24
#: Share of the related object pairs whose joint lifespan the heatmap covers
#: completely. Cutting the longest pairs keeps one outlier from squeezing all
#: others into the first column.
LIFESPAN_COVERAGE = 0.95
#: Up to this many related objects, every number gets its own histogram bar.
MAX_EXACT_COUNT = 12

Pair = tuple[str, str]


def compute_totem_annotations_db(
    ocel_db: OcelDuckDB,
    type_relations: Iterable[Iterable[str]],
    progress=None,
) -> dict[str, Any]:
    """Compute the annotations of a TOTeM model discovered from ``ocel_db``.

    ``type_relations`` are the related type pairs of the model
    (``Totem.type_relations``). The result has one entry per *direction* of each
    pair in ``relations`` and one per object type in ``object_types``:

    - ``event_cardinality``: per activity, the number of events with an object of
      type ``from`` that involve zero, one or many objects of type ``to``.
    - ``log_cardinality``: histogram of the number of ``to`` objects each ``from``
      object is related to.
    - ``temporal``: for all related object pairs, aligned at the first event of
      either object, how many objects of each side are alive over time.

    All durations are in seconds.
    """
    conn = ocel_db.conn
    progress = as_progress(progress)
    pairs: set[Pair] = set()
    for relation in type_relations:
        members = sorted(relation)
        if len(members) == 2:
            pairs.add((members[0], members[1]))
            pairs.add((members[1], members[0]))

    progress.report(0.0, "Annotating object lifespans")
    object_types = _object_type_lifespans(conn)
    progress.report(0.1, "Annotating event cardinalities per activity")
    event_cardinality = _event_cardinality_by_activity(conn, pairs)
    progress.report(0.4, "Annotating log cardinality distributions")
    log_cardinality = _log_cardinality_distribution(conn, pairs, object_types)
    progress.report(0.7, "Annotating temporal relations")
    temporal = _lifespan_heatmaps(conn, pairs)
    progress.report(1.0)

    return {
        "version": TOTEM_ANNOTATIONS_VERSION,
        "object_types": object_types,
        "relations": [
            {
                "from": source,
                "to": target,
                "event_cardinality": event_cardinality.get((source, target)),
                "log_cardinality": log_cardinality.get((source, target)),
                "temporal": temporal.get((source, target)),
            }
            for source, target in sorted(pairs)
        ],
    }


def _object_type_lifespans(conn) -> dict[str, dict[str, Any]]:
    rows = conn.execute("""
        WITH lifetimes AS (
            SELECT o.obj_type, MAX(e.timestamp_unix) - MIN(e.timestamp_unix) AS lifespan
            FROM objects o
            JOIN event_object eo ON o.obj_id = eo.obj_id
            JOIN events e ON eo.event_id = e.event_id
            GROUP BY o.obj_id, o.obj_type
        )
        SELECT obj_type, COUNT(*), AVG(lifespan), MEDIAN(lifespan), MAX(lifespan)
        FROM lifetimes
        GROUP BY obj_type
        ORDER BY obj_type
    """).fetchall()
    return {
        object_type: {
            "objects": int(count),
            "mean_lifespan": float(mean),
            "median_lifespan": float(median),
            "max_lifespan": float(longest),
        }
        for object_type, count, mean, median, longest in rows
    }


def _event_cardinality_by_activity(conn, pairs: set[Pair]) -> dict[Pair, dict]:
    counts_cte = """
        WITH event_type_counts AS (
            SELECT e.event_id, e.activity, o.obj_type, COUNT(*) AS n
            FROM events e
            JOIN event_object eo ON e.event_id = eo.event_id
            JOIN objects o       ON eo.obj_id   = o.obj_id
            GROUP BY e.event_id, e.activity, o.obj_type
        )
    """
    totals: dict[str, dict[str, int]] = defaultdict(dict)
    for object_type, activity, total in conn.execute(f"""
        {counts_cte}
        SELECT obj_type, activity, COUNT(*) FROM event_type_counts GROUP BY ALL
    """).fetchall():
        totals[object_type][activity] = int(total)

    # Only events with both types show up here; the rest of the source type's
    # events are the zeros.
    joint = {
        (source, target, activity): (int(one), int(many), int(objects), int(most))
        for source, target, activity, one, many, objects, most in conn.execute(f"""
            {counts_cte}
            SELECT src.obj_type, tgt.obj_type, src.activity,
                   COUNT(*) FILTER (tgt.n = 1), COUNT(*) FILTER (tgt.n > 1),
                   SUM(tgt.n), MAX(tgt.n)
            FROM event_type_counts src
            JOIN event_type_counts tgt
              ON tgt.event_id = src.event_id AND tgt.obj_type <> src.obj_type
            GROUP BY src.obj_type, tgt.obj_type, src.activity
        """).fetchall()
    }

    result = {}
    for source, target in pairs:
        activities = []
        for activity, total in totals.get(source, {}).items():
            one, many, objects, most = joint.get((source, target, activity), (0, 0, 0, 0))
            activities.append(
                {
                    "activity": activity,
                    "total": total,
                    "zero": total - one - many,
                    "one": one,
                    "many": many,
                    "mean": objects / total,
                    "max": most,
                }
            )
        activities.sort(key=lambda entry: (-entry["total"], entry["activity"]))
        result[(source, target)] = {
            "total": sum(entry["total"] for entry in activities),
            "activities": activities,
        }
    return result


def _log_cardinality_distribution(
    conn, pairs: set[Pair], object_types: dict[str, dict[str, Any]]
) -> dict[Pair, dict]:
    distributions: dict[Pair, dict[int, int]] = defaultdict(dict)
    for source, target, n, objects in conn.execute(f"""
        WITH
        {_AGGREGATE_CONNECTIONS_CTE},
        related_counts AS (
            SELECT source.obj_type AS source_type, target.obj_type AS target_type,
                   COUNT(*) AS n
            FROM all_conn connection
            JOIN objects source ON connection.src_obj = source.obj_id
            JOIN objects target ON connection.tgt_obj = target.obj_id
            WHERE source.obj_type <> target.obj_type
              AND source.obj_id IN (SELECT obj_id FROM event_object)
            GROUP BY source.obj_id, source.obj_type, target.obj_type
        )
        SELECT source_type, target_type, n, COUNT(*)
        FROM related_counts
        GROUP BY source_type, target_type, n
    """).fetchall():
        distributions[(source, target)][int(n)] = int(objects)

    result = {}
    for source, target in pairs:
        counts = dict(distributions.get((source, target), {}))
        total = object_types.get(source, {}).get("objects", 0)
        unrelated = total - sum(counts.values())
        if unrelated > 0:
            counts[0] = unrelated
        if not counts:
            continue
        result[(source, target)] = {
            "total": total,
            "mean": sum(n * objects for n, objects in counts.items()) / total,
            "median": _median(counts, total),
            "max": max(counts),
            "bins": _count_bins(counts),
        }
    return result


def _median(counts: dict[int, int], total: int) -> int:
    """Lower median of a ``{value: occurrences}`` distribution."""
    seen = 0
    for value in sorted(counts):
        seen += counts[value]
        if 2 * seen >= total:
            return value
    return 0


def _count_bins(counts: dict[int, int]) -> list[dict[str, int]]:
    """Histogram bars from 0 to the largest count, without gaps.

    Long-tailed distributions switch to ranges that double in width (2-3, 4-7,
    8-15, ...). Zero and one always keep their own bar: they are the values the
    cardinality symbols distinguish.
    """
    largest = max(counts)
    if largest <= MAX_EXACT_COUNT:
        ranges = [(n, n) for n in range(largest + 1)]
    else:
        ranges = [(0, 0)]
        low = 1
        while low <= largest:
            ranges.append((low, 2 * low - 1))
            low *= 2
    return [
        {
            "min": low,
            "max": high,
            "count": sum(objects for n, objects in counts.items() if low <= n <= high),
        }
        for low, high in ranges
    ]


def _lifespan_heatmaps(conn, pairs: set[Pair]) -> dict[Pair, dict]:
    """Occupancy of the two lifespans of each related object pair over time.

    Time zero is the first event of the earlier object of each pair. A lifespan
    counts for every column it touches, so an object with a single event still
    shows up in one column.
    """
    # Both queries need the same pairwise offsets; the temporary table avoids
    # joining the connections twice. It is dropped again because the connection
    # is shared between requests.
    table = "_totem_annotation_lifespans"
    conn.execute(f"DROP TABLE IF EXISTS temp.main.{table}")
    try:
        conn.execute(f"""
            CREATE TEMP TABLE {table} AS
            WITH
            {_AGGREGATE_CONNECTIONS_CTE},
            lifetimes AS (
                SELECT o.obj_id, o.obj_type,
                       MIN(e.timestamp_unix) AS min_t,
                       MAX(e.timestamp_unix) AS max_t
                FROM objects o
                JOIN event_object eo ON o.obj_id = eo.obj_id
                JOIN events e ON eo.event_id = e.event_id
                GROUP BY o.obj_id, o.obj_type
            )
            SELECT source.obj_type AS source_type,
                   target.obj_type AS target_type,
                   source.min_t - LEAST(source.min_t, target.min_t) AS source_start,
                   source.max_t - LEAST(source.min_t, target.min_t) AS source_end,
                   target.min_t - LEAST(source.min_t, target.min_t) AS target_start,
                   target.max_t - LEAST(source.min_t, target.min_t) AS target_end
            FROM all_conn connection
            JOIN lifetimes source ON connection.src_obj = source.obj_id
            JOIN lifetimes target ON connection.tgt_obj = target.obj_id
            WHERE source.obj_type <> target.obj_type
        """)
        summaries = conn.execute(f"""
            SELECT source_type, target_type, COUNT(*),
                   QUANTILE_DISC(GREATEST(source_end, target_end), {LIFESPAN_COVERAGE}),
                   MAX(GREATEST(source_end, target_end)),
                   AVG(source_start), AVG(source_end), AVG(target_start), AVG(target_end)
            FROM {table}
            GROUP BY source_type, target_type
        """).fetchall()

        result: dict[Pair, dict] = {}
        horizons = []
        for source, target, total, covered, longest, *means in summaries:
            if (source, target) not in pairs:
                continue
            # If (almost) all pairs take no time at all, show the few that do.
            horizon = int(covered) or int(longest)
            horizons.append((source, target, horizon))
            result[(source, target)] = {
                "pairs": int(total),
                "horizon": horizon,
                "max_duration": int(longest),
                "source": _lifespan_side(means[0], means[1]),
                "target": _lifespan_side(means[2], means[3]),
            }
        if not horizons:
            return result

        values = ", ".join(["(?, ?, ?)"] * len(horizons))
        parameters = [value for row in horizons for value in row]
        rows = conn.execute(
            f"""
            WITH horizons(source_type, target_type, horizon) AS (VALUES {values}),
            sides AS (
                SELECT source_type, target_type, 'source' AS side,
                       source_start AS start_t, source_end AS end_t
                FROM {table}
                UNION ALL
                SELECT source_type, target_type, 'target', target_start, target_end
                FROM {table}
            )
            SELECT source_type, target_type, side,
                   CASE WHEN horizon = 0 THEN 0
                        ELSE LEAST(start_t * {LIFESPAN_BINS} // horizon, {LIFESPAN_BINS - 1})
                   END AS first_bin,
                   CASE WHEN horizon = 0 THEN 0
                        ELSE LEAST(end_t * {LIFESPAN_BINS} // horizon, {LIFESPAN_BINS - 1})
                   END AS last_bin,
                   COUNT(*)
            FROM sides
            JOIN horizons USING (source_type, target_type)
            WHERE start_t <= horizon
            GROUP BY ALL
            """,
            parameters,
        ).fetchall()
    finally:
        conn.execute(f"DROP TABLE IF EXISTS temp.main.{table}")

    for source, target, side, first, last, count in rows:
        alive = result[(source, target)][side]["alive"]
        for column in range(int(first), int(last) + 1):
            alive[column] += int(count)
    return result


def _lifespan_side(mean_start: float, mean_end: float) -> dict[str, Any]:
    return {
        "mean_start": float(mean_start),
        "mean_end": float(mean_end),
        "alive": [0] * LIFESPAN_BINS,
    }
