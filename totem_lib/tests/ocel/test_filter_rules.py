"""
Tests for the advanced filter rules (filter_rules.py) through apply_filter_stack.

The log is built by hand so every expected id set can be read off it:

    objects   type      price  status
    o1        order     10     open
    o2        order     200    closed
    o3        order     -      open
    i1        item      5      -
    i2        item      abc    -
    c1        customer  -      -

    events  activity      time  objects     resource  variant  execution
    e1      place order    100  o1 i1 c1    alice     V1       o1
    e2      pay            200  o1          bob       V1       o1
    e3      place order    150  o2 i2       alice     V2       o2
    e4      cancel        1150  o2          -         V2       o2
    e5      pay            300  o3          carol     V1       o3
    e6      ship           400  o3 i1       -         V1       o3

    relations: o1 -contains-> i1, o1 -placed by-> c1, o2 -contains-> i2
"""

from __future__ import annotations

import duckdb
import pytest

from totem_lib.ocel.filter_rules import (
    FilterRuleError,
    build_rule_conditions,
    check_single_select,
    describe_columns,
    normalize_rule,
    sql_rule_statement,
)
from totem_lib.ocel.filter_stack import apply_filter_stack
from totem_lib.ocel.ocel_duckdb import OcelDuckDB, create_ocel_schema


@pytest.fixture(scope="module")
def log() -> OcelDuckDB:
    conn = duckdb.connect(":memory:")
    event_cols = ["resource", "variant", "execution"]
    obj_cols = ["price", "status"]
    create_ocel_schema(conn, event_cols, obj_cols)
    conn.execute(
        """
        INSERT INTO objects VALUES
          ('o1', 'order', '10', 'open'),
          ('o2', 'order', '200', 'closed'),
          ('o3', 'order', NULL, 'open'),
          ('i1', 'item', '5', NULL),
          ('i2', 'item', 'abc', NULL),
          ('c1', 'customer', NULL, NULL)
        """
    )
    conn.execute(
        """
        INSERT INTO events VALUES
          ('e1', 'place order', 100, 'alice', 'V1', 'o1'),
          ('e2', 'pay', 200, 'bob', 'V1', 'o1'),
          ('e3', 'place order', 150, 'alice', 'V2', 'o2'),
          ('e4', 'cancel', 1150, NULL, 'V2', 'o2'),
          ('e5', 'pay', 300, 'carol', 'V1', 'o3'),
          ('e6', 'ship', 400, NULL, 'V1', 'o3')
        """
    )
    conn.execute(
        """
        INSERT INTO event_object VALUES
          ('e1', 'o1', NULL), ('e1', 'i1', NULL), ('e1', 'c1', NULL),
          ('e2', 'o1', NULL),
          ('e3', 'o2', NULL), ('e3', 'i2', NULL),
          ('e4', 'o2', NULL),
          ('e5', 'o3', NULL),
          ('e6', 'o3', NULL), ('e6', 'i1', NULL)
        """
    )
    conn.execute(
        """
        INSERT INTO object_relations VALUES
          ('o1', 'i1', 'contains'), ('o1', 'c1', 'placed by'), ('o2', 'i2', 'contains')
        """
    )
    return OcelDuckDB._from_prepared_connection(conn, event_cols, obj_cols)


def survivors(log: OcelDuckDB, *rules: dict, **kwargs) -> tuple[set[str], set[str]]:
    """(event ids, object ids) left by the rules, checked against the stats."""
    stack = {
        "filters": [
            {"id": f"r{i}", "type": r["type"], "enabled": True, "params": r["params"]}
            for i, r in enumerate(rules)
        ]
    }
    filtered, stats = apply_filter_stack(log, stack, **kwargs)
    events = {r[0] for r in filtered.conn.execute("SELECT event_id FROM events").fetchall()}
    objects = {r[0] for r in filtered.conn.execute("SELECT obj_id FROM objects").fetchall()}
    _, counted = apply_filter_stack(log, stack, stats_only=True, **kwargs)
    assert counted["event_count_after"] == stats["event_count_after"] == len(events)
    assert counted["object_count_after"] == stats["object_count_after"] == len(objects)
    return events, objects


def rule(type_: str, **params) -> dict:
    return {"type": type_, "params": params}


# -- object attributes --------------------------------------------------------


def test_object_attribute_range_only_touches_its_type(log):
    events, objects = survivors(
        log, rule("object_attribute", object_type="order", attribute="price", min=100)
    )
    assert objects == {"o2", "i1", "i2", "c1"}
    assert events == {"e1", "e3", "e4", "e6"}


def test_object_attribute_keep_missing(log):
    _, objects = survivors(
        log,
        rule("object_attribute", object_type="order", attribute="price", min=100, keep_missing=True),
    )
    assert objects == {"o2", "o3", "i1", "i2", "c1"}


def test_object_attribute_values_without_type_apply_to_all_objects(log):
    _, objects = survivors(log, rule("object_attribute", attribute="status", values=["open"]))
    assert objects == {"o1", "o3"}


def test_object_attribute_range_skips_non_numeric_values(log):
    _, objects = survivors(log, rule("object_attribute", object_type="item", attribute="price", max=10))
    assert objects >= {"i1"} and "i2" not in objects


# -- O2O relations ------------------------------------------------------------


def test_relation_with_and_without(log):
    _, with_items = survivors(
        log, rule("object_relation", object_type="order", qualifier="contains", direction="out")
    )
    assert {o for o in with_items if o.startswith("o")} == {"o1", "o2"}
    _, without = survivors(
        log,
        rule("object_relation", object_type="order", qualifier="contains", direction="out", mode="without"),
    )
    assert {o for o in without if o.startswith("o")} == {"o3"}


def test_relation_related_type_and_direction(log):
    # Items are the *target* of "contains": outgoing finds none, incoming all.
    _, out = survivors(log, rule("object_relation", object_type="item", direction="out"))
    assert not {"i1", "i2"} & out
    _, inc = survivors(log, rule("object_relation", object_type="item", direction="in", related_type="order"))
    assert {"i1", "i2"} <= inc
    _, customer = survivors(log, rule("object_relation", related_type="customer"))
    assert customer == {"o1"}


# -- first / last activity ----------------------------------------------------


def test_start_activity(log):
    _, objects = survivors(
        log, rule("start_end_activity", object_type="order", position="first", include=["place order"])
    )
    assert {o for o in objects if o.startswith("o")} == {"o1", "o2"}


def test_end_activity(log):
    _, objects = survivors(
        log, rule("start_end_activity", object_type="order", position="last", include=["cancel"])
    )
    assert {o for o in objects if o.startswith("o")} == {"o2"}


def test_start_activity_with_empty_include_removes_the_type(log):
    _, objects = survivors(log, rule("start_end_activity", object_type="order", include=[]))
    assert not {o for o in objects if o.startswith("o")}


# -- lifespan -----------------------------------------------------------------


def test_lifespan_min_and_max(log):
    _, long_lived = survivors(log, rule("object_lifespan", object_type="order", min_seconds=500))
    assert {o for o in long_lived if o.startswith("o")} == {"o2"}
    _, short = survivors(log, rule("object_lifespan", object_type="order", max_seconds=100))
    assert {o for o in short if o.startswith("o")} == {"o1", "o3"}


def test_lifespan_without_type(log):
    _, objects = survivors(log, rule("object_lifespan", max_seconds=0))
    # i2 and c1 occur in a single event each.
    assert objects == {"i2", "c1"}


# -- event attributes ---------------------------------------------------------


def test_event_attribute_values(log):
    events, _ = survivors(log, rule("event_attribute", attribute="resource", values=["alice"]))
    assert events == {"e1", "e3"}
    events, _ = survivors(
        log, rule("event_attribute", attribute="resource", values=["alice"], keep_missing=True)
    )
    assert events == {"e1", "e3", "e4", "e6"}


def test_event_attribute_empty_values_keep_nothing(log):
    events, objects = survivors(log, rule("event_attribute", attribute="resource", values=[]))
    assert events == set() and objects == set()


# -- variants -----------------------------------------------------------------


def test_variant_top_and_bottom_by_execution(log):
    events, _ = survivors(
        log, rule("variant", column="variant", count_column="execution", mode="top", percent=50)
    )
    assert events == {"e1", "e2", "e5", "e6"}
    events, _ = survivors(
        log, rule("variant", column="variant", count_column="execution", mode="bottom", percent=50)
    )
    assert events == {"e3", "e4"}


def test_variant_any_positive_percent_keeps_one(log):
    events, _ = survivors(log, rule("variant", column="variant", mode="top", percent=0.1))
    assert events == {"e1", "e2", "e5", "e6"}


def test_variant_include(log):
    events, _ = survivors(log, rule("variant", column="variant", mode="include", include=["V2"]))
    assert events == {"e3", "e4"}


# -- SQL ----------------------------------------------------------------------


def test_sql_inline(log):
    events, objects = survivors(
        log, rule("sql", objects="obj_type <> 'item'", events="activity = 'pay'")
    )
    assert events == {"e2", "e5"}
    assert objects == {"o1", "o3"}


def test_sql_through_a_resolver(log):
    calls = []

    def resolver(kind, clause):
        calls.append((kind, clause))
        return log.conn.execute(sql_rule_statement(kind, clause)).pl()

    events, _ = survivors(log, rule("sql", events="activity = 'cancel'"), sql_resolver=resolver)
    assert events == {"e4"}
    assert ("events", "activity = 'cancel'") in calls
    # The resolver's temp tables are gone again.
    temp = log.conn.execute(
        "SELECT count(*) FROM duckdb_tables() WHERE temporary AND table_name LIKE '_flt_sql%'"
    ).fetchone()[0]
    assert temp == 0


def test_single_select_check(log):
    check_single_select(log.conn, sql_rule_statement("events", "activity = 'pay'"))
    with pytest.raises(FilterRuleError):
        check_single_select(log.conn, sql_rule_statement("events", "1=1); DROP TABLE events; --"))
    with pytest.raises(FilterRuleError):
        check_single_select(log.conn, sql_rule_statement("events", "activity = = 'pay'"))


# -- combination and validation -----------------------------------------------


def test_rules_combine_with_basic_rules(log):
    stack = {
        "filters": [
            {"id": "a", "type": "time_range", "enabled": True, "params": {"after": 120}},
            {"id": "b", "type": "event_attribute", "enabled": True,
             "params": {"attribute": "resource", "values": ["alice", "carol"]}},
            {"id": "c", "type": "variant", "enabled": False,
             "params": {"column": "variant", "mode": "include", "include": []}},
        ]
    }
    filtered, stats = apply_filter_stack(log, stack)
    events = {r[0] for r in filtered.conn.execute("SELECT event_id FROM events").fetchall()}
    assert events == {"e3", "e5"}
    assert stats["event_count_after"] == 2


def test_unknown_attribute_is_an_error(log):
    with pytest.raises(FilterRuleError, match="no event attribute"):
        apply_filter_stack(
            log,
            {"filters": [{"id": "x", "type": "event_attribute", "enabled": True,
                          "params": {"attribute": "nope", "values": ["a"]}}]},
            stats_only=True,
        )


def test_unknown_types_are_still_ignored(log):
    _, stats = apply_filter_stack(
        log, {"filters": [{"id": "x", "type": "from-the-future", "enabled": True, "params": {}}]}
    )
    assert stats["event_count_after"] == 6


@pytest.mark.parametrize(
    "bad",
    [
        rule("object_attribute", attribute="price"),
        rule("object_attribute", attribute="price", values=["1"], min=1),
        rule("object_attribute", attribute="price", min=5, max=1),
        rule("event_attribute", values=["a"]),
        rule("object_relation", direction="sideways"),
        rule("start_end_activity", include="pay"),
        rule("object_lifespan", object_type="order"),
        rule("object_lifespan", min_seconds="soon"),
        rule("object_lifespan", min_seconds=float("inf")),
        rule("variant", column="v", mode="top", percent=0),
        rule("variant", column="v", count_column="v", mode="top", percent=10),
        rule("sql"),
        rule("sql", objects="x" * 20_000),
        {"type": "nope", "params": {}},
        "not a rule",
    ],
)
def test_normalize_rejects(bad):
    with pytest.raises(FilterRuleError):
        normalize_rule(bad)


def test_normalize_is_canonical():
    a = normalize_rule(rule("event_attribute", attribute="r", values=["b", "a", "b"]))
    b = normalize_rule(rule("event_attribute", attribute="r", values=["a", "b"], keep_missing=False))
    assert a == b
    assert a["params"]["values"] == ["a", "b"]


def test_conditions_on_an_attached_schema(log):
    """The subqueries read the schema they are told to, not whatever shadows it."""
    rc = build_rule_conditions(
        [normalize_rule(rule("object_lifespan", object_type="order", min_seconds=1))],
        describe_columns(log.conn),
        schema="main",
    )
    sql, params = rc.object_sql()
    assert "main.event_object" in sql and params == ["order", "order", 1]
