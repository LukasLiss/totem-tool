"""
Computed variants stored next to their event columns.

Storing process executions writes an *execution id* and a *variant id* per
event (see :mod:`totem_lib.ocel.event_columns`). Those two columns are enough
to tell which events belong together, but not enough to redraw the variants:
events shared by several executions carry no id, and which objects define an
execution is not recorded. Rebuilding the variants from the columns would
therefore be lossy, and recomputing them means running the extraction and the
isomorphism grouping again -- which is exactly what a user who already stored
them wants to avoid.

So the explorer's result is kept as JSON in a small side table of the same
DuckDB file, keyed by the variant column::

    stored_variant_results(
        variant_column   VARCHAR PRIMARY KEY,
        execution_column VARCHAR,
        kind             VARCHAR,   -- e.g. "process_areas" / "custom"
        fingerprint      VARCHAR,   -- see column_fingerprint()
        created_at       TIMESTAMP, -- UTC
        metadata         VARCHAR,   -- JSON: settings the result was computed with
        payload          VARCHAR    -- JSON: the result as the explorer renders it
    )

A result is only *valid* while both columns still hold exactly the values
written together with it. The fingerprint is an order-independent hash over
``(event_id, execution id, variant id)``, so overwriting either column (by a
later run, the OCEL editor, ...) silently invalidates the stored variants
instead of serving variants for executions that no longer exist.

The side table is not part of the OCEL schema: exports and editor saves copy
only the OCEL tables, so derived logs simply start without stored variants.
"""

from __future__ import annotations

import json
from datetime import datetime, timezone
from typing import Any, Dict, List, Mapping, Optional

import duckdb

from ..ocel.event_columns import list_event_columns, validate_event_column_name

STORED_VARIANTS_TABLE = "stored_variant_results"

_CREATE_TABLE_SQL = f"""
CREATE TABLE IF NOT EXISTS {STORED_VARIANTS_TABLE} (
    variant_column   VARCHAR PRIMARY KEY,
    execution_column VARCHAR NOT NULL,
    kind             VARCHAR NOT NULL,
    fingerprint      VARCHAR NOT NULL,
    created_at       TIMESTAMP NOT NULL,
    metadata         VARCHAR NOT NULL,
    payload          VARCHAR NOT NULL
)
"""


def _quote(identifier: str) -> str:
    return '"' + identifier.replace('"', '""') + '"'


def _table_exists(conn: duckdb.DuckDBPyConnection) -> bool:
    return bool(
        conn.execute(
            "SELECT COUNT(*) FROM information_schema.tables "
            "WHERE table_schema = 'main' AND table_name = ?",
            [STORED_VARIANTS_TABLE],
        ).fetchone()[0]
    )


def column_fingerprint(
    conn: duckdb.DuckDBPyConnection, execution_column: str, variant_column: str
) -> Optional[str]:
    """
    Order-independent digest of the two columns' contents.

    ``None`` when either column does not exist (any more).
    """
    present = set(list_event_columns(conn))
    if execution_column not in present or variant_column not in present:
        return None
    ex, var = _quote(execution_column), _quote(variant_column)
    count, digest = conn.execute(
        f"""
        SELECT COUNT(*), COALESCE(BIT_XOR(HASH(event_id, {ex}, {var})), 0)
        FROM events
        WHERE {ex} IS NOT NULL OR {var} IS NOT NULL
        """
    ).fetchone()
    return f"{int(count)}:{int(digest):016x}"


def write_stored_variants(
    conn: duckdb.DuckDBPyConnection,
    *,
    execution_column: str,
    variant_column: str,
    kind: str,
    payload: Mapping[str, Any],
    metadata: Optional[Mapping[str, Any]] = None,
) -> None:
    """
    Remember ``payload`` as the variants of ``variant_column``.

    Call this *after* the two columns were written: the fingerprint taken now
    is what later reads compare against. Replaces an earlier result for the
    same variant column. ``conn`` must be a read-write connection.
    """
    validate_event_column_name(execution_column)
    validate_event_column_name(variant_column)
    fingerprint = column_fingerprint(conn, execution_column, variant_column)
    if fingerprint is None:
        raise ValueError(
            f"Columns {execution_column!r} / {variant_column!r} do not exist on the events table."
        )
    conn.execute(_CREATE_TABLE_SQL)
    conn.execute(
        f"INSERT OR REPLACE INTO {STORED_VARIANTS_TABLE} VALUES (?, ?, ?, ?, ?, ?, ?)",
        [
            variant_column,
            execution_column,
            kind,
            fingerprint,
            datetime.now(timezone.utc).replace(tzinfo=None),
            json.dumps(dict(metadata or {}), default=str),
            json.dumps(payload, default=str),
        ],
    )


def write_stored_variants_to_file(db_path: str, **kwargs: Any) -> None:
    """:func:`write_stored_variants` on a short-lived read-write connection."""
    conn = duckdb.connect(db_path)
    try:
        write_stored_variants(conn, **kwargs)
    finally:
        conn.close()


def _row_summary(conn, row) -> Dict[str, Any]:
    variant_column, execution_column, kind, fingerprint, created_at, metadata = row
    current = column_fingerprint(conn, execution_column, variant_column)
    return {
        "variant_column": variant_column,
        "execution_column": execution_column,
        "kind": kind,
        "created_at": created_at.replace(tzinfo=timezone.utc).isoformat(),
        "metadata": json.loads(metadata),
        "valid": current == fingerprint,
    }


def list_stored_variants(conn: duckdb.DuckDBPyConnection) -> List[Dict[str, Any]]:
    """
    Every stored result (without its payload), newest first.

    ``valid`` is ``False`` when the columns changed since the result was
    stored; such a result must not be shown as the log's variants.
    """
    if not _table_exists(conn):
        return []
    rows = conn.execute(
        f"""
        SELECT variant_column, execution_column, kind, fingerprint, created_at, metadata
        FROM {STORED_VARIANTS_TABLE}
        ORDER BY created_at DESC, variant_column
        """
    ).fetchall()
    return [_row_summary(conn, row) for row in rows]


def read_stored_variants(
    conn: duckdb.DuckDBPyConnection, variant_column: str
) -> Optional[Dict[str, Any]]:
    """
    The stored result for ``variant_column`` -- the summary of
    :func:`list_stored_variants` plus ``payload`` -- or ``None`` if there is
    none. The payload is returned even when ``valid`` is ``False`` so the
    caller decides; callers showing variants should refuse invalid ones.
    """
    if not _table_exists(conn):
        return None
    row = conn.execute(
        f"""
        SELECT variant_column, execution_column, kind, fingerprint, created_at, metadata, payload
        FROM {STORED_VARIANTS_TABLE}
        WHERE variant_column = ?
        """,
        [variant_column],
    ).fetchone()
    if row is None:
        return None
    summary = _row_summary(conn, row[:-1])
    summary["payload"] = json.loads(row[-1])
    return summary
