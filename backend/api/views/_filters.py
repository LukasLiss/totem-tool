"""Query-parameter parsing and filtered-count SQL helpers.

Pure functions shared by the event-log endpoints; the only state is the
``db`` handle passed in.
"""

import json
import logging
import math
import re

from rest_framework import status
from rest_framework.exceptions import APIException

from totem_lib.ocel import FilterRuleError, is_advanced_rule, normalize_rule

logger = logging.getLogger(__name__)

_HEX64 = re.compile(r"^[0-9a-f]{64}$")

# Every key `_parse_filter_params` may produce. `rules` holds the advanced
# filter rules (attribute, relation, lifespan, variant, SQL, …) as a list of
# normalized `{"type", "params"}` dicts; see totem_lib.ocel.filter_rules.
# `object_rules` holds the object conditions (see `_normalize_object_rule`).
FILTER_KEYS = ("after", "before", "activities", "object_types", "rules", "object_rules")

OBJECT_RULE_KINDS = ("duration", "event_count", "activity", "endpoints", "follows")
_MAX_OBJECT_RULES = 20


class UnknownFilterRuleRef(APIException):
    """A ``filter_rules_ref`` that names no rule set of the requesting user.

    Ignoring it would show the unfiltered log as if it were filtered, so the
    request fails with 400 and ``code: "unknown_filter_ref"``; the frontend
    then registers its rules again and retries once (see
    frontend/src/lib/filterRuleRefs.ts). It is raised by
    ``_parse_filter_params``, so views call that outside their catch-all
    ``try`` blocks and let DRF turn the exception into the response.
    """

    status_code = status.HTTP_400_BAD_REQUEST
    default_code = "unknown_filter_ref"

    def __init__(self):
        super().__init__(detail={
            "code": self.default_code,
            "error": "Unknown filter reference. Register the filter rules again.",
        })


def _has_filter(fp) -> bool:
    """Whether the parsed filter params restrict the log at all."""
    return any(k in fp for k in FILTER_KEYS)


def _parse_filter_rules(raw):
    """The advanced rules of a ``?filter_rules=`` JSON list, normalized.

    The frontend only sends rules its dialogs validated, so a malformed one
    means version skew or tampering. It is dropped (and logged) rather than
    failing every endpoint that honours the filter; ``apply_filters`` is the
    place that reports bad rules to the user.
    """
    try:
        data = json.loads(raw)
    except (TypeError, ValueError):
        logger.warning("Ignoring unparsable filter_rules parameter")
        return []
    if not isinstance(data, list):
        return []
    rules = []
    for item in data:
        if isinstance(item, dict) and item.get("enabled") is False:
            continue
        try:
            rules.append(normalize_rule(item))
        except FilterRuleError as exc:
            logger.warning("Ignoring invalid filter rule: %s", exc)
    return rules


def _should_use_cache(request) -> bool:
    """Check if the request should use cache (default: True).

    Pass ``?bypass_cache=1`` or ``?bypass_cache=true`` to skip reading
    from the cache.  Results are **always stored** even on bypass so
    the next normal request benefits.
    """
    val = request.query_params.get("bypass_cache", "").lower()
    return val not in ("1", "true", "yes")


def _optional_int(value):
    if value in (None, ""):
        return None
    return int(value)


def _effective_object_types(selected, global_types):
    """
    The object types a discovery should see.

    ``selected`` is the component's own object-type selection, ``global_types``
    the applied global filter's. The component only ever shows types inside
    the global filter, so the result is the intersection; when that is empty
    (the component still remembers types the filter removed) the global filter
    wins, which is what the read endpoints end up doing as well.
    """
    selected = sorted({t for t in (selected or []) if t}) or None
    global_types = sorted({t for t in (global_types or []) if t}) or None
    if selected and global_types:
        return sorted(set(selected) & set(global_types)) or global_types
    return selected or global_types


def _parse_filter_params(request):
    result = {}
    raw_ot = request.query_params.get("object_types", "")
    if raw_ot:
        result["object_types"] = [t.strip() for t in raw_ot.split(",") if t.strip()]
    raw_act = request.query_params.get("activities", "")
    if raw_act:
        result["activities"] = [a.strip() for a in raw_act.split(",") if a.strip()]
    raw_after = request.query_params.get("after")
    if raw_after:
        try:
            result["after"] = int(raw_after)
        except (ValueError, TypeError):
            pass
    raw_before = request.query_params.get("before")
    if raw_before:
        try:
            result["before"] = int(raw_before)
        except (ValueError, TypeError):
            pass
    rules = []
    raw_rules = request.query_params.get("filter_rules")
    if raw_rules:
        rules.extend(_parse_filter_rules(raw_rules))
    raw_ref = request.query_params.get("filter_rules_ref")
    if raw_ref:
        rules.extend(_referenced_filter_rules(request, raw_ref))
    if rules:
        result["rules"] = rules
    object_rules = _parse_object_rules(request.query_params.get("object_rules"))
    if object_rules:
        result["object_rules"] = object_rules
    return result


def _referenced_filter_rules(request, key):
    """The rules registered under ``key`` by this user (see ``filter_rule_sets``).

    A large filter is sent by reference because its rules would not fit into
    a request line. A key this user never registered (another user's, one
    deleted with the user's data, garbage) raises ``UnknownFilterRuleRef``:
    dropping it would return unfiltered data as if it were filtered.
    """
    from ..models import FilterRuleSet

    user = getattr(request, "user", None)
    if user is None or not user.is_authenticated or not _HEX64.match(key):
        raise UnknownFilterRuleRef()
    stored = (
        FilterRuleSet.objects.filter(user=user, key=key).values_list("rules", flat=True).first()
    )
    if stored is None:
        logger.info("Unknown filter_rules_ref %s", key[:12])
        raise UnknownFilterRuleRef()
    # Stored rules were normalized on registration; normalizing again keeps
    # rows written by an older build in today's canonical form.
    return _parse_filter_rules(json.dumps(stored))


def _parse_object_rules(raw) -> list[dict]:
    """Decode the JSON ``object_rules`` param; unusable conditions are dropped."""
    if not raw:
        return []
    try:
        decoded = json.loads(raw) if isinstance(raw, str) else raw
    except ValueError:
        return []
    if not isinstance(decoded, list):
        return []
    rules = (_normalize_object_rule(r) for r in decoded[:_MAX_OBJECT_RULES])
    return [r for r in rules if r is not None]


def _str_list(value) -> list[str]:
    if not isinstance(value, list):
        return []
    return sorted({v for v in value if isinstance(v, str) and v})


def _bound(value, integer: bool):
    if value is None or value == "":
        return None
    if isinstance(value, bool):
        raise ValueError("not a number")
    number = float(value)
    if not math.isfinite(number) or number < 0:
        raise ValueError("bound must be a finite, non-negative number")
    return int(number) if integer else number


def _normalize_object_rule(raw) -> dict | None:
    """Canonical form of one object-level condition, or None when unusable.

    The canonical form doubles as part of cache keys, so its keys are always
    built in the same order and its lists are sorted.
    """
    if not isinstance(raw, dict):
        return None
    kind = raw.get("kind")
    object_type = raw.get("object_type")
    if kind not in OBJECT_RULE_KINDS or not isinstance(object_type, str) or not object_type:
        return None
    rule = {"kind": kind, "object_type": object_type}
    try:
        if kind in ("duration", "event_count"):
            integer = kind == "event_count"
            lo, hi = _bound(raw.get("min"), integer), _bound(raw.get("max"), integer)
            if lo is None and hi is None:
                return None
            rule["min"], rule["max"] = lo, hi
        elif kind == "activity":
            mode, activities = raw.get("mode"), _str_list(raw.get("activities"))
            if mode not in ("any", "all", "none") or not activities:
                return None
            rule["mode"], rule["activities"] = mode, activities
        elif kind == "endpoints":
            start, end = _str_list(raw.get("start")), _str_list(raw.get("end"))
            if not start and not end:
                return None
            rule["start"], rule["end"] = start, end
        else:  # follows
            source, target = raw.get("from"), raw.get("to")
            if not isinstance(source, str) or not source or not isinstance(target, str) or not target:
                return None
            rule["from"], rule["to"] = source, target
            rule["negate"] = bool(raw.get("negate", False))
    except (TypeError, ValueError):
        return None
    return rule


def _placeholders(values) -> str:
    return ",".join("?" for _ in values)


def _object_rule_passing_sql(rule: dict, schema: str) -> tuple[str, list]:
    """SELECT of the ids of ``rule['object_type']`` objects satisfying ``rule``.

    Judged on each object's complete history in the log (``schema`` tables,
    never the filter shadows), so e.g. a duration means the object's whole
    lifecycle, not the part left by a time-range filter. Events of one object
    are ordered by timestamp, ties broken by event id.
    """
    trace = (
        "(SELECT eo.obj_id, e.event_id, e.activity, e.timestamp_unix "
        f"FROM {schema}.event_object eo "
        f"JOIN {schema}.events e ON e.event_id = eo.event_id "
        f"JOIN {schema}.objects o ON o.obj_id = eo.obj_id "
        "WHERE o.obj_type = ?) tr"
    )
    params: list = [rule["object_type"]]
    kind = rule["kind"]

    if kind in ("duration", "event_count"):
        measure = (
            "MAX(timestamp_unix) - MIN(timestamp_unix)" if kind == "duration" else "COUNT(*)"
        )
        conditions = []
        if rule["min"] is not None:
            conditions.append(f"{measure} >= ?")
            params.append(rule["min"])
        if rule["max"] is not None:
            conditions.append(f"{measure} <= ?")
            params.append(rule["max"])
        return f"SELECT obj_id FROM {trace} GROUP BY obj_id HAVING {' AND '.join(conditions)}", params

    if kind == "activity":
        activities = rule["activities"]
        ph = _placeholders(activities)
        params.extend(activities)
        if rule["mode"] == "any":
            return f"SELECT DISTINCT obj_id FROM {trace} WHERE activity IN ({ph})", params
        if rule["mode"] == "all":
            params.append(len(activities))
            return (
                f"SELECT obj_id FROM {trace} GROUP BY obj_id "
                f"HAVING COUNT(DISTINCT activity) FILTER (WHERE activity IN ({ph})) = ?"
            ), params
        return (
            f"SELECT obj_id FROM {trace} GROUP BY obj_id "
            f"HAVING COUNT(*) FILTER (WHERE activity IN ({ph})) = 0"
        ), params

    if kind == "endpoints":
        ends = (
            "SELECT obj_id, "
            "arg_min(activity, (timestamp_unix, event_id)) AS first_act, "
            "arg_max(activity, (timestamp_unix, event_id)) AS last_act "
            f"FROM {trace} GROUP BY obj_id"
        )
        conditions = []
        if rule["start"]:
            conditions.append(f"first_act IN ({_placeholders(rule['start'])})")
            params.extend(rule["start"])
        if rule["end"]:
            conditions.append(f"last_act IN ({_placeholders(rule['end'])})")
            params.extend(rule["end"])
        return f"SELECT obj_id FROM ({ends}) ends WHERE {' AND '.join(conditions)}", params

    # follows: `from` directly followed by `to` somewhere in the object's trace.
    pairs = (
        "SELECT obj_id, activity, "
        "LEAD(activity) OVER (PARTITION BY obj_id ORDER BY timestamp_unix, event_id) AS next_act "
        f"FROM {trace}"
    )
    params.extend([rule["from"], rule["to"]])
    has_pair = f"SELECT DISTINCT obj_id FROM ({pairs}) p WHERE activity = ? AND next_act = ?"
    if not rule["negate"]:
        return has_pair, params
    # Negated: objects with a trace that lacks the pair. The trace appears
    # twice, so its object-type parameter does too, ahead of the pair's.
    return (
        f"SELECT DISTINCT obj_id FROM {trace} WHERE obj_id NOT IN ({has_pair})",
        [rule["object_type"], *params],
    )


def _excluded_objects_sql(rules: list[dict], schema: str = "main") -> tuple[str, list]:
    """SELECT of the ids of every object some object-level condition rejects.

    A condition only judges objects of its own type: those that fail it are
    excluded, objects of other types are left alone.
    """
    parts, params = [], []
    for rule in rules:
        passing, passing_params = _object_rule_passing_sql(rule, schema)
        parts.append(
            f"SELECT obj_id FROM {schema}.objects "
            f"WHERE obj_type = ? AND obj_id NOT IN ({passing})"
        )
        params.extend([rule["object_type"], *passing_params])
    return " UNION ".join(parts), params


def _sql_literal(value) -> str:
    if isinstance(value, bool):
        raise TypeError("unexpected bool parameter")
    if isinstance(value, (int, float)):
        return repr(value)
    return "'" + str(value).replace("'", "''") + "'"


def _inline_params(sql: str, params: list) -> str:
    """Substitute ``?`` placeholders with escaped literals, for SQL that
    cannot take bound parameters (views). Only for SQL built in this module,
    which contains no other question marks."""
    pieces = sql.split("?")
    if len(pieces) != len(params) + 1:
        raise ValueError("placeholder/parameter count mismatch")
    out = [pieces[0]]
    for value, piece in zip(params, pieces[1:]):
        out.append(_sql_literal(value))
        out.append(piece)
    return "".join(out)


def _event_filter_base(fp):
    """Build the FROM + WHERE clause for event queries with full filter support.

    When object_types is present, returns a JOIN-based clause (with e. aliases).
    Otherwise returns a plain events WHERE clause (no aliases).
    Returns (from_where_sql, params, uses_aliases) where uses_aliases indicates
    whether column references need the "e." prefix.
    """
    uses_join = "object_types" in fp
    conditions, params = [], []

    if uses_join:
        if "after" in fp:
            conditions.append("e.timestamp_unix >= ?")
            params.append(fp["after"])
        if "before" in fp:
            conditions.append("e.timestamp_unix <= ?")
            params.append(fp["before"])
        if "activities" in fp:
            placeholders = ",".join("?" for _ in fp["activities"])
            conditions.append(f"e.activity IN ({placeholders})")
            params.extend(fp["activities"])
        placeholders = ",".join("?" for _ in fp["object_types"])
        conditions.append(f"o.obj_type IN ({placeholders})")
        params.extend(fp["object_types"])
        where = f"WHERE {' AND '.join(conditions)}" if conditions else ""
        from_where = (
            f"FROM events e "
            f"JOIN event_object eo USING (event_id) "
            f"JOIN objects o ON o.obj_id = eo.obj_id "
            f"{where}"
        )
    else:
        if "after" in fp:
            conditions.append("timestamp_unix >= ?")
            params.append(fp["after"])
        if "before" in fp:
            conditions.append("timestamp_unix <= ?")
            params.append(fp["before"])
        if "activities" in fp:
            placeholders = ",".join("?" for _ in fp["activities"])
            conditions.append(f"activity IN ({placeholders})")
            params.extend(fp["activities"])
        where = f"WHERE {' AND '.join(conditions)}" if conditions else ""
        from_where = f"FROM events {where}"

    return from_where, params, uses_join


def _fp_from_filter_rules(filters) -> dict:
    """The parsed-filter dict for a list of FilterRule dicts, mirroring how the
    frontend turns its rules into query params (``buildFilterParams``).

    Advanced rules must already be valid (``apply_filters`` checks them first);
    a broken one raises ``FilterRuleError``.
    """
    fp: dict = {}
    advanced = []
    for rule in filters or []:
        if not isinstance(rule, dict) or not rule.get("enabled", True):
            continue
        params = rule.get("params") or {}
        kind = rule.get("type")
        if kind == "time_range":
            for key in ("after", "before"):
                if params.get(key) is not None:
                    fp[key] = int(params[key])
        elif kind in ("object_types", "activity"):
            include = _str_list(params.get("include"))
            if include:
                fp["object_types" if kind == "object_types" else "activities"] = include
        elif kind == "object_rules":
            rules = _parse_object_rules(params.get("rules"))
            if rules:
                fp["object_rules"] = rules
        elif is_advanced_rule(kind):
            advanced.append(normalize_rule({"type": kind, "params": params}))
    if advanced:
        fp["rules"] = advanced
    return fp


def _shadow_filter_stats(db, fp) -> dict:
    """Before/after event and object counts of the log under ``fp``, counted in
    the same filter shadow the analyses read."""
    from ._ocel_db import _filter_shadow

    n_events, n_objects = db.conn.execute(
        "SELECT (SELECT COUNT(*) FROM main.events), (SELECT COUNT(*) FROM main.objects)"
    ).fetchone()
    with _filter_shadow(db, fp):
        events_after, objects_after = db.conn.execute(
            "SELECT (SELECT COUNT(*) FROM events), (SELECT COUNT(*) FROM objects)"
        ).fetchone()
    return {
        "event_count_before": n_events,
        "event_count_after": events_after,
        "event_percentage": events_after / n_events if n_events else 0.0,
        "object_count_before": n_objects,
        "object_count_after": objects_after,
        "object_percentage": objects_after / n_objects if n_objects else 0.0,
    }


def _filtered_event_counts(fp, db):
    """Return (num_events, num_unique_activities) respecting all active filters."""
    from_where, params, uses_join = _event_filter_base(fp)
    if uses_join:
        n_events = db.conn.execute(f"SELECT COUNT(DISTINCT e.event_id) {from_where}", params).fetchone()[0]
        n_acts   = db.conn.execute(f"SELECT COUNT(DISTINCT e.activity) {from_where}", params).fetchone()[0]
    else:
        n_events = db.conn.execute(f"SELECT COUNT(*) {from_where}", params).fetchone()[0]
        n_acts   = db.conn.execute(f"SELECT COUNT(DISTINCT activity) {from_where}", params).fetchone()[0]
    return n_events, n_acts


def _filtered_timestamp_range(fp, db):
    """Return (earliest_timestamp, newest_timestamp) respecting all active filters."""
    from_where, params, uses_join = _event_filter_base(fp)
    if uses_join:
        ts_sql = f"SELECT MIN(e.timestamp_unix), MAX(e.timestamp_unix) {from_where}"
    else:
        ts_sql = f"SELECT MIN(timestamp_unix), MAX(timestamp_unix) {from_where}"
    row = db.conn.execute(ts_sql, params).fetchone()
    return row if row else (None, None)


def _filtered_object_counts(fp, db):
    """Return (num_objects, num_object_types) respecting all active filters.

    When event-level filters (time range, activity) are present, counts only
    objects that participated in at least one matching event via the
    event_object join table.  Object-type filters narrow by obj_type in both
    cases.
    """
    has_event_filter = "after" in fp or "before" in fp or "activities" in fp
    has_type_filter = "object_types" in fp

    if not has_event_filter and not has_type_filter:
        n_obj = db.conn.execute("SELECT COUNT(*) FROM objects").fetchone()[0]
        n_types = db.conn.execute("SELECT COUNT(DISTINCT obj_type) FROM objects").fetchone()[0]
        return n_obj, n_types

    conditions, params = [], []
    if "after" in fp:
        conditions.append("e.timestamp_unix >= ?")
        params.append(fp["after"])
    if "before" in fp:
        conditions.append("e.timestamp_unix <= ?")
        params.append(fp["before"])
    if "activities" in fp:
        placeholders = ",".join("?" for _ in fp["activities"])
        conditions.append(f"e.activity IN ({placeholders})")
        params.extend(fp["activities"])
    if "object_types" in fp:
        placeholders = ",".join("?" for _ in fp["object_types"])
        conditions.append(f"o.obj_type IN ({placeholders})")
        params.extend(fp["object_types"])

    where = f"WHERE {' AND '.join(conditions)}" if conditions else ""
    base = (
        f"FROM event_object eo "
        f"JOIN events e USING (event_id) "
        f"JOIN objects o ON o.obj_id = eo.obj_id "
        f"{where}"
    )
    n_obj = db.conn.execute(f"SELECT COUNT(DISTINCT eo.obj_id) {base}", params).fetchone()[0]
    n_types = db.conn.execute(f"SELECT COUNT(DISTINCT o.obj_type) {base}", params).fetchone()[0]
    return n_obj, n_types
