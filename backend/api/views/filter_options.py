"""What the advanced filter dialogs offer, and what a rule would keep.

Both actions live on ``EventLogViewSet`` (mixed in from here):

* ``GET /api/files/<pk>/filter_options/?kind=…`` -- the choices a dialog
  lists, always read off the *unfiltered* log (rules are evaluated on it):

  - ``kind=attributes&scope=objects|events[&object_type=]`` -- attribute
    columns with value counts and whether every value is numeric.
  - ``kind=values&scope=…&attribute=[&object_type=][&count_by=][&limit=]`` --
    the most frequent values of one attribute (``count_by`` counts distinct
    values of another events column instead of rows: executions per variant).
  - ``kind=relations`` -- O2O relations grouped by source type, qualifier
    and target type.
  - ``kind=lifespans[&object_type=]`` -- a histogram of object lifespans.
  - ``kind=endpoint_activities&position=first|last[&object_type=]`` -- how
    many objects start (end) with each activity.

* ``POST /api/files/<pk>/filter_rule_preview/`` with ``{"rule": {type, params}}``
  -- how many objects / events the rule on its own keeps. Doubles as the
  validation step of the dialogs: an invalid rule (bad params, unknown
  column, failing SQL) is a 400 with a readable ``error``.
"""

from __future__ import annotations

import math

from rest_framework import status
from rest_framework.decorators import action
from rest_framework.response import Response

from totem_lib.ocel import (
    FilterRuleError,
    build_rule_conditions,
    describe_columns,
    drop_tables,
    materialize_sql_rules,
    normalize_rule,
    quote_identifier,
)

from ..models import EventLog
from ._ocel_db import _with_ocel_db
from ._sql_filter import sql_rule_resolver

DEFAULT_VALUE_LIMIT = 500
MAX_VALUE_LIMIT = 5_000
LIFESPAN_BINS = 40


def _error(message: str, code=status.HTTP_400_BAD_REQUEST) -> Response:
    return Response({"error": message}, status=code)


def _attribute_stats(conn, table: str, columns: list[str], where: str, params: list) -> list[dict]:
    if not columns:
        return []
    aggregates = []
    for col in columns:
        q = quote_identifier(col)
        aggregates += [f"COUNT({q})", f"COUNT(DISTINCT {q})", f"COUNT(TRY_CAST({q} AS DOUBLE))"]
    row = conn.execute(
        f"SELECT {', '.join(aggregates)} FROM main.{table} {where}", params
    ).fetchone()
    out = []
    for i, col in enumerate(columns):
        non_null, distinct, numeric = row[3 * i: 3 * i + 3]
        out.append(
            {
                "name": col,
                "non_null_count": int(non_null),
                "distinct_count": int(distinct),
                "numeric": non_null > 0 and numeric == non_null,
            }
        )
    return out


def _scope(scope: str, object_type: str | None) -> tuple[str, str, list]:
    """(table, WHERE clause, params) for the rows a dialog looks at."""
    if scope == "objects":
        if object_type:
            return "objects", "WHERE obj_type = ?", [object_type]
        return "objects", "", []
    return "events", "", []


def attribute_options(conn, scope: str, object_type: str | None) -> dict:
    columns = describe_columns(conn)
    names = sorted(columns.objects if scope == "objects" else columns.events)
    table, where, params = _scope(scope, object_type)
    stats = _attribute_stats(conn, table, names, where, params)
    total = conn.execute(f"SELECT COUNT(*) FROM main.{table} {where}", params).fetchone()[0]
    if object_type:
        # Attributes of other types are all-NULL here and only clutter the list.
        stats = [s for s in stats if s["non_null_count"] > 0]
    return {"attributes": stats, "total": int(total)}


def value_options(conn, scope, attribute, object_type, count_by, limit) -> dict:
    columns = describe_columns(conn)
    available = columns.objects if scope == "objects" else columns.events
    if attribute not in available:
        raise FilterRuleError(f"the log has no {scope[:-1]} attribute {attribute!r}")
    if count_by is not None and (scope != "events" or count_by not in columns.events):
        raise FilterRuleError(f"the log has no event column {count_by!r}")
    table, where, params = _scope(scope, object_type)
    q = quote_identifier(attribute)
    freq = f"COUNT(DISTINCT {quote_identifier(count_by)})" if count_by else "COUNT(*)"
    not_null = f"{where} {'AND' if where else 'WHERE'} {q} IS NOT NULL"
    rows = conn.execute(
        f"SELECT {q} AS v, {freq} AS n FROM main.{table} {not_null} "
        f"GROUP BY 1 ORDER BY n DESC, v LIMIT ?",
        [*params, limit + 1],
    ).fetchall()
    total, non_null, distinct, numeric, lo, hi = conn.execute(
        f"SELECT COUNT(*), COUNT({q}), COUNT(DISTINCT {q}), COUNT(TRY_CAST({q} AS DOUBLE)), "
        f"MIN(TRY_CAST({q} AS DOUBLE)), MAX(TRY_CAST({q} AS DOUBLE)) FROM main.{table} {where}",
        params,
    ).fetchone()
    is_numeric = non_null > 0 and numeric == non_null
    return {
        "values": [{"name": str(v), "count": int(n)} for v, n in rows[:limit]],
        "truncated": len(rows) > limit,
        "total": int(total),
        "non_null_count": int(non_null),
        "null_count": int(total - non_null),
        "distinct_count": int(distinct),
        "numeric": is_numeric,
        "min": lo if is_numeric else None,
        "max": hi if is_numeric else None,
    }


def relation_options(conn) -> dict:
    rows = conn.execute(
        """
        SELECT s.obj_type, r.qualifier, t.obj_type, COUNT(*)
        FROM main.object_relations r
        JOIN main.objects s ON s.obj_id = r.source_obj_id
        JOIN main.objects t ON t.obj_id = r.target_obj_id
        GROUP BY 1, 2, 3
        ORDER BY 4 DESC, 1, 2, 3
        """
    ).fetchall()
    return {
        "relations": [
            {"source_type": s, "qualifier": q, "target_type": t, "count": int(n)}
            for s, q, t, n in rows
        ]
    }


def _object_spans_sql(object_type: str | None) -> tuple[str, list]:
    join, params = "", []
    if object_type:
        join = "JOIN main.objects ot ON ot.obj_id = eo.obj_id AND ot.obj_type = ?"
        params = [object_type]
    return (
        "SELECT max(ev.timestamp_unix) - min(ev.timestamp_unix) AS span "
        "FROM main.event_object eo JOIN main.events ev ON ev.event_id = eo.event_id "
        f"{join} GROUP BY eo.obj_id",
        params,
    )


def lifespan_options(conn, object_type: str | None) -> dict:
    spans_sql, params = _object_spans_sql(object_type)
    count, lo, hi = conn.execute(
        f"SELECT COUNT(*), MIN(span), MAX(span) FROM ({spans_sql})", params
    ).fetchone()
    if not count:
        return {"count": 0, "min": None, "max": None, "bins": []}
    lo, hi = int(lo), int(hi)
    if hi == lo:
        return {"count": int(count), "min": lo, "max": hi, "bins": [{"lo": lo, "hi": hi, "count": int(count)}]}
    width = math.ceil((hi - lo + 1) / LIFESPAN_BINS)
    rows = conn.execute(
        f"SELECT LEAST(CAST((span - ?) // ? AS BIGINT), ?) AS b, COUNT(*) "
        f"FROM ({spans_sql}) GROUP BY 1",
        [lo, width, LIFESPAN_BINS - 1, *params],
    ).fetchall()
    counts = dict(rows)
    n_bins = min(LIFESPAN_BINS, math.ceil((hi - lo + 1) / width))
    bins = [
        {"lo": lo + i * width, "hi": min(hi, lo + (i + 1) * width - 1), "count": int(counts.get(i, 0))}
        for i in range(n_bins)
    ]
    return {"count": int(count), "min": lo, "max": hi, "bins": bins}


def endpoint_activity_options(conn, object_type: str | None, position: str) -> dict:
    order = (
        "ev.timestamp_unix, ev.event_id"
        if position == "first"
        else "ev.timestamp_unix DESC, ev.event_id DESC"
    )
    join, params = "", []
    if object_type:
        join = "JOIN main.objects ot ON ot.obj_id = eo.obj_id AND ot.obj_type = ?"
        params = [object_type]
    rows = conn.execute(
        f"""
        SELECT activity, COUNT(*) AS n FROM (
            SELECT first(ev.activity ORDER BY {order}) AS activity
            FROM main.event_object eo
            JOIN main.events ev ON ev.event_id = eo.event_id
            {join}
            GROUP BY eo.obj_id
        ) GROUP BY 1 ORDER BY n DESC, activity
        """,
        params,
    ).fetchall()
    return {"activities": [{"name": a, "count": int(n)} for a, n in rows]}


def rule_preview(db, rule: dict) -> dict:
    """How many objects / events ``rule`` on its own keeps, on the whole log."""
    conn = db.conn
    sql_tables, created = {}, []
    if rule["type"] == "sql":
        resolver = sql_rule_resolver(getattr(db, "source_path", None))
        sql_tables, created = materialize_sql_rules(conn, [rule], resolver, prefix="_preview_sql")
    try:
        rc = build_rule_conditions([rule], describe_columns(conn), sql_tables=sql_tables)
        out: dict = {"objects": None, "events": None}
        if rc.objects:
            object_type = rule["params"].get("object_type")
            cond, params = rc.object_sql()
            where, scope_params = ("WHERE o.obj_type = ?", [object_type]) if object_type else ("", [])
            matched, total = conn.execute(
                f"SELECT COUNT(*) FILTER (WHERE {cond}), COUNT(*) FROM main.objects o {where}",
                [*params, *scope_params],
            ).fetchone()
            out["objects"] = {"matched": int(matched), "total": int(total), "object_type": object_type}
        if rc.events:
            cond, params = rc.event_sql()
            matched, total = conn.execute(
                f"SELECT COUNT(*) FILTER (WHERE {cond}), COUNT(*) FROM main.events e", params
            ).fetchone()
            out["events"] = {"matched": int(matched), "total": int(total)}
        return out
    finally:
        drop_tables(conn, created)


def _clean(value):
    value = (value or "").strip()
    return value or None


class FilterOptionsActionsMixin:
    """``filter_options`` and ``filter_rule_preview`` for ``EventLogViewSet``."""

    def _filter_log(self, pk):
        try:
            return self.get_queryset().get(pk=pk), None
        except EventLog.DoesNotExist:
            return None, _error("File not found", status.HTTP_404_NOT_FOUND)

    @action(detail=True, methods=["get"])
    def filter_options(self, request, pk=None):
        user_file, error = self._filter_log(pk)
        if error is not None:
            return error
        q = request.query_params
        kind = q.get("kind")
        scope = q.get("scope", "objects")
        object_type = _clean(q.get("object_type"))
        if scope not in ("objects", "events"):
            return _error("scope must be objects or events")
        if kind == "values" and not _clean(q.get("attribute")):
            return _error("attribute is required")
        position = q.get("position", "first")
        if kind == "endpoint_activities" and position not in ("first", "last"):
            return _error("position must be first or last")
        try:
            limit = int(q.get("limit", DEFAULT_VALUE_LIMIT))
        except (TypeError, ValueError):
            return _error("limit must be an integer")
        limit = max(1, min(limit, MAX_VALUE_LIMIT))

        handlers = {
            "attributes": lambda conn: attribute_options(conn, scope, object_type),
            "values": lambda conn: value_options(
                conn, scope, _clean(q.get("attribute")), object_type, _clean(q.get("count_by")), limit
            ),
            "relations": relation_options,
            "lifespans": lambda conn: lifespan_options(conn, object_type),
            "endpoint_activities": lambda conn: endpoint_activity_options(conn, object_type, position),
        }
        handler = handlers.get(kind)
        if handler is None:
            return _error(f"kind must be one of {', '.join(handlers)}")
        try:
            with _with_ocel_db(user_file) as db:
                result = handler(db.conn)
        except FilterRuleError as exc:
            return _error(str(exc))
        except Exception as exc:
            return _error(f"Failed to read filter options: {exc}", status.HTTP_500_INTERNAL_SERVER_ERROR)
        return Response(result, status=status.HTTP_200_OK)

    @action(detail=True, methods=["post"])
    def filter_rule_preview(self, request, pk=None):
        user_file, error = self._filter_log(pk)
        if error is not None:
            return error
        try:
            rule = normalize_rule(request.data.get("rule") if isinstance(request.data, dict) else None)
        except FilterRuleError as exc:
            return _error(str(exc))
        try:
            with _with_ocel_db(user_file) as db:
                result = rule_preview(db, rule)
        except FilterRuleError as exc:
            return _error(str(exc))
        except Exception as exc:
            # DuckDB errors from a rule are the rule's fault (e.g. a value
            # that is not a number for a range) rather than the server's.
            return _error(f"The filter cannot be applied: {exc}")
        return Response(result, status=status.HTTP_200_OK)
