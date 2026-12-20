"""The OC-DFG activity counts endpoint (/api/new-ocdfg/activity-counts/).

It returns the node frequencies of /api/new-ocdfg/ without the graph, for
the event-type slider; the tests check that the counts equal the graph's
node frequencies under the same filters, and the access checks.
"""

import os
import shutil
import tempfile

from django.contrib.auth.models import User
from django.core.cache import cache
from django.test import override_settings
from rest_framework.test import APITestCase

from . import views
from .models import EventLog, Project
from .test_ocdfg_flows import _write_log

_MEDIA_ROOT = tempfile.mkdtemp(prefix="totem-test-ocdfg-counts-")
_URL = "/api/new-ocdfg/activity-counts/"


@override_settings(MEDIA_ROOT=_MEDIA_ROOT)
class OcdfgActivityCountsEndpointTests(APITestCase):
    @classmethod
    def tearDownClass(cls):
        super().tearDownClass()
        shutil.rmtree(_MEDIA_ROOT, ignore_errors=True)

    def setUp(self):
        cache.clear()
        views._OCEL_DB_REGISTRY.clear()
        views._OCEL_OBJECT_TYPES_REGISTRY.clear()

        self.user = User.objects.create_user("counts-user", password="pw")
        self.other = User.objects.create_user("counts-other", password="pw")
        self.project = Project.objects.create(name="counts-project")
        self.project.users.add(self.user)

        filename = f"counts-log-{self._testMethodName}.duckdb"
        os.makedirs(_MEDIA_ROOT, exist_ok=True)
        _write_log(os.path.join(_MEDIA_ROOT, filename))
        self.log = EventLog.objects.create(project=self.project, file=filename)
        self.client.force_authenticate(self.user)

    def _counts(self, **params):
        response = self.client.get(_URL, {"file_id": self.log.pk, **params})
        self.assertEqual(response.status_code, 200, getattr(response, "data", None))
        return response.json()["counts"]

    def _node_frequencies(self, **params):
        response = self.client.get("/api/new-ocdfg/", {"file_id": self.log.pk, **params})
        self.assertEqual(response.status_code, 200, getattr(response, "data", None))
        return {
            n["id"]: n["metrics"]["frequency"]
            for n in response.json()["dfg"]["nodes"]
            if not n.get("role") and not str(n["id"]).startswith(("__start__:", "__end__:"))
        }

    def test_counts_event_object_pairs(self):
        # place has 3 objects, pick 1, pack 3, ship 1 (see _write_log).
        self.assertEqual(self._counts(), {"place": 3, "pick": 1, "pack": 3, "ship": 1})

    def test_counts_equal_the_graph_node_frequencies(self):
        for params in (
            {},
            {"object_types": "order"},
            {"activities": "place,pack"},
            {"after": 0, "before": 60},
        ):
            with self.subTest(params=params):
                self.assertEqual(self._counts(**params), self._node_frequencies(**params))

    def test_missing_file_id(self):
        self.assertEqual(self.client.get(_URL).status_code, 400)

    def test_other_users_log_is_not_found(self):
        self.client.force_authenticate(self.other)
        self.assertEqual(self.client.get(_URL, {"file_id": self.log.pk}).status_code, 404)

    def test_requires_login(self):
        self.client.force_authenticate(None)
        self.assertIn(self.client.get(_URL, {"file_id": self.log.pk}).status_code, (401, 403))
