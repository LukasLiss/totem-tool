"""Process-local DuckDB registry and OCEL-loading helpers.

Every API endpoint operates on an in-memory ``OcelDuckDB`` held here for the
lifetime of the worker process. See the concurrency notes on ``_with_ocel_db``.
"""

import os
import threading
import time
from contextlib import contextmanager

from totem_lib.ocel import (
    OcelDuckDB,
    build_rule_conditions,
    describe_columns,
    drop_tables,
    import_ocel_db,
    materialize_sql_rules,
)
from totem_lib.ocel.validation import OCELValidationException, validate_ocel

from ..examples import (
    EXAMPLE_READ_ONLY_MESSAGE,
    SharedExampleLogError,
    is_shared_example_log,
)
from ..jobs import watch_connection
from ._filters import _excluded_objects_sql, _has_filter
from ._sql_filter import sql_rule_resolver


def _build_ocel_db_from_path(path: str, strict_mode: bool = False) -> OcelDuckDB:
    """Open an uploaded OCEL file as an `OcelDuckDB`, dispatching on extension."""
    ext = os.path.splitext(path)[1].lower()
    if ext == ".duckdb":
        # Read-only: the registry connection only ever reads (algorithms use
        # TEMP tables, which work on read-only connections). A read-write
        # open would be exclusive and conflict with any other opener of the
        # same file — DuckDB then raises "Could not set lock on file" /
        # "Can't open a connection to same database file with a different
        # configuration", which used to surface when several things loaded
        # at once.
        db = OcelDuckDB.load(path, read_only=True)
        if strict_mode:
            errors = validate_ocel(db.conn)
            if errors:
                db.close()
                raise OCELValidationException(errors)
        return db
    if ext in (".sqlite", ".db", ".json", ".xml", ".csv"):
        # `import_ocel_db` infers the format from the extension.
        return import_ocel_db(path, strict_mode=strict_mode)
    raise ValueError(
        f"Unsupported file type: {ext}. "
        "Supported formats: .sqlite, .db, .json, .xml, .csv, .duckdb"
    )


# Module-level process-local registry for OcelDuckDB instances.
#
# We can't use Django's cache here even though LocMemCache is "in-process":
# LocMemCache pickles every value on set() to preserve copy-on-read
# semantics, and `duckdb.DuckDBPyConnection` is a native C handle that
# cannot be pickled. Serializable derived results go through the "results"
# cache instead — see `cache_utils` (get_cached_result/set_cached_result).
#
# Concurrency model — a DuckDB connection is documented as "thread-safe but
# only one thread can execute a query at a time". Worse, our algorithms
# create connection-scoped TEMP TABLEs (e.g. `case_events` in
# `find_variants`), so two concurrent algorithm runs on the same connection
# would corrupt each other's temp state and can SIGSEGV the worker. The
# React dashboard fires four endpoints in parallel on first load, so this
# is not hypothetical.
#
# Solution: every `OcelDuckDB` carries a reentrant `lock`; every view
# acquires it for the duration of its algorithm work via
# `_with_ocel_db(user_file)`. Because the lock lives on the instance (not in
# a side table here), totem_lib code that receives the db object can take
# the same lock without importing backend internals, and a consumer that
# already holds it can call helpers that lock again (RLock). Requests for
# different files still run in parallel.
#
# The registry lives for the lifetime of the gunicorn/runserver worker.
# There is no TTL — the connection stays open until the process exits.
_OCEL_DB_REGISTRY: dict[int, OcelDuckDB] = {}
_OCEL_OBJECT_TYPES_REGISTRY: dict[int, tuple[tuple[str, int], ...]] = {}
# Per file: the time window covering the first LARGE_LOG_EVENT_LIMIT events,
# computed once at load time (see `_log_time_window`) so the frontend can
# pre-select a filter for a large log without queueing behind algorithms.
_OCEL_TIME_WINDOW_REGISTRY: dict[int, dict] = {}

# Logs with more events than this get a global time-range filter proposed.
LARGE_LOG_EVENT_LIMIT = 40_000
_OCEL_DB_REGISTRY_LOCK = threading.Lock()  # guards the dicts themselves
# Per-file locks that outlive the connection objects. `_with_ocel_db` takes
# this lock *before* looking the connection up, so a writer that has to close
# and reopen the file (`_rewrite_ocel_db_file`) can swap the registry entry
# without a reader ending up on a closed connection.
_OCEL_DB_LOCKS: dict[int, threading.RLock] = {}


def _ocel_file_lock(pk: int) -> threading.RLock:
    with _OCEL_DB_REGISTRY_LOCK:
        lock = _OCEL_DB_LOCKS.get(pk)
        if lock is None:
            lock = _OCEL_DB_LOCKS[pk] = threading.RLock()
    return lock


def _open_ocel_db_with_retry(path: str) -> OcelDuckDB:
    """Open an OCEL database, retrying briefly on file-lock conflicts.

    A concurrent writer (e.g. an upload conversion finishing, or another
    process holding the file) makes `duckdb.connect` fail immediately.
    Those windows are short, so a few retries turn a user-visible 500 into
    a slightly slower first load. Anything still failing after the retries
    is re-raised with the original message.
    """
    last_error: Exception | None = None
    for _ in range(5):
        try:
            return _build_ocel_db_from_path(path)
        except Exception as exc:  # duckdb.IOException / ConnectionException
            message = str(exc).lower()
            if "lock" in message or "different configuration" in message:
                last_error = exc
                time.sleep(0.2)
                continue
            raise
    raise last_error


def _get_or_load_ocel_db(user_file) -> OcelDuckDB:
    """
    Return the process-local `OcelDuckDB` for this file, loading it on first
    call. **Does NOT acquire the per-file lock** — callers that intend to
    run a query against the connection must use `_with_ocel_db(...)` so
    concurrent requests are serialised. Read-only helpers that only need
    cheap, non-temp-table scalar queries can still call this directly.
    """
    pk = int(user_file.pk)
    db = _OCEL_DB_REGISTRY.get(pk)
    if db is not None:
        return db
    # Double-checked locking so concurrent first-loads only import once.
    with _OCEL_DB_REGISTRY_LOCK:
        db = _OCEL_DB_REGISTRY.get(pk)
        if db is None:
            db = _open_ocel_db_with_retry(user_file.file.path)
            # SQL filter rules are evaluated in a sandbox that attaches the
            # log's file itself (see `_sql_filter`), so remember where it is.
            db.source_path = user_file.file.path
            object_types = tuple(
                (row["name"], row["count"]) for row in _object_types_with_counts(db)
            )
            window = _log_time_window(db, LARGE_LOG_EVENT_LIMIT)
            _OCEL_DB_REGISTRY[pk] = db
            _OCEL_OBJECT_TYPES_REGISTRY[pk] = object_types
            _OCEL_TIME_WINDOW_REGISTRY[pk] = window
    return db


def _log_time_window(db: OcelDuckDB, max_events: int) -> dict:
    """The time range covering the first ``max_events`` events of the log.

    ``before`` is inclusive, so ``selected_events`` can exceed ``max_events``
    when several events share the boundary second. ``needed`` is false when
    the whole log fits.
    """
    conn = db.conn
    total = conn.execute("SELECT COUNT(*) FROM events").fetchone()[0]
    result = {
        "needed": False,
        "total_events": total,
        "max_events": max_events,
        "selected_events": total,
        "after": None,
        "before": None,
    }
    if total > max_events:
        first = conn.execute("SELECT MIN(timestamp_unix) FROM events").fetchone()[0]
        boundary = conn.execute(
            "SELECT timestamp_unix FROM events ORDER BY timestamp_unix LIMIT 1 OFFSET ?",
            [max_events - 1],
        ).fetchone()[0]
        selected = conn.execute(
            "SELECT COUNT(*) FROM events WHERE timestamp_unix BETWEEN ? AND ?",
            [first, boundary],
        ).fetchone()[0]
        result.update(needed=True, after=first, before=boundary, selected_events=selected)
    return result


def _get_ocel_time_window(user_file) -> dict:
    """The load-time window for ``LARGE_LOG_EVENT_LIMIT`` events; never waits
    for the per-file algorithm lock."""
    pk = int(user_file.pk)
    window = _OCEL_TIME_WINDOW_REGISTRY.get(pk)
    if window is None:
        _get_or_load_ocel_db(user_file)
        window = _OCEL_TIME_WINDOW_REGISTRY.get(pk)
    if window is None:
        with _with_ocel_db(user_file) as db:
            window = _log_time_window(db, LARGE_LOG_EVENT_LIMIT)
        _OCEL_TIME_WINDOW_REGISTRY[pk] = window
    return window


def _get_ocel_object_types(user_file) -> list[dict]:
    """Return immutable log metadata without waiting for algorithm work.

    Entries are ``{"name": <object type>, "count": <object count>}`` dicts;
    the counts are computed once when the log is first loaded, so serving
    them never has to wait for the per-file algorithm lock.
    """
    pk = int(user_file.pk)
    object_types = _OCEL_OBJECT_TYPES_REGISTRY.get(pk)
    if object_types is None:
        _get_or_load_ocel_db(user_file)
        object_types = _OCEL_OBJECT_TYPES_REGISTRY[pk]
    return [{"name": name, "count": count} for name, count in object_types]


@contextmanager
def _with_ocel_db(user_file, job=None):
    """
    Context manager that yields a loaded `OcelDuckDB` with the per-file lock
    held. Every view that runs an algorithm on the connection must use this
    so DuckDB never executes two queries on the same connection in parallel.

    Pass the request's ``job`` (see ``api.jobs.job_scope``) so cancelling the
    job interrupts whatever statement is running on the connection.

    Usage::

        with job_scope(request, "TOTeM discovery") as job:
            with _with_ocel_db(user_file, job) as db:
                totem = totemDiscovery_db(db, progress=job.report)
    """
    with _ocel_file_lock(int(user_file.pk)):
        if job is not None:
            # Waiting for the lock may already have taken a while.
            job.check()
        db = _get_or_load_ocel_db(user_file)
        with db.lock:
            with watch_connection(job, db.conn):
                yield db


def _close_ocel_db(pk: int) -> None:
    """
    Drop and close the cached connection for an event log, for good.

    Call this before the event log's file is deleted: the registry holds a
    live read-only DuckDB handle, which keeps the file open — and on Windows
    keeps it locked, so the delete fails outright. Unlike
    ``_rewrite_ocel_db_file`` nothing is reopened afterwards, because the file
    is about to stop existing.
    """
    with _ocel_file_lock(pk):
        with _OCEL_DB_REGISTRY_LOCK:
            db = _OCEL_DB_REGISTRY.pop(pk, None)
            _OCEL_OBJECT_TYPES_REGISTRY.pop(pk, None)
            _OCEL_TIME_WINDOW_REGISTRY.pop(pk, None)
        if db is not None:
            try:
                db.close()
            except Exception:
                pass
    # Only once the lock is released can it be dropped; a reader that is
    # still queued on it holds a reference and is unaffected.
    with _OCEL_DB_REGISTRY_LOCK:
        _OCEL_DB_LOCKS.pop(pk, None)


def _rewrite_ocel_db_file(user_file, mutate):
    """
    Let ``mutate(path)`` write to the event log's DuckDB file.

    The registry only ever holds read-only connections, and DuckDB refuses a
    read-write open while a read-only handle on the same file exists in the
    process. So: take the per-file lock, drop and close the registry
    connection, run the mutation, and reopen. Readers queued on the lock pick
    up the fresh connection afterwards; the results cache misses by itself
    because its keys include the file's mtime and size.

    Reentrant with ``_with_ocel_db`` (same RLock), so a view can compute with
    the old connection and then rewrite the file in one critical section.

    Refuses a shared example log (``SharedExampleLogError``): it is read by
    every user's copy of that example. Views check this up front as well, so
    this is only the safety net.
    """
    if is_shared_example_log(user_file.file.name):
        raise SharedExampleLogError(EXAMPLE_READ_ONLY_MESSAGE)
    pk = int(user_file.pk)
    with _ocel_file_lock(pk):
        with _OCEL_DB_REGISTRY_LOCK:
            old_db = _OCEL_DB_REGISTRY.pop(pk, None)
            _OCEL_TIME_WINDOW_REGISTRY.pop(pk, None)
        if old_db is not None:
            try:
                old_db.close()
            except Exception:
                pass
        try:
            return mutate(user_file.file.path)
        finally:
            # Reopen eagerly so a failed mutation still leaves a usable
            # connection behind and the next reader does not pay for the open.
            try:
                _get_or_load_ocel_db(user_file)
            except Exception:
                pass


def _rule_conditions(conn, db, rules):
    """Conditions for the advanced filter rules on the registry connection.

    Returns ``(object_sql, object_params, event_sql, event_params, temp_tables)``
    with the conditions written against an ``objects o`` / ``events e`` row.
    SQL rules are evaluated in the sandbox and arrive as temp tables of ids,
    which the caller drops.
    """
    if not rules:
        return "", [], "", [], []
    sql_tables, created = {}, []
    if any(rule["type"] == "sql" for rule in rules):
        resolver = sql_rule_resolver(getattr(db, "source_path", None))
        sql_tables, created = materialize_sql_rules(conn, rules, resolver, prefix="_shadow_sql")
    try:
        rc = build_rule_conditions(rules, describe_columns(conn), sql_tables=sql_tables)
    except Exception:
        drop_tables(conn, created)
        raise
    object_sql, object_params = rc.object_sql()
    event_sql, event_params = rc.event_sql()
    return object_sql, object_params, event_sql, event_params, created


@contextmanager
def _filter_shadow(db, fp):
    """Context manager: temporarily shadow events/event_object/objects with
    filtered subsets so library functions work on filtered data without
    modification.  DuckDB searches the temp schema before main, so any
    unqualified SELECT against those tables uses the temp versions.

    The shadow is always torn down on exit — even if an exception occurs —
    because the DuckDB connection is persistent and shared across requests.

    Accepts the ``OcelDuckDB`` (not its connection) and only touches
    ``db.conn`` once a filter is actually active, so an unfiltered request
    never needs a live connection.

    Advanced rules (``fp["rules"]``) add conditions on objects (attribute,
    relation, first/last activity, lifespan, SQL) and on events (attribute,
    variant, SQL). They are evaluated on the unshadowed log, so they look at
    whole object histories regardless of the other filters.
    """
    if not _has_filter(fp):
        yield
        return

    conn = db.conn
    object_rules = fp.get("object_rules")
    rule_tables: list[str] = []

    # Event-level predicates (time window / activity set). These decide which
    # *events* survive and are independent of the object-type predicate.
    event_conditions, event_params = [], []
    if "after" in fp:
        event_conditions.append("timestamp_unix >= ?")
        event_params.append(fp["after"])
    if "before" in fp:
        event_conditions.append("timestamp_unix <= ?")
        event_params.append(fp["before"])
    if "activities" in fp:
        placeholders = ",".join("?" for _ in fp["activities"])
        event_conditions.append(f"activity IN ({placeholders})")
        event_params.extend(fp["activities"])

    # Objects are filtered *by type directly*, then the relation is narrowed
    # to the surviving objects, then events to the relation. Deriving objects
    # from events (the reverse) silently re-admits a removed type whenever one
    # of its objects shares an event with a kept type — in an OCEL that is
    # almost always the case, so the removed type would never disappear.
    #
    # The event-level predicates are applied *first* (they are cheap: an
    # indexed timestamp range or an activity set) so that a narrow time window
    # over a very large log never copies the whole relation table.
    #
    # The shadow is built inside the `try`: a statement that fails half-way
    # (or is interrupted by a cancelled job — `CREATE ... event_object` is the
    # slow one on a large log) must not leave the shadows created so far in
    # place, or they would filter every later request on this connection.
    try:
        object_rule_sql, object_rule_params, event_rule_sql, event_rule_params, rule_tables = (
            _rule_conditions(conn, db, fp.get("rules") or [])
        )
        if event_rule_sql:
            event_conditions.append(event_rule_sql)
            event_params.extend(event_rule_params)

        # Object conditions (lifecycle duration, event count, contained
        # activities, ...) reject whole objects of their type, judged on the
        # complete log. A rejected object goes, and so does every event it
        # takes part in, so no fragment of a rejected case survives through
        # another object that shares its events.
        if object_rules:
            excluded_sql, excluded_params = _excluded_objects_sql(object_rules)
            conn.execute(
                f"CREATE OR REPLACE TEMP TABLE _shadow_excluded AS {excluded_sql}",
                excluded_params,
            )
            relation_exclusion = (
                "AND eo.event_id NOT IN ("
                "SELECT x.event_id FROM main.event_object x "
                "WHERE x.obj_id IN (SELECT obj_id FROM _shadow_excluded))"
            )
        else:
            relation_exclusion = ""

        object_conditions, object_params = [], []
        if "object_types" in fp:
            placeholders = ",".join("?" for _ in fp["object_types"])
            object_conditions.append(f"o.obj_type IN ({placeholders})")
            object_params.extend(fp["object_types"])
        if object_rule_sql:
            object_conditions.append(object_rule_sql)
            object_params.extend(object_rule_params)
        if object_rules:
            object_conditions.append("o.obj_id NOT IN (SELECT obj_id FROM _shadow_excluded)")
        object_where = f"WHERE {' AND '.join(object_conditions)}" if object_conditions else ""
        conn.execute(
            f"CREATE OR REPLACE TEMP TABLE objects AS SELECT o.* FROM main.objects o {object_where}",
            object_params,
        )

        if event_conditions:
            conn.execute(
                f"""
                CREATE OR REPLACE TEMP TABLE _shadow_events_pre AS
                SELECT e.* FROM main.events e WHERE {' AND '.join(event_conditions)}
                """,
                event_params,
            )
            event_source = "_shadow_events_pre"
            event_restriction = "AND eo.event_id IN (SELECT event_id FROM _shadow_events_pre)"
        else:
            event_source = "main.events"
            event_restriction = ""

        conn.execute(f"""
            CREATE OR REPLACE TEMP TABLE event_object AS
            SELECT eo.* FROM main.event_object eo
            WHERE eo.obj_id IN (SELECT obj_id FROM objects) {event_restriction}
            {relation_exclusion}
        """)

        # An event survives if it passes the event-level predicates *and* still has
        # at least one surviving object relation: an event stripped of all its
        # objects carries no object-centric information.
        conn.execute(f"""
            CREATE OR REPLACE TEMP TABLE events AS
            SELECT e.* FROM {event_source} e
            WHERE e.event_id IN (SELECT event_id FROM event_object)
        """)
        if event_conditions:
            conn.execute("DROP TABLE IF EXISTS _shadow_events_pre")
        if object_rules:
            conn.execute("DROP TABLE IF EXISTS _shadow_excluded")
        if event_conditions or object_rules:
            # Objects may be left with no relation at all once events are gone.
            conn.execute("""
                CREATE OR REPLACE TEMP TABLE objects AS
                SELECT o.* FROM objects o
                WHERE o.obj_id IN (SELECT obj_id FROM event_object)
            """)
        drop_tables(conn, rule_tables)
        rule_tables = []

        # `CREATE TABLE AS` copies no indexes, so every unqualified query in the
        # algorithms would scan the shadows linearly — the opposite of the speed-up
        # a filter is meant to buy. Mirror the indexes `ocel_duckdb` puts on main.
        for stmt in (
            "CREATE INDEX idx_shadow_eo_obj ON event_object(obj_id)",
            "CREATE INDEX idx_shadow_eo_ev ON event_object(event_id)",
            "CREATE INDEX idx_shadow_obj_type ON objects(obj_type)",
            "CREATE INDEX idx_shadow_obj_id ON objects(obj_id)",
            "CREATE INDEX idx_shadow_ev_ts ON events(timestamp_unix)",
            "CREATE INDEX idx_shadow_ev_id ON events(event_id)",
        ):
            try:
                conn.execute(stmt)
            except Exception:
                pass

        yield
    finally:
        drop_tables(conn, rule_tables)
        _drop_filter_shadow(conn)


def _shadow_log_statistics(db, fp) -> dict:
    """Counts of the filtered log, read off the filter shadow.

    Used when advanced rules are active: their conditions only exist as the
    shadow builds them. Objects count once they keep at least one event,
    which matches the join-based counts of the basic filters.
    """
    with _filter_shadow(db, fp):
        n_events, n_acts, earliest, newest = db.conn.execute(
            "SELECT COUNT(*), COUNT(DISTINCT activity), MIN(timestamp_unix), MAX(timestamp_unix) FROM events"
        ).fetchone()
        n_objects, n_types = db.conn.execute(
            "SELECT COUNT(*), COUNT(DISTINCT obj_type) FROM objects "
            "WHERE obj_id IN (SELECT obj_id FROM event_object)"
        ).fetchone()
    return {
        "num_events": n_events,
        "num_unique_activities": n_acts,
        "num_objects": n_objects,
        "num_object_types": n_types,
        "earliest_timestamp": earliest,
        "newest_timestamp": newest,
    }


_SHADOW_TABLES = ("objects", "event_object", "events", "_shadow_events_pre", "_shadow_excluded")
# A cancelled job keeps interrupting its connection until the view has unwound
# (see `api.jobs`), and an interrupt can hit a DROP here. A retry right after
# it goes through; the bound only keeps a broken connection from looping.
_SHADOW_DROP_ATTEMPTS = 5


def _drop_filter_shadow(conn) -> None:
    """Drop the temp shadows of `_filter_shadow`, whichever of them exist."""
    for tbl in _SHADOW_TABLES:
        for _ in range(_SHADOW_DROP_ATTEMPTS):
            try:
                # Qualified on purpose: for a shadow that was never created, an
                # unqualified DROP would resolve to the real table in `main`.
                conn.execute(f"DROP TABLE IF EXISTS temp.main.{tbl}")
                break
            except Exception:
                continue


def _object_types(db: OcelDuckDB) -> list[str]:
    """Distinct object types in the log (sorted, frontend-friendly)."""
    return sorted(
        r[0]
        for r in db.conn.execute("SELECT DISTINCT obj_type FROM objects").fetchall()
    )


def _object_types_with_counts(db: OcelDuckDB) -> list[dict]:
    """Object types with per-type object counts, sorted by name."""
    return [
        {"name": r[0], "count": r[1]}
        for r in db.conn.execute(
            "SELECT obj_type, COUNT(*) FROM objects GROUP BY obj_type ORDER BY obj_type"
        ).fetchall()
    ]


def _activities_with_counts(db: OcelDuckDB) -> list[dict]:
    """Activity names with per-activity event counts, sorted by name."""
    return [
        {"name": r[0], "count": r[1]}
        for r in db.conn.execute(
            "SELECT activity, COUNT(*) FROM events GROUP BY activity ORDER BY activity"
        ).fetchall()
    ]
