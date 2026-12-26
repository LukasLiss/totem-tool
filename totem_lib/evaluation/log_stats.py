"""
Measure and verify the statistics of each evaluation log.

Imports every available log with `import_ocel` (a case-centric XES log, which only
DuckDB reads, with `import_ocel_db`) and reports how big it is: event count,
object count, activity and object-type counts, relation counts and time range. These are
the values recorded in evaluation/datasets.py, and the axes the runtime plots use.

Logs that have not been downloaded are skipped, not treated as failures.

Run from the totem_lib/ directory:
    python evaluation/log_stats.py
"""

import sys
import tempfile
from datetime import datetime, timezone
from pathlib import Path

# Run either as a script (`python evaluation/log_stats.py`) or imported as
# `evaluation.log_stats`, so both totem_lib/src and totem_lib itself go on the path.
_TOTEM_LIB = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(_TOTEM_LIB / "src"))
sys.path.insert(0, str(_TOTEM_LIB))

import polars as pl

from evaluation.datasets import (
    LOGS,
    STATISTIC_FIELDS,
    EvaluationLog,
    LogStatistics,
    import_args,
)
from totem_lib.ocel.importer import import_ocel
from totem_lib.ocel.importer_db import import_ocel_db


# ---------------------------------------------------------------------------
# Measurement
# ---------------------------------------------------------------------------

# Rows of the event self-join expanded at once when counting connected objects. The
# Angular log has 280 million of them, too many to hold in memory together.
PAIR_ROWS_PER_BATCH = 20_000_000


def count_connected_object_pairs(ocel, batch_rows: int = PAIR_ROWS_PER_BATCH) -> int:
    """
    Unordered pairs of different objects connected by a shared event or an
    object-to-object relation. A pair connected several times, or both ways, counts once.
    Relations to objects the log does not contain are ignored.
    """
    ids = ocel.objects.select(pl.col("_objId").unique()).with_row_index("obj")

    def pairs_of(frame: pl.DataFrame) -> pl.DataFrame:
        """(a, b) rows as distinct unordered pairs of different objects."""
        return (frame.filter(pl.col("a") != pl.col("b"))
                .select(a=pl.min_horizontal("a", "b"), b=pl.max_horizontal("a", "b"))
                .unique())

    o2o = (ocel.objects.select("_objId", "_targetObjects")
           .explode("_targetObjects").drop_nulls()
           .join(ids.rename({"obj": "a"}), on="_objId")
           .join(ids.rename({"obj": "b", "_objId": "_targetObjects"}), on="_targetObjects"))
    found = [pairs_of(o2o.select("a", "b"))]

    e2o = (ocel.events.select("_objects").with_row_index("event")
           .explode("_objects").drop_nulls()
           .join(ids, left_on="_objects", right_on="_objId")
           .select("event", "obj").unique())
    batches = (e2o.group_by("event").agg(rows=pl.len().cast(pl.Int64) ** 2).sort("event")
               .select("event", batch=pl.col("rows").cum_sum() // batch_rows))
    for batch in e2o.join(batches, on="event").partition_by("batch", include_key=False):
        joined = batch.rename({"obj": "a"}).join(batch.rename({"obj": "b"}), on="event")
        found.append(pairs_of(joined.select("a", "b")))
    return pl.concat(found).unique().height


def compute_statistics(ocel) -> LogStatistics:
    """
    Measure one imported log.

    The only place the statistics are actually computed, so every consumer gets the
    same numbers.

    Raises if the log has no events. An OCEL 1.0 file read by the OCEL 2.0 loader comes
    out empty instead of raising, and a silent zero would look like a real measurement.
    """
    if ocel.events.height == 0:
        raise ValueError("imported 0 events - wrong OCEL version or unexpected schema?")

    return LogStatistics(
        num_events=ocel.events.height,
        num_objects=ocel.objects.height,
        num_unique_activities=ocel.events["_activity"].n_unique(),
        num_object_types=ocel.objects["_objType"].n_unique(),
        # _objects and _targetObjects are list columns, so the total list length is
        # the number of relations.
        num_e2o_relations=int(ocel.events["_objects"].list.len().sum()),
        num_o2o_relations=int(ocel.objects["_targetObjects"].list.len().sum()),
        earliest_timestamp=int(ocel.events["_timestampUnix"].min()),
        newest_timestamp=int(ocel.events["_timestampUnix"].max()),
        num_connected_object_pairs=count_connected_object_pairs(ocel),
    )


def compute_statistics_db(ocel_db) -> LogStatistics:
    """compute_statistics for a log in DuckDB: the same counts, taken with SQL."""
    conn = ocel_db.conn
    events, activities, earliest, newest = conn.execute(
        "SELECT count(*), count(DISTINCT activity), min(timestamp_unix), max(timestamp_unix)"
        " FROM events").fetchone()
    if events == 0:
        raise ValueError("imported 0 events - wrong column mapping or unexpected schema?")
    objects, types = conn.execute(
        "SELECT count(*), count(DISTINCT obj_type) FROM objects").fetchone()
    (e2o,) = conn.execute("SELECT count(*) FROM event_object").fetchone()
    (o2o,) = conn.execute("SELECT count(*) FROM object_relations").fetchone()
    # The same pairs count_connected_object_pairs counts: distinct, unordered, and only
    # between different objects the log contains.
    (connected,) = conn.execute("""
        SELECT count(*) FROM (
            SELECT a.obj_id AS a, b.obj_id AS b
            FROM event_object a JOIN event_object b
              ON a.event_id = b.event_id AND a.obj_id < b.obj_id
            WHERE a.obj_id IN (SELECT obj_id FROM objects)
              AND b.obj_id IN (SELECT obj_id FROM objects)
            UNION
            SELECT least(source_obj_id, target_obj_id), greatest(source_obj_id, target_obj_id)
            FROM object_relations
            WHERE source_obj_id <> target_obj_id
              AND source_obj_id IN (SELECT obj_id FROM objects)
              AND target_obj_id IN (SELECT obj_id FROM objects)
        )""").fetchone()
    return LogStatistics(
        num_events=events, num_objects=objects, num_unique_activities=activities,
        num_object_types=types, num_e2o_relations=e2o, num_o2o_relations=o2o,
        earliest_timestamp=int(earliest), newest_timestamp=int(newest),
        num_connected_object_pairs=connected,
    )


def measure(log: EvaluationLog) -> LogStatistics:
    """Import a log and measure it."""
    if log.case_centric:
        with tempfile.TemporaryDirectory() as scratch:
            ocel_db = import_ocel_db(str(log.path), db_path=str(Path(scratch) / "log.duckdb"),
                                     mapping=log.flat_mapping)
            try:
                return compute_statistics_db(ocel_db)
            finally:
                ocel_db.close()
    return compute_statistics(import_ocel(*import_args(log)))


# ---------------------------------------------------------------------------
# Reporting
# ---------------------------------------------------------------------------

def _date(unix_seconds: int) -> str:
    return datetime.fromtimestamp(unix_seconds, timezone.utc).strftime("%Y-%m-%d")


def print_statistics(stats: LogStatistics) -> None:
    for field in STATISTIC_FIELDS:
        value = getattr(stats, field)
        if field.endswith("_timestamp"):
            print(f"  {field:24}{value} ({_date(value)})")
        else:
            print(f"  {field:24}{value:,}")
    days = stats.duration_seconds / 86400
    print(f"  {'duration':24}{days:,.0f} days")


def as_source(stats: LogStatistics) -> str:
    """The statistics as a code snippet, ready to paste into datasets.py."""
    lines = [f"                    {f}={getattr(stats, f)}," for f in STATISTIC_FIELDS]
    return "                statistics=LogStatistics(\n" + "\n".join(lines) + "\n                ),"


def compare(recorded: LogStatistics, measured: LogStatistics) -> list[str]:
    """Names of the statistics that changed since they were recorded."""
    return [
        field
        for field in STATISTIC_FIELDS
        if getattr(recorded, field) != getattr(measured, field)
    ]


# ---------------------------------------------------------------------------
# Main
# ---------------------------------------------------------------------------

def main() -> None:
    needs_update: list[str] = []

    for log in LOGS:
        print(f"\n{log.name}")
        print(f"  source:                 {log.source_url}")
        print(f"  file:                   {log.path}")

        if not log.available:
            # ASCII only: the Windows console default codepage mangles non-ASCII dashes.
            hint = "" if log.bundled else (
                f" - run: python evaluation/download_logs.py --logs {log.name}"
            )
            print(f"  SKIP: not present{hint}")
            continue

        size_mb = log.path.stat().st_size / 1024 / 1024
        print(f"  size on disk:           {size_mb:.1f} MB")
        print("  importing ...", end=" ", flush=True)

        try:
            measured = measure(log)
        except Exception as exc:
            print(f"FAILED: {type(exc).__name__}: {exc}")
            continue

        print("done")
        print_statistics(measured)

        if log.statistics is None:
            print("\n  NOT RECORDED -> paste into datasets.py:\n")
            print(as_source(measured))
            needs_update.append(log.name)
            continue

        changed = compare(log.statistics, measured)
        if changed:
            print(f"\n  MISMATCH in {', '.join(changed)} -> update datasets.py:\n")
            print(as_source(measured))
            needs_update.append(log.name)

    if needs_update:
        print(f"\n{len(needs_update)} log(s) need updating: {', '.join(needs_update)}")
    else:
        print("\nAll available logs match their recorded statistics.")


if __name__ == "__main__":
    main()
