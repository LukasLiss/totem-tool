"""
Advanced filter rules for Object-Centric Event Logs.

The basic rules of a filter stack (``time_range``, ``object_types``,
``activity``) each narrow one column. The rules here look further: at
attribute values, object-to-object relations, an object's first or last
event, its lifespan, stored variants, or a free SQL ``WHERE`` clause.

Every rule is turned into SQL *conditions* on one row of ``objects`` (object
rules) or of ``events`` (event rules). The callers combine them with their own
predicates and run the cascade they always run (events without a surviving
object go, objects without a surviving event go), so a new rule needs no
special case anywhere else.

Rules are evaluated on the *unfiltered* log, independently of each other:
"keep orders whose first event is *place order*" looks at each order's whole
history, not just at the events another rule left. That keeps the result
independent of the order the rules are listed in.

Object rules are scoped: with ``object_type`` set they only decide about
objects of that type, every other object passes. ``object_type: null`` makes
the rule apply to every object.

Rule types and their ``params``
-------------------------------
object_attribute:
    object_type  -- str | null
    attribute    -- str, a column of ``objects``
    values       -- list[str]           (keep these values) *or*
    min / max    -- number | null       (numeric range, inclusive)
    keep_missing -- bool, also keep objects without a value (default false)

object_relation (O2O):
    object_type  -- str | null
    qualifier    -- str | null, the relation qualifier (null = any)
    related_type -- str | null, type of the object on the other end (null = any)
    direction    -- "out" (object is the source) | "in" | "any" (default)
    mode         -- "with" (keep objects with such a relation, default) | "without"

start_end_activity:
    object_type  -- str | null
    position     -- "first" | "last"
    include      -- list[str], activities the first/last event may have

object_lifespan:
    object_type  -- str | null
    min_seconds / max_seconds -- number | null, last minus first event time

event_attribute:
    attribute    -- str, a column of ``events``
    values / min / max / keep_missing -- as for object_attribute

variant:
    column       -- str, an ``events`` column holding variant ids (as stored
                    by the variants explorer)
    count_column -- str | null, the column holding the process-execution id;
                    a variant's frequency is its number of executions. Null
                    counts events instead.
    mode         -- "top" | "bottom" | "include"
    percent      -- number in (0, 100], share of the variants to keep (top/bottom)
    include      -- list[str], the variant ids to keep (include)

sql:
    objects      -- str | null, a ``WHERE`` clause over ``objects``
    events       -- str | null, a ``WHERE`` clause over ``events``

    The clauses are user SQL. :func:`build_rule_conditions` inlines them,
    which is only safe for a trusted caller; a server should evaluate them in
    a sandbox and hand the matching ids over with :func:`materialize_sql_rules`.
"""

from __future__ import annotations

import math
from dataclasses import dataclass, field
from typing import Any, Callable, Iterable

OBJECT_RULE_TYPES = (
    "object_attribute",
    "object_relation",
    "start_end_activity",
    "object_lifespan",
)
EVENT_RULE_TYPES = ("event_attribute", "variant")
ADVANCED_RULE_TYPES = OBJECT_RULE_TYPES + EVENT_RULE_TYPES + ("sql",)

FIXED_OBJECT_COLUMNS = ("obj_id", "obj_type")
FIXED_EVENT_COLUMNS = ("event_id", "activity", "timestamp_unix")

# Bounds on what a rule may carry. A rule travels in a query string, so these
# mostly guard against accidents rather than set a policy.
MAX_NAME_LENGTH = 256
MAX_LIST_LENGTH = 100_000  # the byte budget of a stored filter is the real limit
MAX_SQL_LENGTH = 10_000


class FilterRuleError(ValueError):
    """A rule that cannot be applied, with a message fit for the user."""


def is_advanced_rule(rule_type: object) -> bool:
    return rule_type in ADVANCED_RULE_TYPES


# ---------------------------------------------------------------------------
# Validation
# ---------------------------------------------------------------------------

def _name(value: object, what: str, *, optional: bool = False) -> str | None:
    if value is None or (optional and value == ""):
        if optional:
            return None
        raise FilterRuleError(f"{what} is required")
    if not isinstance(value, str) or not value.strip():
        raise FilterRuleError(f"{what} must be a non-empty string")
    if len(value) > MAX_NAME_LENGTH:
        raise FilterRuleError(f"{what} is too long")
    return value


def _str_list(value: object, what: str) -> list[str]:
    if not isinstance(value, list):
        raise FilterRuleError(f"{what} must be a list")
    if len(value) > MAX_LIST_LENGTH:
        raise FilterRuleError(f"{what} has more than {MAX_LIST_LENGTH} entries")
    out = []
    for item in value:
        if isinstance(item, bool) or not isinstance(item, (str, int, float)):
            raise FilterRuleError(f"{what} may only contain strings")
        out.append(str(item))
    # Order and duplicates carry no meaning; a canonical form keeps cache
    # keys stable.
    return sorted(set(out))


def _number(value: object, what: str) -> float | None:
    if value is None or value == "":
        return None
    if isinstance(value, bool):
        raise FilterRuleError(f"{what} must be a number")
    try:
        number = float(value)
    except (TypeError, ValueError):
        raise FilterRuleError(f"{what} must be a number") from None
    if not math.isfinite(number):
        raise FilterRuleError(f"{what} must be a finite number")
    return int(number) if number.is_integer() else number


def _choice(value: object, what: str, choices: tuple[str, ...], default: str | None = None) -> str:
    if value is None and default is not None:
        return default
    if value not in choices:
        raise FilterRuleError(f"{what} must be one of {', '.join(choices)}")
    return value  # type: ignore[return-value]


def _bool(value: object) -> bool:
    return bool(value) if isinstance(value, (bool, int)) else False


def _value_condition_params(params: dict) -> dict:
    """The value test shared by the attribute rules: a list or a range."""
    has_values = params.get("values") is not None
    lo = _number(params.get("min"), "min")
    hi = _number(params.get("max"), "max")
    if has_values and (lo is not None or hi is not None):
        raise FilterRuleError("give either values or a min/max range, not both")
    out: dict[str, Any] = {"keep_missing": _bool(params.get("keep_missing"))}
    if has_values:
        out["values"] = _str_list(params["values"], "values")
        return out
    if lo is None and hi is None:
        raise FilterRuleError("choose values or a min/max range")
    if lo is not None and hi is not None and lo > hi:
        raise FilterRuleError("min must not be larger than max")
    out["min"] = lo
    out["max"] = hi
    return out


def normalize_rule(rule: object) -> dict:
    """Validate one advanced rule and return ``{"type", "params"}`` in canonical form.

    Raises :class:`FilterRuleError` with a readable message for anything that
    cannot be applied. Only the shape is checked here; whether an attribute
    or column exists depends on the log and is checked when conditions are
    built.
    """
    if not isinstance(rule, dict):
        raise FilterRuleError("a filter rule must be an object")
    rule_type = rule.get("type")
    if not is_advanced_rule(rule_type):
        raise FilterRuleError(f"unknown filter type {rule_type!r}")
    params = rule.get("params")
    if params is None:
        params = {}
    if not isinstance(params, dict):
        raise FilterRuleError("params must be an object")

    if rule_type == "object_attribute":
        out = {
            "object_type": _name(params.get("object_type"), "object type", optional=True),
            "attribute": _name(params.get("attribute"), "attribute"),
            **_value_condition_params(params),
        }
    elif rule_type == "event_attribute":
        out = {
            "attribute": _name(params.get("attribute"), "attribute"),
            **_value_condition_params(params),
        }
    elif rule_type == "object_relation":
        out = {
            "object_type": _name(params.get("object_type"), "object type", optional=True),
            "qualifier": _name(params.get("qualifier"), "qualifier", optional=True),
            "related_type": _name(params.get("related_type"), "related type", optional=True),
            "direction": _choice(params.get("direction"), "direction", ("out", "in", "any"), "any"),
            "mode": _choice(params.get("mode"), "mode", ("with", "without"), "with"),
        }
    elif rule_type == "start_end_activity":
        out = {
            "object_type": _name(params.get("object_type"), "object type", optional=True),
            "position": _choice(params.get("position"), "position", ("first", "last"), "first"),
            "include": _str_list(params.get("include", []), "activities"),
        }
    elif rule_type == "object_lifespan":
        lo = _number(params.get("min_seconds"), "minimum lifespan")
        hi = _number(params.get("max_seconds"), "maximum lifespan")
        if lo is None and hi is None:
            raise FilterRuleError("give a minimum or a maximum lifespan")
        if lo is not None and hi is not None and lo > hi:
            raise FilterRuleError("the minimum lifespan must not exceed the maximum")
        out = {
            "object_type": _name(params.get("object_type"), "object type", optional=True),
            "min_seconds": lo,
            "max_seconds": hi,
        }
    elif rule_type == "variant":
        column = _name(params.get("column"), "variant column")
        count_column = _name(params.get("count_column"), "execution column", optional=True)
        if count_column == column:
            raise FilterRuleError("the execution column must differ from the variant column")
        mode = _choice(params.get("mode"), "mode", ("top", "bottom", "include"), "top")
        out = {"column": column, "count_column": count_column, "mode": mode}
        if mode == "include":
            out["include"] = _str_list(params.get("include", []), "variants")
        else:
            percent = _number(params.get("percent"), "percent")
            if percent is None or not (0 < percent <= 100):
                raise FilterRuleError("percent must be greater than 0 and at most 100")
            out["percent"] = percent
    else:  # sql
        clauses = {}
        for kind in ("objects", "events"):
            clause = params.get(kind)
            if clause is None or (isinstance(clause, str) and not clause.strip()):
                clauses[kind] = None
                continue
            if not isinstance(clause, str):
                raise FilterRuleError(f"the {kind} clause must be text")
            if len(clause) > MAX_SQL_LENGTH:
                raise FilterRuleError(f"the {kind} clause is longer than {MAX_SQL_LENGTH} characters")
            clauses[kind] = clause.strip()
        if clauses["objects"] is None and clauses["events"] is None:
            raise FilterRuleError("enter a WHERE clause for objects, events or both")
        out = clauses

    return {"type": rule_type, "params": out}


# ---------------------------------------------------------------------------
# SQL conditions
# ---------------------------------------------------------------------------

def quote_identifier(name: str) -> str:
    return '"' + name.replace('"', '""') + '"'


@dataclass
class TableColumns:
    """The attribute columns of a log, used to check the names rules refer to."""

    objects: frozenset[str] = frozenset()
    events: frozenset[str] = frozenset()


def describe_columns(conn, schema: str = "main") -> TableColumns:
    """The non-fixed columns of ``objects`` and ``events`` in ``schema``."""

    def cols(table: str, fixed: tuple[str, ...]) -> frozenset[str]:
        rows = conn.execute(f"DESCRIBE {schema}.{table}").fetchall()
        return frozenset(r[0] for r in rows if r[0] not in fixed)

    return TableColumns(
        objects=cols("objects", FIXED_OBJECT_COLUMNS),
        events=cols("events", FIXED_EVENT_COLUMNS),
    )


@dataclass
class Condition:
    """One SQL boolean expression with its positional ``?`` parameters."""

    sql: str
    params: list = field(default_factory=list)


@dataclass
class RuleConditions:
    """Conditions on one ``objects`` row and on one ``events`` row."""

    objects: list[Condition] = field(default_factory=list)
    events: list[Condition] = field(default_factory=list)

    @property
    def empty(self) -> bool:
        return not self.objects and not self.events

    def object_sql(self) -> tuple[str, list]:
        return _join(self.objects)

    def event_sql(self) -> tuple[str, list]:
        return _join(self.events)


def _join(conditions: Iterable[Condition]) -> tuple[str, list]:
    sql, params = [], []
    for cond in conditions:
        sql.append(f"({cond.sql})")
        params.extend(cond.params)
    return " AND ".join(sql), params


def _scoped(alias: str, object_type: str | None, cond: Condition) -> Condition:
    """Apply ``cond`` to objects of ``object_type`` only (all objects when None)."""
    if object_type is None:
        return cond
    return Condition(f"{alias}.obj_type <> ? OR ({cond.sql})", [object_type, *cond.params])


def _value_condition(column_sql: str, params: dict) -> Condition:
    if "values" in params:
        values = params["values"]
        cond = Condition(f"{column_sql} = ANY(?)", [values]) if values else Condition("FALSE")
    else:
        number = f"TRY_CAST({column_sql} AS DOUBLE)"
        parts, args = [], []
        if params.get("min") is not None:
            parts.append(f"{number} >= ?")
            args.append(params["min"])
        if params.get("max") is not None:
            parts.append(f"{number} <= ?")
            args.append(params["max"])
        cond = Condition(" AND ".join(parts), args)
    if params.get("keep_missing"):
        cond = Condition(f"({cond.sql}) OR {column_sql} IS NULL", cond.params)
    return cond


def _check_column(name: str, available: frozenset[str], what: str) -> str:
    if name not in available:
        raise FilterRuleError(f"the log has no {what} {name!r}")
    return quote_identifier(name)


def _typed_event_object(schema: str, object_type: str | None) -> tuple[str, list]:
    """``event_object`` joined to its events, restricted to one object type."""
    sql = (
        f"FROM {schema}.event_object eo "
        f"JOIN {schema}.events ev ON ev.event_id = eo.event_id"
    )
    if object_type is None:
        return sql, []
    return (
        sql + f" JOIN {schema}.objects ot ON ot.obj_id = eo.obj_id AND ot.obj_type = ?",
        [object_type],
    )


def _relation_subquery(schema: str, params: dict, side: str) -> Condition:
    """Ids of objects that are the ``side`` ("source"/"target") of a matching relation."""
    other = "target" if side == "source" else "source"
    sql = f"SELECT r.{side}_obj_id FROM {schema}.object_relations r"
    where, args = [], []
    if params["related_type"] is not None:
        sql += f" JOIN {schema}.objects t ON t.obj_id = r.{other}_obj_id"
        where.append("t.obj_type = ?")
        args.append(params["related_type"])
    if params["qualifier"] is not None:
        where.append("r.qualifier = ?")
        args.append(params["qualifier"])
    if where:
        sql += " WHERE " + " AND ".join(where)
    return Condition(sql, args)


SqlTables = dict[int, dict[str, str]]


def build_rule_conditions(
    rules: list[dict],
    columns: TableColumns,
    *,
    obj_alias: str = "o",
    ev_alias: str = "e",
    schema: str = "main",
    sql_tables: SqlTables | None = None,
) -> RuleConditions:
    """SQL conditions for normalized advanced ``rules``.

    ``obj_alias`` / ``ev_alias`` name the ``objects`` / ``events`` row the
    conditions are evaluated on, ``schema`` qualifies the tables the
    subqueries read (``"main"``, or ``"log.main"`` for an attached log), so a
    caller that shadows the tables with filtered copies still evaluates the
    rules on the whole log.

    ``sql_tables`` maps the index of a ``sql`` rule in ``rules`` to the temp
    tables (column ``id``) :func:`materialize_sql_rules` filled with its
    matches. Without an entry the rule's clause is inlined — only safe when
    the clause comes from a trusted caller.

    Raises :class:`FilterRuleError` when a rule names a column the log lacks.
    """
    out = RuleConditions()
    s = schema
    for index, rule in enumerate(rules):
        rule_type, p = rule["type"], rule["params"]

        if rule_type == "object_attribute":
            col = _check_column(p["attribute"], columns.objects, "object attribute")
            cond = _value_condition(f"{obj_alias}.{col}", p)
            out.objects.append(_scoped(obj_alias, p["object_type"], cond))

        elif rule_type == "event_attribute":
            col = _check_column(p["attribute"], columns.events, "event attribute")
            out.events.append(_value_condition(f"{ev_alias}.{col}", p))

        elif rule_type == "object_relation":
            parts = []
            if p["direction"] in ("out", "any"):
                parts.append(_relation_subquery(s, p, "source"))
            if p["direction"] in ("in", "any"):
                parts.append(_relation_subquery(s, p, "target"))
            sub = " UNION ".join(c.sql for c in parts)
            args = [a for c in parts for a in c.params]
            negate = "NOT " if p["mode"] == "without" else ""
            cond = Condition(f"{obj_alias}.obj_id {negate}IN ({sub})", args)
            out.objects.append(_scoped(obj_alias, p["object_type"], cond))

        elif rule_type == "start_end_activity":
            if not p["include"]:
                cond = Condition("FALSE")
            else:
                order = (
                    "ev.timestamp_unix, ev.event_id"
                    if p["position"] == "first"
                    else "ev.timestamp_unix DESC, ev.event_id DESC"
                )
                source, args = _typed_event_object(s, p["object_type"])
                cond = Condition(
                    f"{obj_alias}.obj_id IN (SELECT eo.obj_id {source} GROUP BY eo.obj_id "
                    f"HAVING first(ev.activity ORDER BY {order}) = ANY(?))",
                    [*args, p["include"]],
                )
            out.objects.append(_scoped(obj_alias, p["object_type"], cond))

        elif rule_type == "object_lifespan":
            source, args = _typed_event_object(s, p["object_type"])
            span = "max(ev.timestamp_unix) - min(ev.timestamp_unix)"
            having = []
            if p["min_seconds"] is not None:
                having.append(f"{span} >= ?")
                args.append(p["min_seconds"])
            if p["max_seconds"] is not None:
                having.append(f"{span} <= ?")
                args.append(p["max_seconds"])
            cond = Condition(
                f"{obj_alias}.obj_id IN (SELECT eo.obj_id {source} GROUP BY eo.obj_id "
                f"HAVING {' AND '.join(having)})",
                args,
            )
            out.objects.append(_scoped(obj_alias, p["object_type"], cond))

        elif rule_type == "variant":
            col = _check_column(p["column"], columns.events, "event column")
            if p["mode"] != "include":
                cond = variant_condition(ev_alias, col, p, columns, s)
            elif p["include"]:
                cond = Condition(f"{ev_alias}.{col} = ANY(?)", [p["include"]])
            else:
                cond = Condition("FALSE")
            out.events.append(cond)

        elif rule_type == "sql":
            tables = (sql_tables or {}).get(index, {})
            if p["objects"] is not None:
                if "objects" in tables:
                    sub = f"SELECT id FROM {tables['objects']}"
                else:
                    sub = f"SELECT obj_id FROM {s}.objects WHERE ({p['objects']}\n)"
                out.objects.append(Condition(f"{obj_alias}.obj_id IN ({sub})"))
            if p["events"] is not None:
                if "events" in tables:
                    sub = f"SELECT id FROM {tables['events']}"
                else:
                    sub = f"SELECT event_id FROM {s}.events WHERE ({p['events']}\n)"
                out.events.append(Condition(f"{ev_alias}.event_id IN ({sub})"))

        else:  # pragma: no cover - normalize_rule rejects unknown types
            raise FilterRuleError(f"unknown filter type {rule_type!r}")

    return out


def variant_frequencies_sql(column_sql: str, count_column_sql: str | None, schema: str) -> str:
    """``SELECT v, n`` — every variant id with its frequency."""
    freq = f"COUNT(DISTINCT {count_column_sql})" if count_column_sql else "COUNT(*)"
    return (
        f"SELECT {column_sql} AS v, {freq} AS n FROM {schema}.events "
        f"WHERE {column_sql} IS NOT NULL GROUP BY 1"
    )


def variant_condition(ev_alias: str, col: str, p: dict, columns: TableColumns, schema: str) -> Condition:
    """Keep the most (``top``) or least (``bottom``) frequent ``percent`` % of the variants.

    Variants are ranked by frequency, ties by id, and ``ceil(n * percent / 100)``
    of them are kept, so any percentage above zero keeps at least one.
    """
    count_col = (
        _check_column(p["count_column"], columns.events, "event column")
        if p["count_column"] is not None
        else None
    )
    direction = "DESC" if p["mode"] == "top" else "ASC"
    freq = variant_frequencies_sql(col, count_col, schema)
    ranked = (
        f"SELECT v FROM ({freq}) "
        f"QUALIFY row_number() OVER (ORDER BY n {direction}, v) "
        f"<= ceil(count(*) OVER () * ? / 100.0)"
    )
    return Condition(f"{ev_alias}.{col} IN ({ranked})", [p["percent"]])


# ---------------------------------------------------------------------------
# SQL rules evaluated elsewhere
# ---------------------------------------------------------------------------

SqlResolver = Callable[[str, str], Any]
"""``resolver(kind, clause)`` -> the matching ids as a one-column Polars frame.

``kind`` is ``"objects"`` or ``"events"``; the frame holds the ``obj_id`` /
``event_id`` values the clause selects."""


def materialize_sql_rules(
    conn,
    rules: list[dict],
    resolver: SqlResolver,
    prefix: str = "_flt_sql",
) -> tuple[SqlTables, list[str]]:
    """Run every ``sql`` rule through ``resolver`` and store the ids in temp tables.

    Returns ``(sql_tables, created)``: the mapping :func:`build_rule_conditions`
    takes and the temp tables made, which the caller drops when done.
    """
    tables: SqlTables = {}
    created: list[str] = []
    try:
        for index, rule in enumerate(rules):
            if rule["type"] != "sql":
                continue
            for kind in ("objects", "events"):
                clause = rule["params"].get(kind)
                if clause is None:
                    continue
                frame = resolver(kind, clause)
                name = f"{prefix}_{index}_{kind}"
                view = f"{name}_src"
                conn.register(view, frame)
                try:
                    first = quote_identifier(frame.columns[0])
                    conn.execute(
                        f"CREATE OR REPLACE TEMP TABLE {name} AS "
                        f"SELECT DISTINCT CAST({first} AS VARCHAR) AS id FROM {view}"
                    )
                finally:
                    conn.unregister(view)
                created.append(name)
                tables.setdefault(index, {})[kind] = name
    except Exception:
        drop_tables(conn, created)
        raise
    return tables, created


def drop_tables(conn, names: Iterable[str]) -> None:
    for name in names:
        try:
            conn.execute(f"DROP TABLE IF EXISTS temp.main.{name}")
        except Exception:
            pass


def sql_rule_statement(kind: str, clause: str, schema: str = "main") -> str:
    """The query a ``sql`` rule's clause runs as: matching ids of ``kind``."""
    if kind == "objects":
        return f"SELECT obj_id FROM {schema}.objects WHERE ({clause}\n)"
    return f"SELECT event_id FROM {schema}.events WHERE ({clause}\n)"


def check_single_select(conn, statement: str) -> None:
    """Raise :class:`FilterRuleError` unless ``statement`` is exactly one SELECT.

    A clause like ``1=1); DROP TABLE x; --`` would otherwise smuggle a second
    statement in behind the wrapper.
    """
    import duckdb

    try:
        statements = conn.extract_statements(statement)
    except duckdb.Error as exc:
        raise FilterRuleError(f"invalid SQL: {exc}") from None
    if len(statements) != 1 or statements[0].type != duckdb.StatementType.SELECT:
        raise FilterRuleError("the clause must be a single condition, not a separate statement")
