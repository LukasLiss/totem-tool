"""API tests for ``POST /api/files/<pk>/ocdfg_conformance/``.

Two things are proven here that unit tests cannot:

* every rung of the asset-resolution ladder answers with its own status and
  message, and
* a validation error **never touches the OCEL** — the expensive seams are
  patched and asserted not called, so a bad request stays cheap.
"""

import tempfile
from pathlib import Path
from unittest.mock import patch

from django.contrib.auth.models import User
from django.core.cache import cache
from django.test import override_settings
from rest_framework.test import APITestCase

from totem_lib.dfg.conformance import split_pseudo_node
from totem_lib.dfg.ocdfg_db import NewOCDFGDb
from totem_lib.ocel.importer_db import import_ocel_db

from . import views
from .models import EventLog, Project, ProjectAsset

_MEDIA_ROOT = tempfile.mkdtemp(prefix="totem-test-media-ocdfg-conformance-")
EXAMPLE_LOGS = Path(__file__).resolve().parents[2] / "totem_lib" / "test_data" / "small"
SOURCE_LOG = EXAMPLE_LOGS / "container_logistics.json"


def _asset_from_discovered(graph, name="discovered"):
    """The canonical ``schema: "ocdfg"`` JSON of a discovered OC-DFG."""
    object_types, activities = set(), set()
    for node in graph.nodes():
        role, object_type = split_pseudo_node(str(node))
        if role:
            object_types.add(object_type)
        else:
            activities.add(str(node))
    edges = sorted({(str(u), str(v), str(key)) for u, v, key in graph.edges(keys=True)})
    return {
        "schema": "ocdfg",
        "version": 1,
        "name": name,
        "object_types": sorted(object_types),
        "activities": sorted(activities),
        "edges": [
            {"source": source, "target": target, "object_type": object_type}
            for source, target, object_type in edges
        ],
    }


def _discover_model():
    db = import_ocel_db(str(SOURCE_LOG))
    try:
        return _asset_from_discovered(NewOCDFGDb.from_ocel_db(db))
    finally:
        db.close()


#: Discovered once at import time; every test reuses it.
_MODEL = _discover_model()


@override_settings(MEDIA_ROOT=_MEDIA_ROOT)
class OCDFGConformanceEndpointTests(APITestCase):
    def setUp(self):
        cache.clear()
        views._OCEL_DB_REGISTRY.clear()
        views._OCEL_OBJECT_TYPES_REGISTRY.clear()

        self.user = User.objects.create_user("tester", password="pw")
        self.other_user = User.objects.create_user("outsider", password="pw")
        self.project = Project.objects.create(name="logistics-project")
        self.project.users.add(self.user)

        filename = f"logistics-{self._testMethodName}.duckdb"
        import_ocel_db(str(SOURCE_LOG), db_path=f"{_MEDIA_ROOT}/{filename}").close()
        self.log = EventLog.objects.create(project=self.project, file=filename)

        self.asset = ProjectAsset.objects.create(
            project=self.project,
            name="logistics model",
            asset_type=ProjectAsset.AssetType.OCDFG,
            content_json=_MODEL,
        )
        self.client.force_authenticate(self.user)

    def _url(self, pk=None):
        return f"/api/files/{pk or self.log.pk}/ocdfg_conformance/"

    def _post(self, body=None, pk=None, query=""):
        payload = {"asset_id": self.asset.pk} if body is None else body
        return self.client.post(f"{self._url(pk)}{query}", payload, format="json")

    # -- happy path ------------------------------------------------------

    def test_a_discovered_model_is_perfectly_fitting(self):
        response = self._post()

        self.assertEqual(response.status_code, 200)
        body = response.json()
        self.assertEqual(body["file_id"], self.log.pk)
        self.assertEqual(body["asset_id"], self.asset.pk)
        self.assertEqual(body["fitness"], 1.0)
        self.assertEqual(body["deviation_arcs"], [])
        self.assertFalse(body["truncated"])
        self.assertTrue(body["object_counts"])
        for metrics in body["object_type_metrics"].values():
            self.assertEqual(metrics["deviating_objects"], 0)

    def test_removing_an_arc_shows_deviations(self):
        content = dict(_MODEL)
        droppable = next(
            edge
            for edge in content["edges"]
            if not edge["source"].startswith("__")
            and not edge["target"].startswith("__")
        )
        content["edges"] = [e for e in content["edges"] if e != droppable]
        self.asset.content_json = content
        self.asset.save()

        body = self._post().json()
        self.assertTrue(body["deviation_arcs"])
        self.assertLess(body["fitness"], 1.0)
        kinds = {arc["kind"] for arc in body["deviation_arcs"]}
        self.assertTrue(kinds <= {"logMove", "modelMove"})

    def test_the_global_filter_changes_the_result(self):
        unfiltered = self._post().json()
        # Keep a single activity: almost nothing can still replay.
        activity = sorted(_MODEL["activities"])[0]
        filtered = self._post(query=f"?activities={activity}").json()

        self.assertNotEqual(
            unfiltered["object_type_metrics"], filtered["object_type_metrics"]
        )

    # -- request validation ----------------------------------------------

    def test_authentication_is_required(self):
        self.client.force_authenticate(None)
        self.assertEqual(self._post().status_code, 401)

    def test_asset_id_is_required(self):
        response = self._post(body={})
        self.assertEqual(response.status_code, 400)
        self.assertIn("asset_id", response.json())

    def test_asset_id_must_be_a_positive_integer(self):
        for bad in (0, -3, "not-an-id"):
            with self.subTest(asset_id=bad):
                response = self._post(body={"asset_id": bad})
                self.assertEqual(response.status_code, 400)
                self.assertIn("asset_id", response.json())

    def test_bounds_are_enforced(self):
        for field, bad in (
            ("max_objects", 0),
            ("timeout_s", 0.1),
            ("timeout_s", 1_000),
        ):
            with self.subTest(field=field, value=bad):
                response = self._post(body={"asset_id": self.asset.pk, field: bad})
                self.assertEqual(response.status_code, 400)
                self.assertIn(field, response.json())

    # -- the asset-resolution ladder --------------------------------------

    def test_unknown_event_log_is_not_found(self):
        self.assertEqual(self._post(pk=999_999).status_code, 404)

    def test_event_log_is_scoped_to_the_authenticated_user(self):
        self.client.force_authenticate(self.other_user)
        self.assertEqual(self._post().status_code, 404)

    def test_inaccessible_asset_is_not_found(self):
        foreign_project = Project.objects.create(name="someone else")
        foreign_project.users.add(self.other_user)
        foreign = ProjectAsset.objects.create(
            project=foreign_project,
            name="theirs",
            asset_type=ProjectAsset.AssetType.OCDFG,
            content_json=_MODEL,
        )
        response = self._post(body={"asset_id": foreign.pk})
        self.assertEqual(response.status_code, 404)
        self.assertEqual(response.json()["asset_id"], "Model asset not found.")

    def test_asset_from_another_accessible_project_is_rejected(self):
        sibling = Project.objects.create(name="sibling")
        sibling.users.add(self.user)
        other = ProjectAsset.objects.create(
            project=sibling,
            name="sibling model",
            asset_type=ProjectAsset.AssetType.OCDFG,
            content_json=_MODEL,
        )
        response = self._post(body={"asset_id": other.pk})
        self.assertEqual(response.status_code, 400)
        self.assertIn("must belong to the event log project", response.json()["asset_id"])

    def test_wrong_asset_type_is_rejected(self):
        wrong = ProjectAsset.objects.create(
            project=self.project,
            name="a totem",
            asset_type=ProjectAsset.AssetType.TOTEM,
            content_json={"schema": "totem", "version": 1},
        )
        response = self._post(body={"asset_id": wrong.pk})
        self.assertEqual(response.status_code, 400)
        self.assertEqual(
            response.json()["asset_id"], "Model asset must have type OCDFG."
        )

    def test_a_structurally_invalid_stored_model_is_rejected(self):
        self.asset.content_json = {"schema": "ocdfg", "version": 2}
        self.asset.save()

        response = self._post()
        self.assertEqual(response.status_code, 400)
        self.assertIn("Stored OC-DFG model is invalid", response.json()["asset_id"])

    # -- short-circuiting --------------------------------------------------

    def test_a_validation_error_never_opens_the_event_log(self):
        """A bad request must stay cheap: the OCEL is never touched."""
        with patch("api.views.ocdfg_conformance._with_ocel_db") as open_db, patch(
            "api.views.ocdfg_conformance.conformance_from_input"
        ) as search:
            for body in (
                {},
                {"asset_id": 0},
                {"asset_id": 999_999},
            ):
                with self.subTest(body=body):
                    response = self._post(body=body)
                    self.assertIn(response.status_code, (400, 404))
            open_db.assert_not_called()
            search.assert_not_called()

    def test_a_wrong_asset_type_never_opens_the_event_log(self):
        wrong = ProjectAsset.objects.create(
            project=self.project,
            name="not a dfg",
            asset_type=ProjectAsset.AssetType.TOTEM,
            content_json={"schema": "totem", "version": 1},
        )
        with patch("api.views.ocdfg_conformance._with_ocel_db") as open_db:
            self.assertEqual(self._post(body={"asset_id": wrong.pk}).status_code, 400)
            open_db.assert_not_called()

    # -- failure handling ---------------------------------------------------

    def test_a_search_failure_returns_a_server_error(self):
        with patch(
            "api.views.ocdfg_conformance.conformance_from_input",
            side_effect=RuntimeError("boom"),
        ):
            response = self._post()
        self.assertEqual(response.status_code, 500)
        self.assertIn("Failed to calculate OC-DFG conformance", response.json()["error"])

    def test_cancellation_is_reported_as_such(self):
        from api.jobs import JobCancelled

        with patch(
            "api.views.ocdfg_conformance.conformance_from_input",
            side_effect=JobCancelled(),
        ):
            response = self._post()
        self.assertEqual(response.status_code, 499)
        self.assertEqual(response.json()["code"], "cancelled")

    def test_the_search_runs_without_holding_the_event_log(self):
        """The per-file lock must be released before the expensive part."""
        from totem_lib.dfg.conformance import OCDFGConformanceResult

        order = []
        real_with_db = views.ocdfg_conformance._with_ocel_db

        class Tracking:
            def __init__(self, inner):
                self.inner = inner

            def __enter__(self):
                order.append("db-open")
                return self.inner.__enter__()

            def __exit__(self, *args):
                order.append("db-close")
                return self.inner.__exit__(*args)

        def tracking_with_db(user_file, job=None):
            return Tracking(real_with_db(user_file, job))

        empty = OCDFGConformanceResult(
            fitness=1.0,
            object_type_metrics=(),
            deviation_arcs=(),
            unmapped_activities=(),
            object_types_not_in_model=(),
            object_types_not_in_log=(),
            object_types_without_path=(),
            truncated=False,
        )

        def spy_search(*args, **kwargs):
            order.append("search")
            return empty

        with patch("api.views.ocdfg_conformance._with_ocel_db", tracking_with_db), patch(
            "api.views.ocdfg_conformance.conformance_from_input", spy_search
        ):
            self.assertEqual(self._post().status_code, 200)

        self.assertEqual(order, ["db-open", "db-close", "search"])
