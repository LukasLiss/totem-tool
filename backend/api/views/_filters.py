"""Query-parameter parsing and filtered-count SQL helpers.

Pure functions shared by the event-log endpoints; the only state is the
``db`` handle passed in.
"""

import json
import logging
import re

from rest_framework import status
from rest_framework.exceptions import APIException

from totem_lib.ocel import FilterRuleError, normalize_rule

logger = logging.getLogger(__name__)

_HEX64 = re.compile(r"^[0-9a-f]{64}$")

# Every key `_parse_filter_params` may produce. `rules` holds the advanced
# filter rules (attribute, relation, lifespan, variant, SQL, …) as a list of
# normalized `{"type", "params"}` dicts; see totem_lib.ocel.filter_rules.
FILTER_KEYS = ("after", "before", "activities", "object_types", "rules")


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
