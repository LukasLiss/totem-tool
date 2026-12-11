"""
Advanced filter rules end to end: the ``filter_rules`` query parameter, the
filter shadow, ``apply_filters``, the SQL editor sandbox, and the dialog
endpoints ``filter_options`` / ``filter_rule_preview``.

The log is written by hand so every count can be read off it:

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

import json
import tempfile
from urllib.parse import urlencode

import duckdb
from django.contrib.auth.models import User
from django.core.cache import cache
from django.test import override_settings
from rest_framework.test import APIClient, APITestCase
from totem_lib.ocel.ocel_duckdb import create_ocel_schema

from . import views
from .models import EventLog, FilterRuleSet, Project
from .views._ocel_db import _close_ocel_db
from .views._sql_filter import clear_sql_rule_cache

_MEDIA_ROOT = tempfile.mkdtemp(prefix="totem-test-media-filter-rules-")


def _write_log(path: str) -> None:
    conn = duckdb.connect(path)
    try:
        create_ocel_schema(conn, ["resource", "variant", "execution"], ["price", "status"])
        conn.execute(
            """
            INSERT INTO objects VALUES
              ('o1', 'order', '10', 'open'), ('o2', 'order', '200', 'closed'),
              ('o3', 'order', NULL, 'open'), ('i1', 'item', '5', NULL),
              ('i2', 'item', 'abc', NULL), ('c1', 'customer', NULL, NULL)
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
              ('e2', 'o1', NULL), ('e3', 'o2', NULL), ('e3', 'i2', NULL),
              ('e4', 'o2', NULL), ('e5', 'o3', NULL),
              ('e6', 'o3', NULL), ('e6', 'i1', NULL)
            """
        )
        conn.execute(
            """
            INSERT INTO object_relations VALUES
              ('o1', 'i1', 'contains'), ('o1', 'c1', 'placed by'), ('o2', 'i2', 'contains')
            """
        )
    finally:
        conn.close()


def _rules(*rules) -> str:
    return json.dumps([{"type": t, "params": p} for t, p in rules])


@override_settings(MEDIA_ROOT=_MEDIA_ROOT)
class FilterRuleTests(APITestCase):
    def setUp(self):
        cache.clear()
        clear_sql_rule_cache()
        views._OCEL_DB_REGISTRY.clear()
        views._OCEL_OBJECT_TYPES_REGISTRY.clear()
        self.user = User.objects.create_user("filter-tester", password="pw")
        self.project = Project.objects.create(name="filter-project")
        self.project.users.add(self.user)
        self.filename = f"rules-{self._testMethodName}.duckdb"
        _write_log(f"{_MEDIA_ROOT}/{self.filename}")
        self.log = EventLog.objects.create(project=self.project, file=self.filename)
        self.client.force_authenticate(self.user)

    def tearDown(self):
        _close_ocel_db(self.log.pk)

    # -- helpers ---------------------------------------------------------------

    def _stats(self, rules: str, **extra):
        response = self.client.get(
            f"/api/files/{self.log.pk}/statistics/", {"filter_rules": rules, **extra}
        )
        self.assertEqual(response.status_code, 200, response.data)
        return response.json()

    def _options(self, **params):
        return self.client.get(f"/api/files/{self.log.pk}/filter_options/", params)

    def _preview(self, rule_type, **params):
        return self.client.post(
            f"/api/files/{self.log.pk}/filter_rule_preview/",
            {"rule": {"type": rule_type, "params": params}},
            format="json",
        )

    def _temp_tables(self):
        db = views._OCEL_DB_REGISTRY[self.log.pk]
        return db.conn.execute(
            "SELECT table_name FROM duckdb_tables() WHERE temporary"
        ).fetchall()

    # -- the filter shadow -------------------------------------------------------

    def test_event_attribute_rule_filters_the_statistics(self):
        stats = self._stats(_rules(("event_attribute", {"attribute": "resource", "values": ["alice"]})))
        self.assertEqual(stats["num_events"], 2)
        self.assertEqual(stats["num_unique_activities"], 1)
        # o1 i1 c1 (e1) and o2 i2 (e3).
        self.assertEqual(stats["num_objects"], 5)
        self.assertEqual(stats["earliest_timestamp"], 100)
        self.assertEqual(stats["newest_timestamp"], 150)

    def test_object_rules_combine_with_basic_filters(self):
        stats = self._stats(
            _rules(
                ("start_end_activity", {"object_type": "order", "position": "first", "include": ["place order"]}),
                ("object_lifespan", {"object_type": "order", "min_seconds": 500}),
            ),
            object_types="order",
        )
        # Only o2 is an order that starts with "place order" and lives 1000 s.
        self.assertEqual(stats["num_objects"], 1)
        self.assertEqual(stats["num_events"], 2)

    def test_variant_rule_on_the_event_count(self):
        response = self.client.get(
            f"/api/files/{self.log.pk}/NoE/",
            {"filter_rules": _rules(("variant", {"column": "variant", "count_column": "execution",
                                                 "mode": "bottom", "percent": 50}))},
        )
        self.assertEqual(response.status_code, 200, response.data)
        self.assertEqual(response.json(), 2)

    def test_sql_rule_runs_in_the_sandbox_and_leaves_nothing_behind(self):
        stats = self._stats(_rules(("sql", {"objects": "obj_type = 'order'", "events": "activity <> 'cancel'"})))
        self.assertEqual(stats["num_events"], 5)  # every event but the cancel
        self.assertEqual(stats["num_objects"], 3)
        self.assertEqual(self._temp_tables(), [])

    def test_sql_rule_cannot_read_files(self):
        response = self.client.get(
            f"/api/files/{self.log.pk}/statistics/",
            {"filter_rules": _rules(("sql", {"objects": "obj_id IN (SELECT * FROM read_text('/etc/passwd'))"}))},
        )
        self.assertEqual(response.status_code, 500)
        self.assertIn("error", response.json())
        self.assertEqual(self._temp_tables(), [])

    def test_malformed_rules_are_ignored(self):
        unfiltered = self._stats("")
        self.assertEqual(self._stats("not json")["num_events"], unfiltered["num_events"])
        self.assertEqual(
            self._stats(_rules(("event_attribute", {"values": ["x"]})))["num_events"],
            unfiltered["num_events"],
        )
        disabled = json.dumps([{"type": "event_attribute", "enabled": False,
                                "params": {"attribute": "resource", "values": []}}])
        self.assertEqual(self._stats(disabled)["num_events"], unfiltered["num_events"])

    def test_cached_results_are_keyed_by_the_rules(self):
        a = self._stats(_rules(("event_attribute", {"attribute": "resource", "values": ["alice"]})))
        b = self._stats(_rules(("event_attribute", {"attribute": "resource", "values": ["bob"]})))
        self.assertEqual((a["num_events"], b["num_events"]), (2, 1))

    # -- apply_filters ------------------------------------------------------------

    def _apply(self, filters):
        return self.client.post(
            f"/api/files/{self.log.pk}/apply_filters/", {"filters": filters}, format="json"
        )

    def test_apply_filters_counts_advanced_rules(self):
        response = self._apply([
            {"id": "a", "type": "object_relation", "enabled": True,
             "params": {"object_type": "order", "qualifier": "contains", "direction": "out", "mode": "without"}},
            {"id": "b", "type": "sql", "enabled": True, "params": {"events": "timestamp_unix >= 300"}},
        ])
        self.assertEqual(response.status_code, 200, response.data)
        # o3 is the only order without "contains"; e5/e6 are its events (and i1's).
        self.assertEqual(response.data["event_count_after"], 2)
        self.assertEqual(response.data["object_count_after"], 2)

    def test_apply_filters_rejects_broken_rules(self):
        bad_params = self._apply([{"id": "a", "type": "object_lifespan", "enabled": True, "params": {}}])
        self.assertEqual(bad_params.status_code, 400)
        self.assertIn("lifespan", bad_params.data["error"])
        bad_column = self._apply([{"id": "a", "type": "event_attribute", "enabled": True,
                                   "params": {"attribute": "nope", "values": ["x"]}}])
        self.assertEqual(bad_column.status_code, 400)
        bad_sql = self._apply([{"id": "a", "type": "sql", "enabled": True, "params": {"events": "nope = 1"}}])
        self.assertEqual(bad_sql.status_code, 400)
        smuggled = self._apply([{"id": "a", "type": "sql", "enabled": True,
                                 "params": {"events": "1=1); DROP TABLE events; --"}}])
        self.assertEqual(smuggled.status_code, 400)

    def test_apply_filters_ignores_disabled_broken_rules(self):
        response = self._apply([{"id": "a", "type": "object_lifespan", "enabled": False, "params": {}}])
        self.assertEqual(response.status_code, 200, response.data)

    # -- SQL editor ---------------------------------------------------------------

    def test_sql_editor_sees_the_rule_filtered_events(self):
        query = urlencode({"filter_rules": _rules(
            ("object_attribute", {"object_type": "order", "attribute": "status", "values": ["closed"]})
        )})
        response = self.client.post(
            f"/api/files/{self.log.pk}/execute_query/?{query}",
            {"query": "SELECT event_id FROM events ORDER BY event_id"},
            format="json",
        )
        self.assertEqual(response.status_code, 200, response.data)
        # Events with at least one object that passes: every non-order passes.
        self.assertEqual([r["event_id"] for r in response.data["data"]], ["e1", "e3", "e4", "e6"])

    # -- filter_options -------------------------------------------------------------

    def test_attribute_options(self):
        response = self._options(kind="attributes", scope="objects", object_type="item")
        self.assertEqual(response.status_code, 200, response.data)
        attrs = {a["name"]: a for a in response.data["attributes"]}
        self.assertEqual(set(attrs), {"price"})
        self.assertFalse(attrs["price"]["numeric"])  # "abc"
        orders = self._options(kind="attributes", scope="objects", object_type="order").data
        price = next(a for a in orders["attributes"] if a["name"] == "price")
        self.assertTrue(price["numeric"])
        self.assertEqual(orders["total"], 3)
        events = self._options(kind="attributes", scope="events").data
        self.assertEqual({a["name"] for a in events["attributes"]}, {"resource", "variant", "execution"})

    def test_value_options(self):
        resources = self._options(kind="values", scope="events", attribute="resource").data
        self.assertEqual(resources["values"][0], {"name": "alice", "count": 2})
        self.assertEqual(resources["null_count"], 2)
        variants = self._options(kind="values", scope="events", attribute="variant", count_by="execution").data
        self.assertEqual(variants["values"], [{"name": "V1", "count": 2}, {"name": "V2", "count": 1}])
        price = self._options(kind="values", scope="objects", attribute="price", object_type="order").data
        self.assertTrue(price["numeric"])
        self.assertEqual((price["min"], price["max"]), (10, 200))
        limited = self._options(kind="values", scope="events", attribute="resource", limit=1).data
        self.assertTrue(limited["truncated"])

    def test_relation_lifespan_and_endpoint_options(self):
        relations = self._options(kind="relations").data["relations"]
        self.assertIn({"source_type": "order", "qualifier": "contains", "target_type": "item", "count": 2}, relations)
        spans = self._options(kind="lifespans", object_type="order").data
        self.assertEqual((spans["count"], spans["min"], spans["max"]), (3, 100, 1000))
        self.assertEqual(sum(b["count"] for b in spans["bins"]), 3)
        self.assertEqual(spans["bins"][0]["lo"], 100)
        self.assertEqual(spans["bins"][-1]["hi"], 1000)
        first = self._options(kind="endpoint_activities", object_type="order", position="first").data
        self.assertEqual(first["activities"], [{"name": "place order", "count": 2}, {"name": "pay", "count": 1}])

    def test_option_errors(self):
        self.assertEqual(self._options(kind="nope").status_code, 400)
        self.assertEqual(self._options(kind="values", scope="events").status_code, 400)
        self.assertEqual(self._options(kind="values", scope="events", attribute="nope").status_code, 400)
        self.assertEqual(self._options(kind="attributes", scope="links").status_code, 400)
        self.assertEqual(self._options(kind="values", scope="events", attribute="resource", limit="x").status_code, 400)

    # -- filter_rule_preview ----------------------------------------------------------

    def test_preview_counts(self):
        response = self._preview("object_attribute", object_type="order", attribute="price", min=100)
        self.assertEqual(response.status_code, 200, response.data)
        self.assertEqual(response.data["objects"], {"matched": 1, "total": 3, "object_type": "order"})
        self.assertIsNone(response.data["events"])
        sql = self._preview("sql", objects="obj_type = 'item'", events="activity = 'pay'").data
        self.assertEqual(sql["objects"]["matched"], 2)
        self.assertEqual(sql["events"], {"matched": 2, "total": 6})
        self.assertEqual(self._temp_tables(), [])

    def test_preview_rejects_what_cannot_be_applied(self):
        self.assertEqual(self._preview("variant", column="variant", mode="top", percent=0).status_code, 400)
        self.assertEqual(self._preview("event_attribute", attribute="nope", values=["a"]).status_code, 400)
        broken = self._preview("sql", events="activity = = 'x'")
        self.assertEqual(broken.status_code, 400)
        self.assertIn("error", broken.data)
        files = self._preview("sql", events="event_id IN (SELECT * FROM glob('/*'))")
        self.assertEqual(files.status_code, 400)
        self.assertEqual(self._preview("nope").status_code, 400)

    # -- access ----------------------------------------------------------------------

    def test_other_users_and_anonymous_get_nothing(self):
        other = User.objects.create_user("someone-else", password="pw")
        client = APIClient()
        client.force_authenticate(other)
        self.assertEqual(
            client.get(f"/api/files/{self.log.pk}/filter_options/", {"kind": "relations"}).status_code, 404
        )
        self.assertEqual(
            client.post(
                f"/api/files/{self.log.pk}/filter_rule_preview/",
                {"rule": {"type": "sql", "params": {"events": "1=1"}}},
                format="json",
            ).status_code,
            404,
        )
        self.assertIn(
            APIClient().get(f"/api/files/{self.log.pk}/filter_options/", {"kind": "relations"}).status_code,
            (401, 403),
        )

    # -- large filters: references and the saved project filter ---------------------

    def _many_variants(self, n):
        # Process-area variant ids look like this; ~25 bytes each.
        return {"type": "variant", "params": {"column": "variant", "mode": "include",
                                              "include": [f"items+orders/variant_{i}" for i in range(n)] + ["V2"]}}

    def test_large_rules_travel_by_reference(self):
        rule = self._many_variants(3000)
        registered = self.client.post("/api/filter-rule-sets/", {"rules": [rule]}, format="json")
        self.assertEqual(registered.status_code, 200, registered.data)
        key = registered.data["key"]
        again = self.client.post("/api/filter-rule-sets/", {"rules": [rule]}, format="json")
        self.assertEqual(again.data["key"], key)  # content-addressed, stored once

        stats = self._stats("", filter_rules_ref=key)
        self.assertEqual(stats["num_events"], 2)  # only V2's e3/e4 match
        # A ref and inline rules apply together.
        both = self._stats(_rules(("event_attribute", {"attribute": "resource", "values": ["alice"]})),
                           filter_rules_ref=key)
        self.assertEqual(both["num_events"], 1)

    def _assert_unknown_ref(self, response):
        self.assertEqual(response.status_code, 400, getattr(response, "data", None))
        self.assertEqual(response.json()["code"], "unknown_filter_ref")

    def test_references_are_per_user_and_unknown_ones_are_refused(self):
        key = self.client.post("/api/filter-rule-sets/", {"rules": [self._many_variants(10)]},
                               format="json").data["key"]
        other = User.objects.create_user("ref-thief", password="pw")
        self.project.users.add(other)
        client = APIClient()
        client.force_authenticate(other)
        # Not their filter: refused rather than silently serving unfiltered data.
        self._assert_unknown_ref(
            client.get(f"/api/files/{self.log.pk}/statistics/", {"filter_rules_ref": key}))
        stats = f"/api/files/{self.log.pk}/statistics/"
        self._assert_unknown_ref(self.client.get(stats, {"filter_rules_ref": "0" * 64}))
        self._assert_unknown_ref(self.client.get(stats, {"filter_rules_ref": "not-a-key"}))

    def test_unknown_reference_is_refused_by_endpoints_with_catch_all_handlers(self):
        # These views wrap their work in `except Exception`; the ref must
        # still reach DRF as a 400, not a 500 or an unfiltered result.
        ref = {"filter_rules_ref": "0" * 64}
        self._assert_unknown_ref(self.client.get(f"/api/files/{self.log.pk}/discover_mlpa/", ref))
        self._assert_unknown_ref(self.client.get(f"/api/files/{self.log.pk}/discover_totem/", ref))
        self._assert_unknown_ref(self.client.get(f"/api/files/{self.log.pk}/NoE/", ref))
        self._assert_unknown_ref(self.client.get("/api/occn/", {"file_id": self.log.pk, **ref}))

    def test_deleting_user_data_deletes_their_filter_rule_sets(self):
        self.client.post("/api/filter-rule-sets/", {"rules": [self._many_variants(10)]}, format="json")
        other = User.objects.create_user("rule-keeper", password="pw")
        FilterRuleSet.objects.create(user=other, key="1" * 64, rules=[])
        self.assertEqual(FilterRuleSet.objects.filter(user=self.user).count(), 1)
        response = self.client.delete("/api/delete-data/", {"confirm": "DELETE"}, format="json")
        self.assertEqual(response.status_code, 200)
        self.assertFalse(FilterRuleSet.objects.filter(user=self.user).exists())
        self.assertTrue(FilterRuleSet.objects.filter(user=other).exists())

    def test_registering_rejects_bad_and_oversized_rules(self):
        post = lambda body: self.client.post("/api/filter-rule-sets/", body, format="json")
        self.assertEqual(post({"rules": []}).status_code, 400)
        self.assertEqual(post({"rules": [{"type": "variant", "params": {}}]}).status_code, 400)
        huge = post({"rules": [self._many_variants(60_000)]})
        self.assertEqual(huge.status_code, 400)
        self.assertEqual(huge.data["code"], "too_large")
        self.assertIn(APIClient().post("/api/filter-rule-sets/", {"rules": []}, format="json").status_code,
                      (401, 403))

    def test_the_project_stores_a_large_filter(self):
        url = f"/api/projects/{self.project.pk}/view-settings/global-filter/"
        rule = {"id": "r", "enabled": True, **self._many_variants(3000)}
        saved = self.client.put(url, {"value": {"rules": [rule]}}, format="json")
        self.assertEqual(saved.status_code, 200, saved.data)
        self.assertEqual(len(self.client.get(url).data["value"]["rules"][0]["params"]["include"]), 3001)

        too_big = {"id": "r", "enabled": True, **self._many_variants(60_000)}
        refused = self.client.put(url, {"value": {"rules": [too_big]}}, format="json")
        self.assertEqual(refused.status_code, 400)
        self.assertEqual(refused.data["code"], "too_large")
        # Layout preferences keep their small budget.
        layout = self.client.put(
            f"/api/projects/{self.project.pk}/view-settings/ocdfg-variants/",
            {"value": {"x": "y" * 20_000}}, format="json",
        )
        self.assertEqual(layout.status_code, 400)
        self.assertEqual(layout.data["code"], "too_large")
