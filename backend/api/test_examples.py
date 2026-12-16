"""Example projects on the start page (api/examples.py).

The examples folder is replaced by a temporary one, holding a `.totem` made by
exporting a small project through the API, so these tests do not depend on
which examples happen to ship.
"""

import json
import os
import shutil
import tempfile
from pathlib import Path
from unittest.mock import patch

from django.contrib.auth.models import User
from django.core.files.uploadedfile import SimpleUploadedFile
from django.test import TestCase, override_settings
from rest_framework.test import APIClient

from .examples import SharedExampleLogError, is_shared_example_log
from .models import Dashboard, EventLog, Project
from .views import _rewrite_ocel_db_file

_MEDIA_ROOT = tempfile.mkdtemp(prefix="totem-examples-media-")


@override_settings(MEDIA_ROOT=_MEDIA_ROOT)
class ExampleProjectsApiTests(TestCase):
    @classmethod
    def tearDownClass(cls):
        shutil.rmtree(_MEDIA_ROOT, ignore_errors=True)
        super().tearDownClass()

    def setUp(self):
        self.client = APIClient()
        self.user = User.objects.create_user("example-user")
        self.client.force_authenticate(user=self.user)

        # A small project of an author, exported into the examples folder.
        author = User.objects.create_user("example-author")
        source = Project.objects.create(name="o2c", display_name="Author's name")
        source.users.add(author)
        log = EventLog.objects.create(
            project=source,
            file=SimpleUploadedFile("log.duckdb", b"DUCKDB", "application/octet-stream"),
        )
        Dashboard.objects.create(project=source, name="Overview", order_in_project=1)
        author_client = APIClient()
        author_client.force_authenticate(user=author)
        response = author_client.get(f"/api/files/{log.pk}/export-project/")
        self.assertEqual(response.status_code, 200)
        bundle = b"".join(response.streaming_content)

        self.examples = Path(tempfile.mkdtemp(prefix="totem-examples-"))
        self.addCleanup(shutil.rmtree, self.examples, ignore_errors=True)
        (self.examples / "projects").mkdir()
        (self.examples / "projects" / "o2c.totem").write_bytes(bundle)
        self._write_manifest(
            [
                {
                    "id": "order-to-cash",
                    "file": "o2c.totem",
                    "name": "Order to Cash",
                    "description": "A web shop.",
                }
            ]
        )
        patcher = patch("api.examples.examples_dir", return_value=self.examples)
        patcher.start()
        self.addCleanup(patcher.stop)

    # -- helpers ---------------------------------------------------------

    def _write_manifest(self, projects):
        (self.examples / "examples.json").write_text(json.dumps({"projects": projects}))

    def _open(self, example_id="order-to-cash", expect=None, client=None):
        """201 when the copy is made, 200 when the existing one is returned."""
        response = (client or self.client).post(f"/api/files/examples/{example_id}/open/")
        data = getattr(response, "data", None)
        if expect is None:
            self.assertIn(response.status_code, (200, 201), data)
        else:
            self.assertEqual(response.status_code, expect, data)
        return data

    def _listed_ids(self):
        return [row["id"] for row in self.client.get("/api/files/").data]

    # -- the list --------------------------------------------------------

    def test_lists_the_examples_without_their_paths(self):
        response = self.client.get("/api/files/examples/")
        self.assertEqual(response.status_code, 200)
        self.assertEqual(
            response.data,
            [{"id": "order-to-cash", "name": "Order to Cash", "description": "A web shop."}],
        )

    def test_skips_entries_that_cannot_be_opened(self):
        self._write_manifest(
            [
                {"id": "missing", "file": "nope.totem", "name": "Missing"},
                {"id": "climbs", "file": "../examples.json", "name": "Climbs"},
                {"id": "Bad Id", "file": "o2c.totem", "name": "Bad id"},
                {"id": "no-name", "file": "o2c.totem"},
                {"id": "ok", "file": "o2c.totem", "name": "Fine"},
                {"id": "ok", "file": "o2c.totem", "name": "Duplicate"},
            ]
        )
        with self.assertLogs("api.examples", level="WARNING"):
            response = self.client.get("/api/files/examples/")
        self.assertEqual([e["id"] for e in response.data], ["ok"])

    def test_no_manifest_means_no_examples(self):
        (self.examples / "examples.json").unlink()
        self.assertEqual(self.client.get("/api/files/examples/").data, [])

    # -- opening ---------------------------------------------------------

    def test_opening_makes_a_hidden_copy_named_as_the_example(self):
        file = self._open()["file"]
        self.assertEqual(file["example_id"], "order-to-cash")
        self.assertEqual(file["display_name"], "Order to Cash")
        project = Project.objects.get(pk=file["project"])
        self.assertTrue(project.users.filter(pk=self.user.pk).exists())
        self.assertEqual(Dashboard.objects.filter(project=project).count(), 1)
        # Out of the list, but every other files action still reaches it.
        self.assertNotIn(file["id"], self._listed_ids())
        self.assertEqual(self.client.get(f"/api/files/{file['id']}/").status_code, 200)

    def test_opening_again_returns_the_same_copy(self):
        first = self._open()["file"]
        second = self._open()["file"]
        self.assertEqual(first["id"], second["id"])
        self.assertEqual(Project.objects.filter(example_id="order-to-cash").count(), 1)

    def test_each_user_gets_their_own_copy(self):
        mine = self._open()["file"]
        other = User.objects.create_user("example-other")
        other_client = APIClient()
        other_client.force_authenticate(user=other)
        theirs = self._open(client=other_client)["file"]
        self.assertNotEqual(mine["project"], theirs["project"])

    def test_an_unknown_example_is_a_404(self):
        self._open("no-such-example", expect=404)

    @override_settings(MAX_PROJECTS_PER_USER=0)
    def test_opening_works_at_the_project_limit_and_does_not_count(self):
        self._open()
        limits = self.client.get("/api/upload-limits/").data
        self.assertEqual(limits["project_count"], 0)

    def test_a_broken_example_file_is_reported_not_raised(self):
        (self.examples / "projects" / "o2c.totem").write_bytes(b"not a zip")
        with self.assertLogs("api.views.event_log", level="ERROR"):
            self._open(expect=500)
        self.assertFalse(Project.objects.filter(example_id="order-to-cash").exists())

    # -- adding it to one's projects --------------------------------------

    def test_adopting_names_it_and_puts_it_in_the_list(self):
        file = self._open()["file"]
        response = self.client.post(
            f"/api/files/{file['id']}/adopt/", {"name": "My O2C"}, format="json"
        )
        self.assertEqual(response.status_code, 200, response.data)
        self.assertEqual(response.data["example_id"], "")
        self.assertEqual(response.data["display_name"], "My O2C")
        self.assertIn(file["id"], self._listed_ids())

    def test_after_adopting_opening_the_example_makes_a_fresh_copy(self):
        file = self._open()["file"]
        self.client.post(f"/api/files/{file['id']}/adopt/", {"name": "Mine"}, format="json")
        again = self._open()["file"]
        self.assertNotEqual(again["id"], file["id"])
        self.assertEqual(again["example_id"], "order-to-cash")

    @override_settings(MAX_PROJECTS_PER_USER=0)
    def test_adopting_at_the_project_limit_is_refused(self):
        file = self._open()["file"]
        response = self.client.post(
            f"/api/files/{file['id']}/adopt/", {"name": "Mine"}, format="json"
        )
        self.assertEqual(response.status_code, 403)
        self.assertEqual(Project.objects.get(pk=file["project"]).example_id, "order-to-cash")

    def test_adopting_needs_a_name(self):
        file = self._open()["file"]
        response = self.client.post(
            f"/api/files/{file['id']}/adopt/", {"name": "  "}, format="json"
        )
        self.assertEqual(response.status_code, 400)

    def test_an_ordinary_project_cannot_be_adopted(self):
        file = self._open()["file"]
        self.client.post(f"/api/files/{file['id']}/adopt/", {"name": "Mine"}, format="json")
        response = self.client.post(
            f"/api/files/{file['id']}/adopt/", {"name": "Again"}, format="json"
        )
        self.assertEqual(response.status_code, 400)

    # -- the shared event log --------------------------------------------

    def _other_client(self, username):
        client = APIClient()
        client.force_authenticate(user=User.objects.create_user(username))
        return client

    def _log_of(self, file):
        return EventLog.objects.get(pk=file["id"]).file

    def test_every_copy_reads_one_shared_log(self):
        mine = self._log_of(self._open()["file"])
        theirs = self._log_of(self._open(client=self._other_client("example-other"))["file"])
        self.assertEqual(mine.name, theirs.name)
        self.assertTrue(is_shared_example_log(mine.name))
        self.assertTrue(is_shared_example_log(mine.path))
        with open(mine.path, "rb") as handle:
            self.assertEqual(handle.read(), b"DUCKDB")

    def test_deleting_a_copy_leaves_the_shared_log(self):
        other = self._other_client("example-other")
        theirs = self._open(client=other)["file"]
        mine = self._open()["file"]
        shared_path = self._log_of(mine).path
        self.assertEqual(self.client.delete(f"/api/files/{mine['id']}/").status_code, 204)
        self.assertTrue(os.path.exists(shared_path))
        self.assertEqual(other.get(f"/api/files/{theirs['id']}/").status_code, 200)

    def test_deleting_all_data_leaves_the_shared_log(self):
        shared_path = self._log_of(self._open()["file"]).path
        response = self.client.delete("/api/delete-data/", {"confirm": "DELETE"}, format="json")
        self.assertEqual(response.status_code, 200)
        self.assertTrue(os.path.exists(shared_path))

    def test_adopting_gives_the_project_its_own_log(self):
        file = self._open()["file"]
        shared = self._log_of(file)
        shared_name, shared_path = shared.name, shared.path
        self.client.post(f"/api/files/{file['id']}/adopt/", {"name": "Mine"}, format="json")
        own = self._log_of(file)
        self.assertNotEqual(own.name, shared_name)
        self.assertFalse(is_shared_example_log(own.name))
        with open(own.path, "rb") as handle:
            self.assertEqual(handle.read(), b"DUCKDB")
        # The shared log stays for everyone else; deleting the adopted
        # project now deletes its own log, and only that.
        self.client.delete(f"/api/files/{file['id']}/")
        self.assertFalse(os.path.exists(own.path))
        self.assertTrue(os.path.exists(shared_path))

    @override_settings(MAX_PROJECTS_PER_USER=0)
    def test_a_refused_adopt_copies_no_log(self):
        file = self._open()["file"]
        shared_dir = os.path.dirname(self._log_of(file).path)
        before = set(os.listdir(_MEDIA_ROOT))
        self.client.post(f"/api/files/{file['id']}/adopt/", {"name": "Mine"}, format="json")
        self.assertEqual(set(os.listdir(_MEDIA_ROOT)), before)
        self.assertTrue(is_shared_example_log(self._log_of(file).name))
        self.assertEqual(len(os.listdir(shared_dir)), 1)

    def test_storing_process_executions_in_an_example_is_refused(self):
        file = self._open()["file"]
        response = self.client.post(
            f"/api/files/{file['id']}/process_executions/", {}, format="json"
        )
        self.assertEqual(response.status_code, 403)
        self.assertEqual(response.data["code"], "example_read_only")

    def test_nothing_can_rewrite_a_shared_log(self):
        log = EventLog.objects.get(pk=self._open()["file"]["id"])
        with self.assertRaises(SharedExampleLogError):
            _rewrite_ocel_db_file(log, lambda path: self.fail("must not be called"))

    def test_another_users_copy_cannot_be_adopted(self):
        file = self._open()["file"]
        stranger = User.objects.create_user("example-stranger")
        stranger_client = APIClient()
        stranger_client.force_authenticate(user=stranger)
        response = stranger_client.post(
            f"/api/files/{file['id']}/adopt/", {"name": "Taken"}, format="json"
        )
        self.assertEqual(response.status_code, 404)
