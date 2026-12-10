"""Sandboxed evaluation of user SQL: the SQL filter rule and the SQL editor.

DuckDB's read-only mode protects the database file only, so user SQL run on
the shared registry connection could still call ``read_text('/etc/passwd')``,
``glob('/**')`` or ATTACH other files. User SQL therefore runs in a throwaway
in-memory instance that attaches the log read-only and then disables
external access for good (the setting is one-way for an instance's lifetime,
which is also why it cannot be switched off on the long-lived registry
connection: that one relies on DataFrame replacement scans the setting also
disables).

A SQL *filter rule* is evaluated here once and only its matching ids travel
back to the registry connection (``materialize_sql_rules`` in totem_lib).
The ids are cached per log version and clause, since the same filter is
applied by every component on every request.
"""

from __future__ import annotations

import os
import threading
from collections import OrderedDict
from contextlib import contextmanager

import duckdb
from totem_lib.ocel import FilterRuleError, check_single_select, sql_rule_statement

# A SQL filter runs under the per-file lock of the log (it is evaluated while
# the filter shadow is built), so it must not be able to hold that lock
# forever.
SQL_RULE_TIMEOUT_S = 60.0

# Matching-id sets kept around; each is one column of ids.
SQL_RULE_CACHE_SIZE = 16

_cache: "OrderedDict[tuple, object]" = OrderedDict()
_cache_lock = threading.Lock()


@contextmanager
def sandboxed_connection(log_path: str):
    """Yield a DuckDB connection that can only read the log at ``log_path``.

    The log is attached as ``log`` and made the default catalog, so
    unqualified names (``events``, ``objects``, …) resolve to its tables.
    Multiple read-only openers of one file are allowed, so this coexists with
    the registry connection.
    """
    conn = duckdb.connect(":memory:")
    try:
        escaped = log_path.replace("'", "''")
        conn.execute(f"ATTACH '{escaped}' AS log (READ_ONLY)")
        conn.execute("USE log")
        conn.execute("SET enable_external_access = false")
        yield conn
    finally:
        conn.close()


def sql_supported(log_path: str | None) -> bool:
    return bool(log_path) and os.path.splitext(log_path)[1].lower() == ".duckdb"


def _run_with_timeout(conn, statement: str):
    timer = threading.Timer(SQL_RULE_TIMEOUT_S, conn.interrupt)
    timer.start()
    try:
        return conn.execute(statement).pl()
    except duckdb.InterruptException:
        raise FilterRuleError(
            f"the SQL filter took longer than {int(SQL_RULE_TIMEOUT_S)} s"
        ) from None
    finally:
        timer.cancel()


def evaluate_sql_rule(log_path: str | None, kind: str, clause: str):
    """The ids (one-column Polars frame) of the ``kind`` rows ``clause`` selects.

    Raises ``FilterRuleError`` for a clause that is not a single condition,
    that fails, or that runs too long, and for logs that have no DuckDB file
    to sandbox (a log that was never converted).
    """
    if not sql_supported(log_path):
        raise FilterRuleError(
            "SQL filters are only available for converted (.duckdb) event logs"
        )
    try:
        stat = os.stat(log_path)
    except OSError as exc:
        raise FilterRuleError(f"the event log file cannot be read: {exc}") from None
    # The file's mtime and size identify its version: rewriting the log (e.g.
    # storing process executions) changes them, so stale ids are never used.
    key = (log_path, stat.st_mtime_ns, stat.st_size, kind, clause)
    with _cache_lock:
        cached = _cache.get(key)
        if cached is not None:
            _cache.move_to_end(key)
            return cached

    statement = sql_rule_statement(kind, clause, schema="log.main")
    with sandboxed_connection(log_path) as conn:
        check_single_select(conn, statement)
        try:
            frame = _run_with_timeout(conn, statement)
        except duckdb.Error as exc:
            raise FilterRuleError(f"the {kind} clause failed: {exc}") from None

    with _cache_lock:
        _cache[key] = frame
        _cache.move_to_end(key)
        while len(_cache) > SQL_RULE_CACHE_SIZE:
            _cache.popitem(last=False)
    return frame


def sql_rule_resolver(log_path: str | None):
    """A ``totem_lib`` ``SqlResolver`` that evaluates rules in the sandbox."""

    def resolve(kind: str, clause: str):
        return evaluate_sql_rule(log_path, kind, clause)

    return resolve


def clear_sql_rule_cache() -> None:
    with _cache_lock:
        _cache.clear()
