"""Object-level global filter conditions (``object_rules``)."""

import json

import duckdb
from django.test import SimpleTestCase
from rest_framework.test import APIRequestFactory
from rest_framework.request import Request
from totem_lib.ocel.ocel_duckdb import create_ocel_schema

from api.views._filters import (
    _excluded_objects_sql,
    _fp_from_filter_rules,
    _inline_params,
    _normalize_object_rule,
    _parse_filter_params,
    _shadow_filter_stats,
)
from api.views._ocel_db import _filter_shadow, _shadow_log_statistics


class _Db:
    def __init__(self, conn):
        self.conn = conn


def _log():
    """Three orders and two items.

    o1: Create(0) -> Pay(10) -> Ship(100)   lasts 100, 3 events
    o2: Create(5) -> Cancel(20)             lasts 15,  2 events
    o3: Create(7) -> Ship(8) -> Pay(30)     lasts 23,  3 events
    i1 shares o1's Create and has its own Pick; i2 likewise with o2.
    """
    conn = duckdb.connect(":memory:")
    create_ocel_schema(conn, [], [])
    conn.executemany("INSERT INTO events VALUES (?, ?, ?)", [
        ("e1", "Create", 0), ("e2", "Pay", 10), ("e3", "Ship", 100),
        ("e4", "Create", 5), ("e5", "Cancel", 20),
        ("e6", "Create", 7), ("e7", "Ship", 8), ("e8", "Pay", 30),
        ("e9", "Pick", 3), ("e10", "Pick", 6),
    ])
    conn.executemany("INSERT INTO objects VALUES (?, ?)", [
        ("o1", "order"), ("o2", "order"), ("o3", "order"), ("i1", "item"), ("i2", "item"),
    ])
    conn.executemany("INSERT INTO event_object VALUES (?, ?, NULL)", [
        ("e1", "o1"), ("e2", "o1"), ("e3", "o1"), ("e4", "o2"), ("e5", "o2"),
        ("e6", "o3"), ("e7", "o3"), ("e8", "o3"),
        ("e1", "i1"), ("e9", "i1"), ("e4", "i2"), ("e10", "i2"),
    ])
    return _Db(conn)


CANCELLED = {"kind": "activity", "object_type": "order", "mode": "any", "activities": ["Cancel"]}


class ObjectRuleSemanticsTests(SimpleTestCase):
    def setUp(self):
        self.db = _log()

    def excluded(self, rule):
        norm = _normalize_object_rule(rule)
        self.assertIsNotNone(norm, rule)
        sql, params = _excluded_objects_sql([norm])
        return sorted(r[0] for r in self.db.conn.execute(sql, params).fetchall())

    def test_each_kind_rejects_the_right_objects(self):
        o = "order"
        cases = [
            ({"kind": "duration", "object_type": o, "min": 20}, ["o2"]),
            ({"kind": "duration", "object_type": o, "max": 20}, ["o1", "o3"]),
            ({"kind": "event_count", "object_type": o, "min": 3, "max": 3}, ["o2"]),
            (CANCELLED, ["o1", "o3"]),
            ({"kind": "activity", "object_type": o, "mode": "all", "activities": ["Pay", "Ship"]}, ["o2"]),
            ({"kind": "activity", "object_type": o, "mode": "none", "activities": ["Cancel"]}, ["o2"]),
            ({"kind": "endpoints", "object_type": o, "start": ["Create"], "end": ["Ship"]}, ["o2", "o3"]),
            ({"kind": "endpoints", "object_type": o, "end": ["Pay"]}, ["o1", "o2"]),
            ({"kind": "follows", "object_type": o, "from": "Pay", "to": "Ship"}, ["o2", "o3"]),
            ({"kind": "follows", "object_type": o, "from": "Pay", "to": "Ship", "negate": True}, ["o1"]),
        ]
        for rule, expected in cases:
            with self.subTest(rule=rule):
                self.assertEqual(self.excluded(rule), expected)

    def test_unusable_conditions_are_dropped(self):
        for rule in (
            {"kind": "duration", "object_type": "order"},
            {"kind": "unknown", "object_type": "order", "min": 1},
            {"kind": "duration", "object_type": "order", "min": -1},
            {"kind": "duration", "object_type": "", "min": 1},
            {"kind": "activity", "object_type": "order", "mode": "any", "activities": []},
            {"kind": "follows", "object_type": "order", "from": "Pay"},
            "not a dict",
        ):
            with self.subTest(rule=rule):
                self.assertIsNone(_normalize_object_rule(rule))

    def test_shadow_removes_rejected_objects_and_their_events(self):
        fp = {"object_rules": [_normalize_object_rule(CANCELLED)]}
        with _filter_shadow(self.db, fp):
            events = sorted(r[0] for r in self.db.conn.execute("SELECT event_id FROM events").fetchall())
            objects = sorted(r[0] for r in self.db.conn.execute("SELECT obj_id FROM objects").fetchall())
        # o1's Create goes with o1, so i1 keeps only its own Pick.
        self.assertEqual(events, ["e10", "e4", "e5", "e9"])
        self.assertEqual(objects, ["i1", "i2", "o2"])
        self.assertEqual(self.db.conn.execute("SELECT COUNT(*) FROM events").fetchone()[0], 10)

    def test_combines_with_event_and_type_filters(self):
        fp = {
            "object_rules": [_normalize_object_rule(CANCELLED)],
            "after": 4,
            "object_types": ["order"],
        }
        with _filter_shadow(self.db, fp):
            events = sorted(r[0] for r in self.db.conn.execute("SELECT event_id FROM events").fetchall())
        self.assertEqual(events, ["e4", "e5"])

    def test_combines_with_advanced_filter_rules(self):
        # Advanced rule: orders whose last activity is Ship or Cancel (o1, o2);
        # object condition: orders never cancelled (rejects o2).
        last_activity = {
            "type": "start_end_activity",
            "params": {"object_type": "order", "position": "last", "include": ["Ship", "Cancel"]},
        }
        never_cancelled = {"kind": "activity", "object_type": "order", "mode": "none", "activities": ["Cancel"]}
        fp = _fp_from_filter_rules([
            {"id": "a", "enabled": True, **last_activity},
            {"id": "b", "type": "object_rules", "enabled": True, "params": {"rules": [never_cancelled]}},
        ])
        self.assertEqual(set(fp), {"rules", "object_rules"})
        with _filter_shadow(self.db, fp):
            orders = sorted(r[0] for r in self.db.conn.execute(
                "SELECT obj_id FROM objects WHERE obj_type = 'order'").fetchall())
        self.assertEqual(orders, ["o1"])
        stats = _shadow_filter_stats(self.db, fp)
        self.assertLess(stats["object_count_after"], stats["object_count_before"])

    def test_counts_and_stats(self):
        fp = {"object_rules": [_normalize_object_rule(CANCELLED)]}
        counts = _shadow_log_statistics(self.db, fp)
        self.assertEqual((counts["num_events"], counts["num_unique_activities"]), (4, 3))
        self.assertEqual((counts["num_objects"], counts["num_object_types"]), (3, 2))
        stats = _shadow_filter_stats(self.db, _fp_from_filter_rules([
            {"id": "x", "type": "object_rules", "enabled": True, "params": {"rules": [CANCELLED]}},
            {"id": "y", "type": "activity", "enabled": False, "params": {"include": ["Pick"]}},
        ]))
        self.assertEqual((stats["event_count_after"], stats["object_count_after"]), (4, 3))
        self.assertEqual((stats["event_count_before"], stats["object_count_before"]), (10, 5))


class ObjectRuleParsingTests(SimpleTestCase):
    def parse(self, value):
        raw = APIRequestFactory().get("/", {"object_rules": value})
        return _parse_filter_params(Request(raw))

    def test_parses_json_param(self):
        fp = self.parse(json.dumps([CANCELLED, {"kind": "bogus"}]))
        self.assertEqual(fp["object_rules"], [_normalize_object_rule(CANCELLED)])

    def test_malformed_param_is_ignored(self):
        self.assertNotIn("object_rules", self.parse("{not json"))
        self.assertNotIn("object_rules", self.parse(json.dumps({"kind": "duration"})))

    def test_inline_params_escapes_values(self):
        self.assertEqual(_inline_params("a = ? AND b = ?", ["x'?", 3]), "a = 'x''?' AND b = 3")
        with self.assertRaises(ValueError):
            _inline_params("a = ?", [])
