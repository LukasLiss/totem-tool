"""Example projects shipped with the tool.

They live in ``sample_data/examples/``::

    examples.json          the list the start page's Examples tab shows
    projects/              one ``.totem`` file per example project, made with a
                           project's Export action

``examples.json`` looks like::

    {
      "projects": [
        {
          "id": "order-to-cash",
          "file": "order-to-cash.totem",
          "name": "Order to Cash",
          "description": "Orders, items and deliveries of a web shop."
        }
      ]
    }

``id`` is permanent: a user's copy of an example remembers it
(``Project.example_id``), so renaming the file or the name is fine, but a new
id makes a new example. ``file`` is a name inside ``projects/``. Entries whose
file is missing, and malformed entries, are left out (and logged), so one bad
line does not hide the other examples.

Opening an example gives the user a private copy of it, hidden from their
project list until they add it to their projects (see
``EventLogViewSet.open_example`` and ``adopt``). That copy holds the user's own
dashboards, models and settings, but not their own event log: every copy of
an example points at one shared log under ``MEDIA_ROOT/_examples/``, unpacked
from the ``.totem`` on the first open. Adding the copy to one's projects gives
it its own copy of the log. Shared logs are never written to and never
deleted with a project (see :func:`is_shared_example_log`).
"""

import json
import logging
import os
import re
import shutil
import sys
import tempfile
import threading
from pathlib import Path

from django.core.files.storage import default_storage

logger = logging.getLogger(__name__)

# Shared example logs, as a folder of the media storage.
SHARED_LOG_DIR = "_examples"

# Answered when something would write to a shared log. The frontend asks the
# user to add the project first, so this only reaches a client that did not.
EXAMPLE_READ_ONLY_MESSAGE = (
    "This is an example project. Add it to your projects to store "
    "process executions in its event log."
)

_SHARED_LOG_LOCK = threading.Lock()


class SharedExampleLogError(ValueError):
    """Something tried to write to the event log shared by an example's copies."""

MANIFEST_FILENAME = "examples.json"
PROJECTS_DIRNAME = "projects"

_ID_PATTERN = re.compile(r"^[a-z0-9][a-z0-9-]{0,63}$")


def examples_dir() -> Path:
    """The examples folder, frozen (desktop app) or not.

    Same rule as the sample project's log: frozen, the bundle root is
    ``sys._MEIPASS`` (see ``totem_backend.spec``'s ``datas``); otherwise
    ``backend/`` is this file's grandparent.
    """
    if getattr(sys, "frozen", False):
        base = Path(sys._MEIPASS)
    else:
        base = Path(__file__).resolve().parent.parent
    return base / "sample_data" / "examples"


def _project_file(name) -> Path | None:
    """The path of a project file named in the manifest, if it is safe and there."""
    if not isinstance(name, str) or not name.endswith(".totem"):
        return None
    # A bare file name only: nothing that could point outside projects/.
    if Path(name).name != name or name.startswith("."):
        return None
    path = examples_dir() / PROJECTS_DIRNAME / name
    return path if path.is_file() else None


def _clean_entry(raw) -> dict | None:
    if not isinstance(raw, dict):
        return None
    example_id = raw.get("id")
    name = raw.get("name")
    if not isinstance(example_id, str) or not _ID_PATTERN.match(example_id):
        return None
    if not isinstance(name, str) or not name.strip():
        return None
    path = _project_file(raw.get("file"))
    if path is None:
        return None
    description = raw.get("description")
    return {
        "id": example_id,
        "name": name.strip(),
        "description": description.strip() if isinstance(description, str) else "",
        "path": path,
    }


def example_projects() -> list[dict]:
    """The usable example projects, in manifest order.

    Each has ``id``, ``name``, ``description`` and ``path`` (the ``.totem``).
    """
    manifest = examples_dir() / MANIFEST_FILENAME
    if not manifest.is_file():
        return []
    try:
        raw = json.loads(manifest.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        logger.exception("Could not read %s", manifest)
        return []
    entries = raw.get("projects") if isinstance(raw, dict) else None
    if not isinstance(entries, list):
        logger.error("%s has no \"projects\" list", manifest)
        return []

    examples, seen = [], set()
    for index, entry in enumerate(entries):
        cleaned = _clean_entry(entry)
        if cleaned is None:
            logger.warning(
                "Skipping example project #%d in %s: needs an id (a-z, 0-9, -), "
                "a name and a .totem file that exists in %s/",
                index + 1,
                manifest,
                PROJECTS_DIRNAME,
            )
            continue
        if cleaned["id"] in seen:
            logger.warning("Skipping duplicate example id %r", cleaned["id"])
            continue
        seen.add(cleaned["id"])
        examples.append(cleaned)
    return examples


def find_example_project(example_id: str) -> dict | None:
    return next((e for e in example_projects() if e["id"] == example_id), None)


def is_shared_example_log(name) -> bool:
    """Whether ``name`` (a storage name or an absolute path) is a shared example log.

    Every place that deletes or rewrites an event log's file asks this first:
    the file belongs to every user's copy of the example, not to one project.
    """
    if not name:
        return False
    text = str(name).replace("\\", "/")
    if text.startswith(f"{SHARED_LOG_DIR}/"):
        return True
    if not os.path.isabs(str(name)):
        return False
    try:
        root = Path(default_storage.path(SHARED_LOG_DIR)).resolve()
        return Path(name).resolve().is_relative_to(root)
    except (OSError, ValueError):
        return False


def shared_example_log(example_id: str, zf, member: str) -> str:
    """The storage name of an example's shared log, unpacked on first use.

    Named after the bundled log's CRC and size, so a changed example file
    gets a new shared log, while copies made from the old one keep theirs.
    """
    info = zf.getinfo(member)
    name = f"{SHARED_LOG_DIR}/{example_id}-{info.CRC:08x}-{info.file_size}.duckdb"
    path = Path(default_storage.path(name))
    with _SHARED_LOG_LOCK:
        if not path.is_file():
            path.parent.mkdir(parents=True, exist_ok=True)
            # Written beside its target and moved into place, so no reader
            # ever opens a half-written log.
            fd, scratch = tempfile.mkstemp(dir=path.parent, suffix=".partial")
            try:
                with os.fdopen(fd, "wb") as target, zf.open(member) as source:
                    shutil.copyfileobj(source, target, 1024 * 1024)
                os.replace(scratch, path)
            except BaseException:
                try:
                    os.remove(scratch)
                except OSError:
                    pass
                raise
    return name


def public_entry(example: dict) -> dict:
    """What the API shows of an example (never its path on the server)."""
    return {
        "id": example["id"],
        "name": example["name"],
        "description": example["description"],
    }
