"""``EventLogViewSet`` — upload, metadata, filtering, discovery and conformance.

The heaviest module in the package: every discovery/conformance algorithm the
frontend can trigger against a stored event log is an ``@action`` here.
"""

import json
import logging
import os
import shutil
import tempfile
import zipfile
from contextlib import contextmanager

import duckdb
from hashlib import sha1

from rest_framework import serializers, status, viewsets
from rest_framework.decorators import action
from rest_framework.permissions import IsAuthenticated
from rest_framework.response import Response
from django.utils.text import slugify
from django.conf import settings
from django.core.cache import cache
from django.core.files import File as DjangoFile
from django.db import transaction
from django.http import FileResponse

from totem_lib.dfg import NewOCDFGDb
from totem_lib import (
    discover_occn,
    extract_occn_input,
    extract_occn_replay_units,
    occn_from_dict,
    occn_replay_fitness,
    occn_to_dict,
)
from totem_lib.totem import (
    conformance_of_totem,
    mlpaDiscovery,
    totemDiscovery_db,
    totem_from_dict,
    totem_to_dict,
)
from totem_lib.process_areas import prepare_db, process_areas_from_aggregates
from totem_lib.ocel import (
    FilterRuleError,
    FilterStack,
    apply_filter_stack,
    build_rule_conditions,
    check_single_select,
    describe_columns,
    import_ocel_db,
    is_advanced_rule,
    normalize_rule,
    sql_rule_statement,
)
from totem_lib.ocel.flat_log import (
    FlatLogMapping,
    FlatLogMappingError,
    check_timestamp_format,
    flat_log_format,
    preview_flat_log,
)
from totem_lib.ocel.event_columns import list_event_columns
from totem_lib.ocpn import (
    DuplicateTransitionLabelError,
    InvalidOCPNError,
    discover_ocpn_db,
    flattened_token_based_replay_db,
)
from totem_lib.ocel.validation import OCELValidationException
from totem_lib.oc_dotted_chart import (
    get_oc_dotted_chart_columns,
    get_oc_dotted_chart_data,
)

from ..models import EventLog, Project, ProjectAsset
from ..serializers import (
    EventLogSerializer,
    OCCNConformanceRequestSerializer,
    OCCNReplayUnitDetailRequestSerializer,
    ProjectAssetSerializer,
    TotemConformanceRequestSerializer,
    OCPNFlattenedReplayRequestSerializer,
)
from ..cache_utils import get_cached_result, set_cached_result
from ..jobs import JobCancelled, cancelled_response, job_scope
from ..examples import (
    example_projects,
    find_example_project,
    is_shared_example_log,
    public_entry,
    shared_example_log,
)
from ..limits import (
    ProjectLimitReached,
    adopt_example_copy,
    check_project_limit,
    create_project,
)
from ..project_bundle import (
    ProjectBundleError,
    build_project_bundle,
    clean_view_settings,
    bundle_filename,
    check_archive_safety,
    read_bundle,
    restore_dashboards,
    restore_images,
    restore_model_assets,
    totem_version,
    unique_display_name,
    unique_project_name,
)
from ..query_refs import QueryReferenceError, resolve_query_references
# Streams a scratch file and deletes it once the response has gone out.
from ..views_ocel_editor import _DeleteOnCloseFile
from totem_lib.progress import Progress
from ._ocel_db import (
    LARGE_LOG_EVENT_LIMIT,
    _OCEL_DB_REGISTRY,
    _OCEL_DB_REGISTRY_LOCK,
    _OCEL_OBJECT_TYPES_REGISTRY,
    _OCEL_TIME_WINDOW_REGISTRY,
    _activities_with_counts,
    _build_ocel_db_from_path,
    _close_ocel_db,
    _filter_shadow,
    _get_ocel_object_types,
    _shadow_log_statistics,
    _get_ocel_time_window,
    _log_time_window,
    _object_types,
    _object_types_with_counts,
    _with_ocel_db,
)
from ._sql_filter import sandboxed_connection, sql_rule_resolver
from ._filters import (
    _has_filter,
    _effective_object_types,
    _excluded_objects_sql,
    _filtered_event_counts,
    _filtered_object_counts,
    _filtered_timestamp_range,
    _fp_from_filter_rules,
    _inline_params,
    _optional_int,
    _parse_filter_params,
    _shadow_filter_stats,
    _should_use_cache,
)
from ._process_view import (
    _parse_process_area_params,
    _process_area_cache_params,
    _serialize_mlpa,
    _serialize_relation_stats,
    _serialize_process_layers,
)
from .dashboards import DashboardViewSet
from .occn import _get_or_discover_base_occn
from .oc_alignment import OCAlignmentActionsMixin
from .ocdfg_conformance import OCDFGConformanceActionsMixin
from .filter_options import FilterOptionsActionsMixin

logger = logging.getLogger(__name__)

# Bounds for the client-supplied discovery watchdog (seconds).
MIN_TIMEOUT_S = 1.0
MAX_TIMEOUT_S = 300.0



# Upper bound on rows returned by the ad-hoc SQL endpoint.
EXECUTE_QUERY_MAX_ROWS = 10_000

# `LARGE_LOG_EVENT_LIMIT` (imported from `_ocel_db`): logs with more events
# get a global time-range filter proposed (see `suggested_time_window`).

# Tables the SQL editor's schema browser lists. Mirrors
# totem_lib/src/totem_lib/ocel/ocel_duckdb.py:create_ocel_schema. Attribute
# columns are VARCHAR whatever the source type was, so numeric work needs an
# explicit cast (e.g. cost::DOUBLE).
QUERY_BROWSER_TABLES = (
    "events",
    "objects",
    "event_object",
    "object_attribute_history",
    "object_relations",
)

# Structural PK/FK hints, read straight off the schema DDL rather than guessed.
QUERY_BROWSER_COLUMN_NOTES = {
    ("events", "event_id"): "PK",
    ("objects", "obj_id"): "PK",
    ("event_object", "event_id"): "FK -> events",
    ("event_object", "obj_id"): "FK -> objects",
    ("object_attribute_history", "obj_id"): "FK -> objects",
    ("object_relations", "source_obj_id"): "FK -> objects",
    ("object_relations", "target_obj_id"): "FK -> objects",
}


@contextmanager
def _sandboxed_query_connection(log_path: str, filter_params: dict | None = None):
    """Yield a DuckDB connection that can only read the given log.

    See ``_sql_filter.sandboxed_connection``: a fresh in-memory instance
    attaches the log READ_ONLY and then switches external access off for
    good.

    With ``filter_params`` (as parsed by ``_parse_filter_params``) a temporary
    ``events`` view holding only the matching events shadows the log's table,
    so user SQL sees the filtered log without knowing about the filter.
    """
    with sandboxed_connection(log_path) as conn:
        fp = filter_params or {}
        if fp.get("rules"):
            _create_rule_filtered_events(conn, fp)
        else:
            view_sql = _filtered_events_view_sql(fp)
            if view_sql:
                conn.execute(view_sql)
        yield conn


def _sql_string_list(values) -> str:
    return ", ".join("'" + str(v).replace("'", "''") + "'" for v in values)


def _filtered_events_view_sql(fp: dict) -> str | None:
    """``CREATE TEMP VIEW events`` statement restricted to the filter, or None.

    DuckDB resolves unqualified names (and ``main.<name>``) in the temp
    catalog before the attached log, so the view shadows ``log.main.events``
    for every query on the connection: plain SELECTs, ``WITH RECURSIVE``,
    stored-query CTEs and the user's own CTEs alike. Views cannot take bound
    parameters, so values are inlined as escaped string literals or ints.
    """
    conditions = []
    if fp.get("activities"):
        conditions.append(f"activity IN ({_sql_string_list(fp['activities'])})")
    if "after" in fp:
        conditions.append(f"timestamp_unix >= {int(fp['after'])}")
    if "before" in fp:
        conditions.append(f"timestamp_unix <= {int(fp['before'])}")
    if fp.get("object_types"):
        conditions.append(
            "event_id IN ("
            "SELECT eo.event_id FROM log.main.event_object eo "
            "JOIN log.main.objects o ON eo.obj_id = o.obj_id "
            f"WHERE o.obj_type IN ({_sql_string_list(fp['object_types'])})"
            ")"
        )
    if fp.get("object_rules"):
        excluded_sql, excluded_params = _excluded_objects_sql(fp["object_rules"], schema="log.main")
        conditions.append(
            "event_id NOT IN ("
            "SELECT x.event_id FROM log.main.event_object x "
            f"WHERE x.obj_id IN ({_inline_params(excluded_sql, excluded_params)})"
            ")"
        )
    if not conditions:
        return None
    return (
        "CREATE TEMP VIEW events AS SELECT * FROM log.main.events "
        f"WHERE {' AND '.join(conditions)}"
    )


def _create_rule_filtered_events(conn, fp: dict) -> None:
    """Shadow ``events`` in a sandbox with the events advanced rules keep.

    The surviving event ids go into a temp table first (a view cannot take
    bound parameters), then the ``events`` view selects them. An event stays
    when it passes the event conditions and — once any object condition is
    set — still has an object that passes all of them, as in the filter
    shadow. SQL rules are inlined: this connection is the sandbox.
    """
    rules = fp["rules"]
    for rule in rules:
        if rule["type"] == "sql":
            for kind in ("objects", "events"):
                clause = rule["params"].get(kind)
                if clause is not None:
                    check_single_select(conn, sql_rule_statement(kind, clause, "log.main"))
    rc = build_rule_conditions(rules, describe_columns(conn, "log.main"), schema="log.main")

    event_conditions, params = [], []
    if fp.get("activities"):
        event_conditions.append("e.activity = ANY(?)")
        params.append(list(fp["activities"]))
    if "after" in fp:
        event_conditions.append("e.timestamp_unix >= ?")
        params.append(int(fp["after"]))
    if "before" in fp:
        event_conditions.append("e.timestamp_unix <= ?")
        params.append(int(fp["before"]))
    event_sql, event_params = rc.event_sql()
    if event_sql:
        event_conditions.append(event_sql)
        params.extend(event_params)
    if fp.get("object_rules"):
        excluded_sql, excluded_params = _excluded_objects_sql(fp["object_rules"], schema="log.main")
        event_conditions.append(
            "e.event_id NOT IN (SELECT x.event_id FROM log.main.event_object x "
            f"WHERE x.obj_id IN ({excluded_sql}))"
        )
        params.extend(excluded_params)

    object_conditions, object_params = [], []
    if fp.get("object_types"):
        object_conditions.append("o.obj_type = ANY(?)")
        object_params.append(list(fp["object_types"]))
    object_sql, rule_object_params = rc.object_sql()
    if object_sql:
        object_conditions.append(object_sql)
        object_params.extend(rule_object_params)
    if object_conditions:
        event_conditions.append(
            "e.event_id IN (SELECT eo.event_id FROM log.main.event_object eo "
            "JOIN log.main.objects o ON o.obj_id = eo.obj_id "
            f"WHERE {' AND '.join(object_conditions)})"
        )
        params.extend(object_params)

    where = " AND ".join(f"({c})" for c in event_conditions) or "TRUE"
    conn.execute(
        "CREATE TEMP TABLE _filtered_event_ids AS "
        f"SELECT e.event_id FROM log.main.events e WHERE {where}",
        params,
    )
    conn.execute(
        "CREATE TEMP VIEW events AS SELECT * FROM log.main.events "
        "WHERE event_id IN (SELECT event_id FROM _filtered_event_ids)"
    )


# Upper bound on sampled points for the dotted chart endpoint.
OC_DOTTED_CHART_MAX_POINTS = 50_000


def _project_name_for_upload(file_name: str, username: str) -> str:
    """Project.name is a CharField(max_length=30).

    SQLite silently stores longer values but PostgreSQL raises DataError
    (→ 500, with the uploaded file already on disk). Keep the user suffix
    and trim the slug so the result always fits.
    """
    limit = Project._meta.get_field("name").max_length
    suffix = f"_{username}"
    return (slugify(file_name)[: max(1, limit - len(suffix))] + suffix)[:limit]


def _remove_file(path):
    """Delete a file, tolerating one that is already gone.

    Never a shared example log: it belongs to every user's copy of that
    example, so deleting one copy must leave it alone.
    """
    if not path or is_shared_example_log(path):
        return
    try:
        os.remove(path)
    except OSError:
        pass


def _project_file_paths(project):
    """Every upload a project owns, so deleting it does not orphan them.

    Cascades take care of the rows; Django never deletes the files behind
    FileFields, so they are collected before the project goes away.
    """
    from ..models import ImageAsset, ImageComponent

    paths = []
    for asset in ImageAsset.objects.filter(project=project):
        if asset.image:
            paths.append(asset.image.path)
    for component in ImageComponent.objects.filter(dashboard__project=project):
        if component.image:
            paths.append(component.image.path)
    return paths


def _claim_storage_name(storage, name, max_length=None):
    """Reserve a free name in ``storage`` by creating an empty file under it.

    ``get_available_name`` only says a name was free when it looked, so two
    uploads converting at once could be handed the same one. Creating the
    file with O_EXCL settles who owns it, and the loser asks again — the same
    dance ``FileSystemStorage._save`` does for the upload itself.
    """
    while True:
        candidate = storage.get_available_name(name, max_length=max_length)
        path = storage.path(candidate)
        try:
            os.close(os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL))
        except FileExistsError:
            continue
        return candidate, path


def _convert_upload_to_duckdb(upload, progress=None, mapping=None, import_report=None):
    """Convert an uploaded OCEL file to DuckDB beside it; return the new name.

    ``progress`` is handed to ``import_ocel_db`` (a ``callback(fraction,
    message)``), so the client can follow — and cancel — the conversion.
    ``mapping`` is the column mapping of a case-centric log (XES, plain CSV)
    chosen in the import dialog; see ``totem_lib.ocel.flat_log``.
    ``import_report`` (a dict) is filled with what a mapped import kept and
    skipped.

    The target must not simply be the upload's name with a `.duckdb`
    extension: Django de-duplicated the upload's name only against files
    that exist, and the `.duckdb` an earlier upload of the same file was
    converted to usually does. Converting into that failed, and the cleanup
    then deleted the other project's log. So the conversion runs in a private
    scratch directory and is moved into storage under a name claimed for it.
    """
    work_dir = tempfile.mkdtemp(prefix=".convert-", dir=os.path.dirname(upload.path))
    try:
        work_path = os.path.join(work_dir, "log.duckdb")
        import_ocel_db(
            upload.path,
            db_path=work_path,
            strict_mode=False,
            progress=progress,
            mapping=mapping,
            import_report=import_report,
        ).close()
        root, _ = os.path.splitext(upload.name)
        name, path = _claim_storage_name(
            upload.storage, root + ".duckdb", max_length=upload.field.max_length
        )
        try:
            os.replace(work_path, path)
        except OSError:
            _remove_file(path)
            raise
        return name
    finally:
        shutil.rmtree(work_dir, ignore_errors=True)


def _discard_upload(event_log):
    """Undo an upload that failed after its row was saved.

    Deletes the row, its project and the file it points at. A row that is
    already gone (``delete()`` clears ``pk``) was cleaned up where it failed;
    its file name may since have been given to a newer upload, so it is left
    alone.
    """
    if event_log is None or event_log.pk is None:
        return
    file_path = event_log.file.path if event_log.file else None
    project = event_log.project
    _close_ocel_db(int(event_log.pk))
    for record in (event_log, project):
        try:
            record.delete()
        except Exception:
            pass
    _remove_file(file_path)


class EventLogViewSet(
    FilterOptionsActionsMixin,
    OCAlignmentActionsMixin,
    OCDFGConformanceActionsMixin,
    viewsets.ModelViewSet,
):
    serializer_class = EventLogSerializer
    permission_classes = [IsAuthenticated]
    # PATCH is allowed only so the `rename` action below can be reached;
    # `partial_update` itself stays closed. The uploaded file is converted,
    # validated and registered in `perform_create` only, so replacing it in
    # place would skip conversion, leave the old file on disk and keep serving
    # the stale DuckDB handle.
    http_method_names = ["get", "post", "patch", "delete", "head", "options"]

    def partial_update(self, request, *args, **kwargs):
        return Response(status=status.HTTP_405_METHOD_NOT_ALLOWED)

    def get_queryset(self):
        # `select_related`: the serializer reads `project.display_name`, which
        # would otherwise cost one extra query per row of the project switcher.
        return EventLog.objects.filter(
            project__users=self.request.user
        ).select_related("project")

    def list(self, request, *args, **kwargs):
        """The user's projects, without their example copies.

        Only the list leaves them out: every other action still reaches them
        through `get_queryset`, so an open example works like any project.
        """
        queryset = self.filter_queryset(
            self.get_queryset().filter(project__example_id="")
        )
        return Response(self.get_serializer(queryset, many=True).data)

    @action(detail=True, methods=["POST"])
    def adopt(self, request, pk=None):
        """Add an example copy to the user's projects, under the name sent.

        Body: ``{"name": "..."}``. Answers with the event log, now without
        ``example_id``, so the client can update the open project in place.
        """
        event_log = self.get_object()
        project = event_log.project
        if not project.example_id:
            return Response(
                {"error": "This project is already one of your projects."},
                status=status.HTTP_400_BAD_REQUEST,
            )
        new_name = (request.data.get("name") or "").strip()
        if not new_name:
            return Response(
                {"error": "Name is required"}, status=status.HTTP_400_BAD_REQUEST
            )
        limit = Project._meta.get_field("display_name").max_length
        if len(new_name) > limit:
            return Response(
                {"error": f"Name must be at most {limit} characters"},
                status=status.HTTP_400_BAD_REQUEST,
            )
        # Fails fast, before a large log is copied for nothing. Checked again
        # under the create lock in `adopt_example_copy`.
        check_project_limit(request.user)

        # The copy has read the example's shared log so far; from now on it is
        # an ordinary project and gets a log of its own, written like an
        # import's (same storage, same naming).
        own_name = own_path = None
        if is_shared_example_log(event_log.file.name):
            storage = event_log.file.storage
            own_name, own_path = _claim_storage_name(
                storage,
                f"{project.name}.duckdb",
                max_length=event_log.file.field.max_length,
            )
            try:
                shutil.copy2(event_log.file.path, own_path)
            except OSError:
                _remove_file(own_path)
                logger.exception("Could not copy the example log of event log %s", event_log.pk)
                return Response(
                    {"error": "The example could not be added to your projects."},
                    status=status.HTTP_500_INTERNAL_SERVER_ERROR,
                )

        try:
            with transaction.atomic():
                adopt_example_copy(project, request.user, new_name)
                if own_name:
                    event_log.file.name = own_name
                    event_log.save(update_fields=["file"])
        except BaseException:
            _remove_file(own_path)
            raise
        if own_name:
            # The registry still holds a connection to the shared log; the next
            # request opens the project's own file instead.
            _close_ocel_db(int(event_log.pk))

        event_log.refresh_from_db()
        return Response(self.get_serializer(event_log).data)

    @action(detail=False, methods=["GET"], url_path="examples")
    def examples(self, request):
        """The example projects shipped with the tool (api/examples.py)."""
        return Response([public_entry(example) for example in example_projects()])

    @action(
        detail=False,
        methods=["POST"],
        url_path=r"examples/(?P<example_id>[a-z0-9-]+)/open",
    )
    def open_example(self, request, example_id=None):
        """Open an example: the user's copy of it, made on the first open.

        A user has one copy per example, so opening it again returns the same
        copy, with whatever filters and layouts they tried in it. Answers with
        ``{"file": ...}``, the event log shaped like the project list's rows.
        """
        example = find_example_project(example_id)
        if example is None:
            return Response(
                {"error": "This example is not available."},
                status=status.HTTP_404_NOT_FOUND,
            )

        existing = (
            self.get_queryset()
            .filter(project__example_id=example_id)
            .order_by("pk")
            .first()
        )
        if existing is not None:
            return Response({"file": self.get_serializer(existing).data})

        work_dir = tempfile.mkdtemp(prefix="totem-example-")
        try:
            with job_scope(request, "Opening example") as job, open(
                example["path"], "rb"
            ) as source:
                return self._import_project_bundle(
                    request, source, work_dir, job, example=example
                )
        except (ProjectBundleError, zipfile.BadZipFile):
            # The shipped file is broken: a packaging mistake, not the user's.
            logger.exception("Example project %r could not be imported", example_id)
            return Response(
                {"error": "This example could not be opened."},
                status=status.HTTP_500_INTERNAL_SERVER_ERROR,
            )
        except JobCancelled:
            return cancelled_response()
        finally:
            shutil.rmtree(work_dir, ignore_errors=True)

    @action(detail=True, methods=["PATCH"])
    def rename(self, request, pk=None):
        """
        Rename the project this event log belongs to. Only accepts `name`.

        The name is stored on the project's `display_name`; `name` stays the
        slug the uploaded file produced because it doubles as a directory
        name for dashboard image uploads.
        """
        event_log = self.get_object()
        new_name = (request.data.get("name") or "").strip()
        if not new_name:
            return Response(
                {"error": "Name is required"}, status=status.HTTP_400_BAD_REQUEST
            )
        limit = Project._meta.get_field("display_name").max_length
        if len(new_name) > limit:
            return Response(
                {"error": f"Name must be at most {limit} characters"},
                status=status.HTTP_400_BAD_REQUEST,
            )

        project = event_log.project
        project.display_name = new_name
        project.save(update_fields=["display_name"])
        return Response(self.get_serializer(event_log).data)

    def perform_destroy(self, instance):
        """
        Delete an event log and the project around it.

        The default implementation drops the row only, which leaves the
        DuckDB file on disk, the project (with its dashboards and assets)
        in the database, and a live read-only connection in the registry —
        the last of which also keeps the file locked on Windows, so deleting
        it later fails.
        """
        user = self.request.user
        project = instance.project

        # A project shared with other people is not ours to delete: step out
        # of it and leave their copy alone. Mirrors `delete_user_data`.
        if project.users.exclude(pk=user.pk).exists():
            project.users.remove(user)
            return

        pk = int(instance.pk)
        file_path = instance.file.path if instance.file else None
        _close_ocel_db(pk)
        instance.delete()
        _remove_file(file_path)

        # A project can in principle hold more than one log; only tear it
        # down once the last one is gone.
        if project.eventlog_set.exists():
            return
        orphaned = _project_file_paths(project)
        project.delete()
        for path in orphaned:
            _remove_file(path)

    def perform_create(self, serializer):

        user = self.request.user if self.request.user.is_authenticated else None

        file_name = serializer.validated_data["file"].name
        project_name = _project_name_for_upload(file_name, user.username if user else "anonymous")

        project = create_project(project_name, user)
        event_log = serializer.save(project=project)

        # Anything that is not DuckDB already is converted, with graceful
        # sanitization of dangling relations, and replaces the upload.
        upload_path = event_log.file.path
        if upload_path.lower().endswith(".duckdb"):
            return
        try:
            converted_name = _convert_upload_to_duckdb(
                event_log.file,
                progress=getattr(self, "_import_progress", None),
                mapping=getattr(self, "_import_mapping", None),
                import_report=getattr(self, "_import_report", None),
            )
        except JobCancelled:
            _discard_upload(event_log)
            raise
        except FlatLogMappingError as e:
            # The user picked the mapping, so say what is wrong with it as is.
            _discard_upload(event_log)
            raise serializers.ValidationError({"error": str(e)})
        except Exception as e:
            _discard_upload(event_log)
            if isinstance(e, OCELValidationException):
                raise
            raise serializers.ValidationError(
                {"error": f"Failed to convert file to DuckDB format: {str(e)}"}
            )
        _remove_file(upload_path)
        event_log.file.name = converted_name
        event_log.save(update_fields=["file"])

    def create(self, request, *args, **kwargs):
        # Before request.data, so a user at the limit does not upload for nothing.
        check_project_limit(request.user)
        serializer = self.get_serializer(data=request.data)
        serializer.is_valid(raise_exception=True)

        # Column mapping of a case-centric log (XES / plain CSV), as JSON.
        # Checked before the conversion so a bad one fails fast.
        mapping = None
        raw_mapping = request.data.get("mapping")
        if raw_mapping:
            try:
                mapping = FlatLogMapping.from_dict(
                    json.loads(raw_mapping) if isinstance(raw_mapping, str) else raw_mapping
                )
            except (ValueError, TypeError) as e:
                message = str(e) if isinstance(e, FlatLogMappingError) else "The column mapping is not valid JSON."
                return Response({"error": message}, status=status.HTTP_400_BAD_REQUEST)
            upload_name = serializer.validated_data["file"].name
            if flat_log_format(upload_name) is None:
                return Response(
                    {"error": "A column mapping only applies to XES, CSV and Excel files."},
                    status=status.HTTP_400_BAD_REQUEST,
                )

        try:
            with job_scope(request, "Importing event log") as job:
                job.report(0.0, "Converting to DuckDB")
                self._import_progress = job.report
                self._import_mapping = mapping
                import_report = {}
                self._import_report = import_report
                try:
                    self.perform_create(serializer)
                finally:
                    self._import_progress = None
                    self._import_mapping = None
                    self._import_report = None
                user_file = serializer.instance

                job.report(None, "Opening database")
                db = _build_ocel_db_from_path(user_file.file.path, strict_mode=False)
                with _OCEL_DB_REGISTRY_LOCK:
                    pk = int(user_file.pk)
                    _OCEL_DB_REGISTRY[pk] = db
                    _OCEL_OBJECT_TYPES_REGISTRY[pk] = tuple(
                        (row["name"], row["count"])
                        for row in _object_types_with_counts(db)
                    )
                    _OCEL_TIME_WINDOW_REGISTRY[pk] = _log_time_window(db, LARGE_LOG_EVENT_LIMIT)
        except JobCancelled:
            _discard_upload(serializer.instance)
            return cancelled_response()
        except ProjectLimitReached:
            raise
        except serializers.ValidationError as e:
            return Response(e.detail, status=status.HTTP_400_BAD_REQUEST)
        except OCELValidationException as e:
            _discard_upload(serializer.instance)
            return Response({"errors": e.errors}, status=status.HTTP_400_BAD_REQUEST)
        except Exception as e:
            _discard_upload(serializer.instance)
            return Response({"error": str(e)}, status=status.HTTP_500_INTERNAL_SERVER_ERROR)

        headers = self.get_success_headers(serializer.data)
        data = dict(serializer.data)
        if import_report:
            # A mapped (XES / plain CSV) import: how many rows were kept and
            # why the others were skipped, so the client can say so.
            data["import_report"] = import_report
        return Response(data, status=status.HTTP_201_CREATED, headers=headers)

    @action(detail=True, methods=["get"], url_path="export-project")
    def export_project(self, request, pk=None):
        """Download this log's whole project as one `.totem` file.

        Reached through the event log because that is how the frontend
        addresses a project everywhere else. Authorization comes from
        `get_object()` against the membership-scoped queryset, so somebody
        else's project is a 404.
        """
        project = self.get_object().project

        # Built into a scratch file and streamed: the event log alone can be
        # hundreds of megabytes, and `FileResponse` removes the file once the
        # response has gone out (`_DeleteOnCloseFile`, views_ocel_editor.py).
        handle, path = tempfile.mkstemp(prefix="totem-export-", suffix=".totem")
        os.close(handle)
        try:
            with job_scope(request, "Exporting project") as job:
                build_project_bundle(
                    project,
                    path,
                    totem_version=totem_version(),
                    progress=job.report,
                )
        except JobCancelled:
            _remove_file(path)
            return cancelled_response()
        except Exception:
            _remove_file(path)
            raise

        response = FileResponse(
            _DeleteOnCloseFile(path),
            as_attachment=True,
            filename=bundle_filename(project),
            content_type="application/zip",
        )
        return response

    # Enough rows for the mapping dialog; the client sends only this much.
    PREVIEW_MAX_BYTES = 8 * 1024 * 1024
    # An Excel file is a zip archive and cannot be read in part, so the
    # client sends all of it; beyond this the preview refuses.
    PREVIEW_MAX_XLSX_BYTES = 200 * 1024 * 1024
    PREVIEW_MAX_ROWS = 100

    @action(detail=False, methods=["post"], url_path="preview")
    def preview(self, request):
        """Columns and first rows of a case-centric log (XES, CSV or Excel).

        The client sends only the start of the file (``file``), the real
        file name (``filename``) and whether it cut the file (``truncated``),
        so a large log is not uploaded twice; an Excel file comes whole,
        with the worksheet to show (``sheet``, optional). Nothing is stored.
        The answer is ``totem_lib.ocel.flat_log.preview_flat_log``'s: columns
        with a suggested role each, the first rows, and ``kind`` —
        ``"ocel_csv"`` when the CSV is an OCEL 2.0 one that needs no mapping.
        """
        upload = request.FILES.get("file")
        if upload is None:
            return Response({"error": "No file was uploaded."}, status=status.HTTP_400_BAD_REQUEST)
        file_name = request.data.get("filename") or upload.name
        fmt = flat_log_format(file_name)
        if fmt is None:
            return Response(
                {"error": "Only XES, CSV and Excel (.xlsx) files can be previewed."},
                status=status.HTTP_400_BAD_REQUEST,
            )
        if fmt == "xlsx":
            if upload.size > self.PREVIEW_MAX_XLSX_BYTES:
                return Response(
                    {"error": "This Excel file is too large to preview. Save the sheet as CSV and import that."},
                    status=status.HTTP_400_BAD_REQUEST,
                )
            # The zip is read in place (from disk once Django spilled it to a
            # temporary file), not copied into memory.
            upload.seek(0)
            data = upload
            truncated = False
        else:
            data = upload.read(self.PREVIEW_MAX_BYTES + 1)
            truncated = (
                str(request.data.get("truncated", "")).lower() in ("1", "true", "yes")
                or len(data) > self.PREVIEW_MAX_BYTES
            )
            data = data[: self.PREVIEW_MAX_BYTES]
        delimiter = request.data.get("delimiter") or None
        if delimiter is not None and len(delimiter) != 1:
            return Response({"error": "The delimiter must be a single character."}, status=status.HTTP_400_BAD_REQUEST)
        encoding = request.data.get("encoding") or None
        sheet = request.data.get("sheet") or None
        try:
            result = preview_flat_log(
                data,
                file_name,
                max_rows=self.PREVIEW_MAX_ROWS,
                truncated=truncated,
                delimiter=delimiter,
                encoding=encoding,
                sheet=sheet,
            )
        except FlatLogMappingError as e:  # an unknown encoding or sheet, a broken workbook
            return Response({"error": str(e)}, status=status.HTTP_400_BAD_REQUEST)
        except Exception as e:  # malformed XML, undecodable gzip, ...
            return Response(
                {"error": f"The file could not be read: {e}"},
                status=status.HTTP_400_BAD_REQUEST,
            )
        if not result["columns"]:
            return Response(
                {"error": "No events were found at the start of the file."},
                status=status.HTTP_400_BAD_REQUEST,
            )
        return Response(result)

    @action(detail=False, methods=["post"], url_path="parse-timestamps")
    def parse_timestamps(self, request):
        """Try a timestamp format on sample values, for the mapping dialog.

        Body: ``{"values": [...], "format": "dd.MM.yyyy HH:mm",
        "timezone": "Europe/Berlin"}`` (``timezone`` optional, UTC by
        default). Answers ``check_timestamp_format``'s ``{"format", "results",
        "ambiguous_with"}``: the format the import would use ("auto" settled
        on one for the column), an ISO string or null per value, and other
        formats that read the values differently (day/month swapped). It is
        the very code the import uses, so what the dialog shows is what the
        import will do.
        """
        values = request.data.get("values")
        fmt = request.data.get("format") or "auto"
        tz = request.data.get("timezone") or None
        if not isinstance(values, list) or not isinstance(fmt, str) or not isinstance(tz, (str, type(None))):
            return Response(
                {"error": "Send 'values' (a list), 'format' and optionally 'timezone' (strings)."},
                status=status.HTTP_400_BAD_REQUEST,
            )
        try:
            return Response(check_timestamp_format(values[:500], fmt, tz))
        except FlatLogMappingError as e:
            return Response({"error": str(e)}, status=status.HTTP_400_BAD_REQUEST)

    @action(detail=False, methods=["post"], url_path="import-project")
    def import_project(self, request):
        """Create a whole project from a `.totem` file.

        Always creates; never merges into an existing project. Everything the
        dashboards reference travels in the same file, so unlike a dashboard
        import this one normally has nothing to report.
        """
        # Before the body is read, so a user at their limit does not upload a
        # large file for nothing. `MaxSizeUploadHandler` caps the body itself.
        check_project_limit(request.user)

        upload = request.FILES.get("file")
        if upload is None:
            return Response(
                {"error": "No file was uploaded."},
                status=status.HTTP_400_BAD_REQUEST,
            )

        work_dir = tempfile.mkdtemp(prefix="totem-import-")
        try:
            with job_scope(request, "Importing project") as job:
                return self._import_project_bundle(request, upload, work_dir, job)
        except ProjectBundleError as exc:
            return Response({"error": str(exc)}, status=status.HTTP_400_BAD_REQUEST)
        except zipfile.BadZipFile:
            return Response(
                {"error": "That file is not a TOTeM project (it is not a valid archive)."},
                status=status.HTTP_400_BAD_REQUEST,
            )
        except JobCancelled:
            return cancelled_response()
        finally:
            shutil.rmtree(work_dir, ignore_errors=True)

    def _import_project_bundle(self, request, upload, work_dir, job, *, example=None):
        """The body of `import_project`, so its error handling stays readable.

        With ``example`` (an entry of `example_projects()`), the project is
        that user's copy of the example: named as the example, flagged with
        its id, and outside the project limit.
        """
        user = request.user

        with zipfile.ZipFile(upload) as zf:
            job.report(0.05, "Reading the file")
            # Everything is validated before a row or a file is written, so a
            # rejected bundle leaves nothing behind to clean up.
            bundle = read_bundle(zf)

            job.report(0.2, "Creating the project")
            if example is not None:
                display_name = example["name"]
                desired = example["id"]
            else:
                display_name = (bundle["project"].get("display_name") or "").strip()
                desired = display_name or os.path.splitext(upload.name or "project")[0]

            warnings = []
            with transaction.atomic():
                project = create_project(
                    unique_project_name(desired),
                    user,
                    enforce_limit=example is None,
                )
                if example is not None:
                    project.example_id = example["id"]
                    # Hidden from the list, so no clash to avoid.
                    project.display_name = display_name[
                        : Project._meta.get_field("display_name").max_length
                    ]
                    project.save(update_fields=["example_id", "display_name"])
                elif display_name:
                    # Suffixed when the user already has a project by that
                    # name, so the switcher does not show two identical rows.
                    project.display_name = unique_display_name(user, display_name)
                # Not stored verbatim: the blob carries the project's global
                # filter, which decides which events every view shows.
                view_settings, settings_warnings = clean_view_settings(
                    bundle["project"].get("view_settings")
                )
                warnings.extend(settings_warnings)
                project.view_settings = view_settings
                project.save(update_fields=["display_name", "view_settings"])

                event_log = None
                if bundle["event_log"] and example is not None:
                    # Every user's copy of an example reads the same log,
                    # stored once on the server; `adopt` gives it its own.
                    job.report(0.35, "Opening the event log")
                    event_log = EventLog.objects.create(
                        project=project,
                        file=shared_example_log(example["id"], zf, bundle["event_log"]),
                    )
                elif bundle["event_log"]:
                    job.report(0.35, "Restoring the event log")
                    event_log = self._restore_event_log(
                        project, zf, bundle["event_log"], work_dir
                    )
                event_log_id = event_log.pk if event_log else None

                job.report(0.6, "Restoring saved models and images")
                _, skipped_models = restore_model_assets(project, bundle["models"], user)
                _, skipped_images = restore_images(project, bundle["images"], zf, user)
                for skipped in skipped_models + skipped_images:
                    warnings.append(
                        {
                            "code": "asset_skipped",
                            "component_name": None,
                            "detail": f"Could not import {skipped}.",
                        }
                    )

                job.report(0.8, "Restoring dashboards")
                warnings.extend(
                    restore_dashboards(
                        project,
                        bundle["dashboards"],
                        zf,
                        user=user,
                        event_log_id=event_log_id,
                        replace_components=lambda dashboard, layout: (
                            DashboardViewSet._replace_components(
                                dashboard, layout, request
                            )
                        ),
                    )
                )

        job.report(1.0, "Done")
        return Response(
            {
                "project": {
                    "id": project.pk,
                    "name": project.name,
                    "display_name": project.display_name,
                },
                "event_log": event_log_id,
                # Serialized exactly as the upload and the project list return
                # it, so the client can select the restored project directly.
                "file": (
                    self.get_serializer(event_log).data if event_log else None
                ),
                "warnings": warnings,
            },
            status=status.HTTP_201_CREATED,
        )

    def _restore_event_log(self, project, zf, member, work_dir):
        """Write the bundled log into storage and register it.

        Streamed through a scratch file rather than read whole: a log can be
        far larger than it is sensible to hold in memory.
        """
        scratch = os.path.join(work_dir, "log.duckdb")
        with zf.open(member) as source, open(scratch, "wb") as target:
            shutil.copyfileobj(source, target, 1024 * 1024)

        event_log = EventLog(project=project)
        with open(scratch, "rb") as handle:
            event_log.file.save(
                f"{project.name}.duckdb", DjangoFile(handle), save=True
            )
        return event_log

    @action(detail=True, methods=["get"])
    def NoE(self, request, pk=None):

        try:
            user_file = self.get_queryset().get(pk=pk)
        except EventLog.DoesNotExist:
            return Response(
                {"error": "File not found"}, status=status.HTTP_404_NOT_FOUND
            )

        # Filter params belong in the cache key: without them a filtered and
        # an unfiltered request would share one entry and serve each other's
        # results.
        fp = _parse_filter_params(request)
        is_filtered = _has_filter(fp)
        cache_params = {f"f_{k}": str(v) for k, v in sorted(fp.items())} if is_filtered else None

        if _should_use_cache(request):
            cached = get_cached_result(user_file, "noe", cache_params)
            if cached is not None:
                return Response(cached, status=status.HTTP_200_OK)

        try:
            with job_scope(request, "Event count") as job, _with_ocel_db(user_file, job) as db:
                job.report(None, "Counting events")
                if "rules" in fp or "object_rules" in fp:
                    processed = _shadow_log_statistics(db, fp)["num_events"]
                else:
                    processed, _ = _filtered_event_counts(fp, db)
        except JobCancelled:
            return cancelled_response()
        except Exception as e:
            return Response(
                {"error": f"Failed to process file: {e}"},
                status=status.HTTP_500_INTERNAL_SERVER_ERROR,
            )

        set_cached_result(user_file, "noe", processed, cache_params)
        return Response(processed, status=status.HTTP_200_OK)

    @action(detail=True, methods=["get"])
    def object_types(self, request, pk=None):
        """Returns the list of object types present in the event log."""
        try:
            user_file = self.get_queryset().get(pk=pk)
        except EventLog.DoesNotExist:
            return Response(
                {"error": "File not found"}, status=status.HTTP_404_NOT_FOUND
            )

        if _should_use_cache(request):
            cached = get_cached_result(user_file, "object_types")
            if cached is not None:
                return Response(cached, status=status.HTTP_200_OK)

        try:
            types = _get_ocel_object_types(user_file)
        except Exception as e:
            return Response(
                {"error": f"Failed to load OCEL: {e}"},
                status=status.HTTP_500_INTERNAL_SERVER_ERROR,
            )

        set_cached_result(user_file, "object_types", types)
        return Response(types, status=status.HTTP_200_OK)

    @action(detail=True, methods=["get"])
    def activities(self, request, pk=None):
        """Returns the sorted list of unique activity names in the event log."""
        try:
            user_file = self.get_queryset().get(pk=pk)
        except EventLog.DoesNotExist:
            return Response({"error": "File not found"}, status=status.HTTP_404_NOT_FOUND)

        try:
            with _with_ocel_db(user_file) as db:
                acts = _activities_with_counts(db)
        except Exception as e:
            return Response({"error": f"Failed to load OCEL: {e}"}, status=status.HTTP_500_INTERNAL_SERVER_ERROR)

        return Response(acts, status=status.HTTP_200_OK)

    @action(detail=True, methods=["get"])
    def event_distribution(self, request, pk=None):
        """Returns event counts bucketed at an auto-selected granularity.

        The granularity is chosen from the log's actual time span so the
        histogram always has a useful number of bars:
          < 3 days   → hourly   (period: "YYYY-MM-DDTHH",  ≤ 72 bars)
          < 90 days  → daily    (period: "YYYY-MM-DD",     ≤ 90 bars)
          < 5 years  → monthly  (period: "YYYY-MM",        ≤ 60 bars)
          ≥ 5 years  → yearly   (period: "YYYY",           one bar per year)

        Response: {"distribution": [...], "granularity": "<level>"}
        """
        try:
            user_file = self.get_queryset().get(pk=pk)
        except EventLog.DoesNotExist:
            return Response({"error": "File not found"}, status=status.HTTP_404_NOT_FOUND)

        try:
            with job_scope(request, "Event distribution") as job, _with_ocel_db(user_file, job) as db:
                job.report(None, "Bucketing events")
                span = db.conn.execute(
                    "SELECT MIN(timestamp_unix), MAX(timestamp_unix) FROM events"
                ).fetchone()

                if span is None or span[0] is None:
                    return Response(
                        {"distribution": [], "granularity": "month"},
                        status=status.HTTP_200_OK,
                    )

                ts_min, ts_max = span
                span_s = max(ts_max - ts_min, 1)

                if span_s < 3 * 86_400:
                    granularity = "hour"
                    fmt = "%Y-%m-%dT%H"
                elif span_s < 90 * 86_400:
                    granularity = "day"
                    fmt = "%Y-%m-%d"
                elif span_s < 5 * 365 * 86_400:
                    granularity = "month"
                    fmt = "%Y-%m"
                else:
                    granularity = "year"
                    fmt = "%Y"

                rows = db.conn.execute(
                    f"""
                    SELECT strftime(to_timestamp(timestamp_unix), '{fmt}') AS period,
                           COUNT(*) AS count
                    FROM events
                    GROUP BY period
                    ORDER BY period
                    """
                ).fetchall()

            distribution = [{"period": r[0], "count": r[1]} for r in rows]
        except JobCancelled:
            return cancelled_response()
        except Exception as e:
            return Response({"error": str(e)}, status=status.HTTP_500_INTERNAL_SERVER_ERROR)

        return Response(
            {"distribution": distribution, "granularity": granularity},
            status=status.HTTP_200_OK,
        )

    @action(detail=True, methods=["post"])
    def apply_filters(self, request, pk=None):
        try:
            user_file = self.get_queryset().get(pk=pk)
        except EventLog.DoesNotExist:
            return Response({"error": "File not found"}, status=status.HTTP_404_NOT_FOUND)

        filters_data = request.data.get("filters", [])

        # Malformed filter definitions are a client error, not a server one.
        try:
            filter_stack = FilterStack.from_dict({"filters": filters_data})
            # Advanced rules are checked strictly (unknown types are still
            # tolerated, see FilterStack.from_dict): this is where a broken
            # rule is reported, every other endpoint just skips it.
            for rule in filter_stack.filters:
                if rule.enabled and is_advanced_rule(rule.type):
                    normalize_rule({"type": rule.type, "params": rule.params})
        except FilterRuleError as e:
            return Response({"error": f"Invalid filter: {e}"}, status=status.HTTP_400_BAD_REQUEST)
        except (ValueError, KeyError, TypeError) as e:
            return Response({"error": f"Invalid filters: {e}"}, status=status.HTTP_400_BAD_REQUEST)

        # Object-level conditions are beyond the library's filter stack; count
        # those in the same filter shadow the analyses read.
        has_object_rules = any(
            isinstance(f, dict) and f.get("enabled", True) and f.get("type") == "object_rules"
            for f in filters_data
        )

        try:
            with job_scope(request, "Applying filter") as job, _with_ocel_db(user_file, job) as db:
                job.report(None, "Counting filtered events and objects")
                if has_object_rules:
                    stats = _shadow_filter_stats(db, _fp_from_filter_rules(filters_data))
                else:
                    _, stats = apply_filter_stack(
                        db,
                        filter_stack,
                        stats_only=True,
                        sql_resolver=sql_rule_resolver(user_file.file.path),
                    )
        except JobCancelled:
            return cancelled_response()
        except FilterRuleError as e:
            # A rule naming a column the log lacks, or SQL that fails.
            return Response({"error": f"Invalid filter: {e}"}, status=status.HTTP_400_BAD_REQUEST)
        except Exception as e:
            return Response({"error": f"Failed to apply filters: {e}"}, status=status.HTTP_500_INTERNAL_SERVER_ERROR)

        return Response({
            "object_percentage":   stats["object_percentage"],
            "object_count_before": stats["object_count_before"],
            "object_count_after":  stats["object_count_after"],
            "event_percentage":    stats["event_percentage"],
            "event_count_before":  stats["event_count_before"],
            "event_count_after":   stats["event_count_after"],
        }, status=status.HTTP_200_OK)

    @action(detail=True, methods=["get"])
    def discover_totem(self, request, pk=None):
        try:
            user_file = self.get_queryset().get(pk=pk)
        except EventLog.DoesNotExist:
            return Response(
                {"error": "File not found"}, status=status.HTTP_404_NOT_FOUND
            )

        fp = _parse_filter_params(request)
        try:
            is_filtered = _has_filter(fp)
            filter_cache_params = {f"f_{k}": str(v) for k, v in sorted(fp.items())} if is_filtered else None

            if _should_use_cache(request):
                cached = get_cached_result(user_file, "discover_totem", filter_cache_params)
                if cached is not None:
                    return Response(cached, status=status.HTTP_200_OK)

            with job_scope(request, "TOTeM discovery") as job, _with_ocel_db(user_file, job) as db:
                job.report(None, "Applying filters")
                with _filter_shadow(db, fp):
                    # Run with tau=0.0 so the frontend can filter the full relation set.
                    totem = totemDiscovery_db(db, tau=0.0, progress=job.report)
            serialized = totem_to_dict(totem)
            
            # Augment with relations_stats for frontend tau filtering
            h_log = getattr(totem, "h_log_cardinalities", {})
            h_event = getattr(totem, "h_event_cardinalities", {})
            h_tr = getattr(totem, "h_temporal_relations", {})
            
            all_pairs = set(h_log.keys()) | set(h_event.keys()) | set(h_tr.keys())
            relations_stats = []
            for t1, t2 in all_pairs:
                log_card = h_log.get((t1, t2), {})
                event_card = h_event.get((t1, t2), {})
                tr_rel = h_tr.get((t1, t2), {})

                lc_total = log_card.get("total", 0)
                ec_total = event_card.get("total", 0)
                tr_total = tr_rel.get("total", 0)

                lc_pct = {k: log_card[k] / lc_total for k in ["0", "1", "0...1", "1..*", "0...*"] if k in log_card and lc_total > 0}
                ec_pct = {k: event_card[k] / ec_total for k in ["0", "1", "0...1", "1..*", "0...*"] if k in event_card and ec_total > 0}
                tr_pct = {k: tr_rel[k] / tr_total for k in ["D", "Di", "I", "Ii", "P"] if k in tr_rel and tr_total > 0}

                relations_stats.append({
                    "from": t1,
                    "to": t2,
                    "lc_total": lc_total,
                    "ec_total": ec_total,
                    "tr_total": tr_total,
                    "lc_percentages": lc_pct,
                    "ec_percentages": ec_pct,
                    "tr_percentages": tr_pct
                })
            
            serialized["relations_stats"] = relations_stats

            set_cached_result(user_file, "discover_totem", serialized, filter_cache_params)
            return Response(serialized, status=status.HTTP_200_OK)
        except JobCancelled:
            return cancelled_response()
        except Exception as e:
            return Response(
                {"error": f"An error occurred during Totem discovery: {e}"},
                status=status.HTTP_500_INTERNAL_SERVER_ERROR,
            )

    @action(detail=True, methods=["post"])
    def totem_conformance(self, request, pk=None):
        """Check one stored TOTeM asset against this event log."""
        request_serializer = TotemConformanceRequestSerializer(data=request.data)
        if not request_serializer.is_valid():
            return Response(
                request_serializer.errors,
                status=status.HTTP_400_BAD_REQUEST,
            )

        try:
            user_file = self.get_queryset().get(pk=pk)
        except EventLog.DoesNotExist:
            return Response(
                {"error": "File not found"},
                status=status.HTTP_404_NOT_FOUND,
            )

        asset_id = request_serializer.validated_data["asset_id"]
        try:
            asset = ProjectAsset.objects.get(
                pk=asset_id,
                project__users=request.user,
            )
        except ProjectAsset.DoesNotExist:
            return Response(
                {"asset_id": "Model asset not found."},
                status=status.HTTP_404_NOT_FOUND,
            )

        if asset.project_id != user_file.project_id:
            return Response(
                {"asset_id": "Model asset must belong to the event log project."},
                status=status.HTTP_400_BAD_REQUEST,
            )
        if asset.asset_type != ProjectAsset.AssetType.TOTEM:
            return Response(
                {"asset_id": "Model asset must have type TOTEM."},
                status=status.HTTP_400_BAD_REQUEST,
            )

        try:
            totem = totem_from_dict(asset.content_json)
        except (TypeError, ValueError) as exc:
            return Response(
                {"asset_id": f"Stored TOTeM model is invalid: {exc}"},
                status=status.HTTP_400_BAD_REQUEST,
            )

        # Conformance runs against the same view of the log the rest of
        # the tool shows: honor an active global filter.
        fp = _parse_filter_params(request)
        try:
            with job_scope(request, "TOTeM conformance") as job, _with_ocel_db(user_file, job) as db:
                job.report(None, "Applying filters")
                with _filter_shadow(db, fp):
                    result = conformance_of_totem(totem, db, progress=job.report)
        except JobCancelled:
            return cancelled_response()
        except Exception as exc:
            return Response(
                {"error": f"Failed to calculate TOTeM conformance: {exc}"},
                status=status.HTTP_500_INTERNAL_SERVER_ERROR,
            )

        return Response(
            {
                "file_id": user_file.pk,
                "asset_id": asset.pk,
                **result.to_dict(),
            },
            status=status.HTTP_200_OK,
        )

    @action(detail=True, methods=["post"])
    def ocpn_flattened_replay(self, request, pk=None):
        """Flattened token-based replay of one stored OCPN asset on this log.

        Every object type of the net is replayed separately (each object is a
        case on the projection of the net onto its type); the token counts are
        returned per object type and per place of the combined net.
        """
        request_serializer = OCPNFlattenedReplayRequestSerializer(data=request.data)
        if not request_serializer.is_valid():
            return Response(
                request_serializer.errors,
                status=status.HTTP_400_BAD_REQUEST,
            )

        try:
            user_file = self.get_queryset().get(pk=pk)
        except EventLog.DoesNotExist:
            return Response(
                {"error": "File not found"},
                status=status.HTTP_404_NOT_FOUND,
            )

        asset_id = request_serializer.validated_data["asset_id"]
        try:
            asset = ProjectAsset.objects.get(
                pk=asset_id,
                project__users=request.user,
            )
        except ProjectAsset.DoesNotExist:
            return Response(
                {"asset_id": "Model asset not found."},
                status=status.HTTP_404_NOT_FOUND,
            )
        if asset.project_id != user_file.project_id:
            return Response(
                {"asset_id": "Model asset must belong to the event log project."},
                status=status.HTTP_400_BAD_REQUEST,
            )
        if asset.asset_type != ProjectAsset.AssetType.OCPN:
            return Response(
                {"asset_id": "Model asset must have type OCPN."},
                status=status.HTTP_400_BAD_REQUEST,
            )

        model = asset.content_json
        fp = _parse_filter_params(request)
        try:
            with job_scope(request, "OCPN flattened replay") as job, _with_ocel_db(user_file, job) as db:
                job.report(None, "Applying filters")
                with _filter_shadow(db, fp):
                    result = flattened_token_based_replay_db(
                        model, db, progress=job.report
                    )
        except JobCancelled:
            return cancelled_response()
        except (DuplicateTransitionLabelError, InvalidOCPNError) as exc:
            return Response(
                {"error": str(exc), "asset_id": str(exc)},
                status=status.HTTP_400_BAD_REQUEST,
            )
        except Exception as exc:
            return Response(
                {"error": f"Failed to calculate the OCPN flattened replay: {exc}"},
                status=status.HTTP_500_INTERNAL_SERVER_ERROR,
            )

        return Response(
            {
                "file_id": user_file.pk,
                "asset_id": asset.pk,
                "asset_name": asset.name,
                "model": model,
                **result.to_dict(),
            },
            status=status.HTTP_200_OK,
        )

    @staticmethod
    def _resolve_occn_asset(request, user_file, asset_id):
        """Load an OCCN asset the user may use with ``user_file``.

        Returns ``(asset, occn, None)`` or ``(None, None, error_response)``.
        """
        try:
            asset = ProjectAsset.objects.get(
                pk=asset_id,
                project__users=request.user,
            )
        except ProjectAsset.DoesNotExist:
            return None, None, Response(
                {"asset_id": "Model asset not found."},
                status=status.HTTP_404_NOT_FOUND,
            )

        if asset.project_id != user_file.project_id:
            return None, None, Response(
                {"asset_id": "Model asset must belong to the event log project."},
                status=status.HTTP_400_BAD_REQUEST,
            )
        if asset.asset_type != ProjectAsset.AssetType.OCCN:
            return None, None, Response(
                {"asset_id": "Model asset must have type OCCN."},
                status=status.HTTP_400_BAD_REQUEST,
            )

        try:
            occn = occn_from_dict(asset.content_json)
        except (AssertionError, TypeError, ValueError) as exc:
            return None, None, Response(
                {"asset_id": f"Stored OCCN model is invalid: {exc}"},
                status=status.HTTP_400_BAD_REQUEST,
            )
        return asset, occn, None

    @staticmethod
    def _replay_unit_request_error(db, validated):
        """Validate strategy options against the loaded log (400 response or None)."""
        leading_object_type = validated.get("leading_object_type")
        if leading_object_type is not None and leading_object_type not in _object_types(db):
            return Response(
                {"leading_object_type": "Object type does not exist in the event log."},
                status=status.HTTP_400_BAD_REQUEST,
            )
        execution_column = validated.get("execution_column")
        if execution_column is not None and execution_column not in list_event_columns(db.conn):
            return Response(
                {
                    "execution_column": (
                        "Column does not exist on the events table of the event log."
                    )
                },
                status=status.HTTP_400_BAD_REQUEST,
            )
        return None

    @staticmethod
    def _extract_replay_units(db, validated, occn):
        """Run replay-unit extraction with the validated strategy options."""
        return extract_occn_replay_units(
            db,
            strategy=validated["replay_unit_strategy"],
            leading_object_type=validated.get("leading_object_type"),
            execution_column=validated.get("execution_column"),
            object_types=(
                sorted(occn.object_types)
                if validated.get("restrict_to_model_object_types")
                else None
            ),
        )

    @action(detail=True, methods=["post"])
    def occn_conformance(self, request, pk=None):
        """Check one stored OCCN asset against this event log."""
        request_serializer = OCCNConformanceRequestSerializer(data=request.data)
        if not request_serializer.is_valid():
            return Response(
                request_serializer.errors,
                status=status.HTTP_400_BAD_REQUEST,
            )

        try:
            user_file = self.get_queryset().get(pk=pk)
        except EventLog.DoesNotExist:
            return Response(
                {"error": "File not found"},
                status=status.HTTP_404_NOT_FOUND,
            )

        validated = request_serializer.validated_data
        asset, occn, error = self._resolve_occn_asset(
            request, user_file, validated["asset_id"]
        )
        if error is not None:
            return error

        replay_unit_strategy = validated["replay_unit_strategy"]
        leading_object_type = validated.get("leading_object_type")
        execution_column = validated.get("execution_column")
        max_states = validated["max_states"]
        fp = _parse_filter_params(request)
        try:
            with job_scope(request, "OCCN conformance") as job:
                try:
                    with _with_ocel_db(user_file, job) as db:
                        job.report(None, "Extracting replay units")
                        with _filter_shadow(db, fp):
                            error = self._replay_unit_request_error(db, validated)
                            if error is not None:
                                return error
                            replay_units = self._extract_replay_units(db, validated, occn)
                except JobCancelled:
                    raise
                except Exception as exc:
                    return Response(
                        {"error": f"Failed to extract OCCN replay units: {exc}"},
                        status=status.HTTP_500_INTERNAL_SERVER_ERROR,
                    )

                try:
                    job.report(None, "Replaying executions")
                    result = occn_replay_fitness(
                        occn,
                        replay_units,
                        max_states=max_states,
                    )
                except JobCancelled:
                    raise
                except Exception as exc:
                    return Response(
                        {"error": f"Failed to calculate OCCN conformance: {exc}"},
                        status=status.HTTP_500_INTERNAL_SERVER_ERROR,
                    )
        except JobCancelled:
            return cancelled_response()

        return Response(
            {
                "file_id": user_file.pk,
                "asset_id": asset.pk,
                "replay_unit_strategy": replay_unit_strategy,
                "leading_object_type": leading_object_type,
                "execution_column": execution_column,
                "restrict_to_model_object_types": bool(
                    validated.get("restrict_to_model_object_types")
                ),
                "max_states": max_states,
                **result.to_dict(),
            },
            status=status.HTTP_200_OK,
        )

    @action(detail=True, methods=["get"])
    def occn_replay_unit_detail(self, request, pk=None):
        """Return one bounded event page for a derived OCCN replay unit."""
        request_serializer = OCCNReplayUnitDetailRequestSerializer(
            data=request.query_params
        )
        if not request_serializer.is_valid():
            return Response(
                request_serializer.errors,
                status=status.HTTP_400_BAD_REQUEST,
            )

        try:
            user_file = self.get_queryset().get(pk=pk)
        except EventLog.DoesNotExist:
            return Response(
                {"error": "File not found"},
                status=status.HTTP_404_NOT_FOUND,
            )

        validated = request_serializer.validated_data
        replay_unit_strategy = validated["replay_unit_strategy"]
        leading_object_type = validated.get("leading_object_type")
        occn = None
        if validated.get("restrict_to_model_object_types"):
            # The projection needs the model; the serializer guarantees the
            # asset id is present in that case.
            _asset, occn, error = self._resolve_occn_asset(
                request, user_file, validated["asset_id"]
            )
            if error is not None:
                return error
        fp = _parse_filter_params(request)
        try:
            with _with_ocel_db(user_file) as db:
                with _filter_shadow(db, fp):
                    error = self._replay_unit_request_error(db, validated)
                    if error is not None:
                        return error
                    replay_units = self._extract_replay_units(db, validated, occn)
        except Exception as exc:
            return Response(
                {"error": f"Failed to extract OCCN replay units: {exc}"},
                status=status.HTTP_500_INTERNAL_SERVER_ERROR,
            )

        unit_id = validated["unit_id"]
        replay_unit = next(
            (unit for unit in replay_units if unit.unit_id == unit_id),
            None,
        )
        if replay_unit is None:
            return Response(
                {"unit_id": "Replay unit not found."},
                status=status.HTTP_404_NOT_FOUND,
            )

        offset = request_serializer.validated_data["offset"]
        limit = request_serializer.validated_data["limit"]
        total_count = len(replay_unit.events)
        event_page = replay_unit.events[offset : offset + limit]
        returned_count = len(event_page)
        has_previous = offset > 0 and total_count > 0
        has_next = offset + returned_count < total_count
        last_page_offset = (
            ((total_count - 1) // limit) * limit if total_count > 0 else 0
        )

        return Response(
            {
                "file_id": user_file.pk,
                "unit_id": replay_unit.unit_id,
                "replay_unit_strategy": replay_unit_strategy,
                "leading_object_type": leading_object_type,
                "execution_column": validated.get("execution_column"),
                "event_count": total_count,
                "object_types": list(replay_unit.object_types),
                "pagination": {
                    "offset": offset,
                    "limit": limit,
                    "returned_count": returned_count,
                    "total_count": total_count,
                    "has_previous": has_previous,
                    "has_next": has_next,
                    "previous_offset": (
                        min(max(0, offset - limit), last_page_offset)
                        if has_previous
                        else None
                    ),
                    "next_offset": offset + limit if has_next else None,
                },
                "events": [
                    {
                        "event_index": offset + index,
                        **event.to_dict(),
                    }
                    for index, event in enumerate(event_page)
                ],
            },
            status=status.HTTP_200_OK,
        )

    @action(detail=True, methods=["get"])
    def discover_mlpa(self, request, pk=None):
        """API endpoint to perform MLPA discovery on a given event log.
        It applies totem discovery first, then MLPA discovery."""
        try:
            user_file = self.get_queryset().get(pk=pk)
        except EventLog.DoesNotExist:
            return Response(
                {"error": "File not found"}, status=status.HTTP_404_NOT_FOUND
            )

        fp = _parse_filter_params(request)
        try:
            is_filtered = _has_filter(fp)

            # `discover_mlpa` keys on the file alone — it takes no parameters.
            # A filtered request bypasses the cache entirely so it never serves
            # or stores unfiltered results under that key.
            if not is_filtered and _should_use_cache(request):
                cached = get_cached_result(user_file, "discover_mlpa")
                # Older entries predate the per-arc hover statistics.
                if cached is not None and "relation_stats" in cached:
                    return Response(cached, status=status.HTTP_200_OK)

            with job_scope(request, "Process areas (MLPA)") as job:
                progress = Progress(job.report)
                with _with_ocel_db(user_file, job) as db:
                    job.report(None, "Applying filters")
                    with _filter_shadow(db, fp):
                        totem = totemDiscovery_db(db, progress=progress.sub(0.0, 0.85))
                # mlpaDiscovery operates on the Totem object (no DB access),
                # so it can run outside the per-file lock.
                progress.report(0.9, "Layering object types")
                process_view = mlpaDiscovery(totem)
                serialized = _serialize_mlpa(process_view, totem)

            if not is_filtered:
                set_cached_result(user_file, "discover_mlpa", serialized)
            return Response(serialized, status=status.HTTP_200_OK)
        except JobCancelled:
            return cancelled_response()
        except Exception as e:
            return Response(
                {"error": f"An error occurred during Totem and MLPA discovery: {e}"},
                status=status.HTTP_500_INTERNAL_SERVER_ERROR,
            )

    @action(detail=True, methods=["get"])
    def discover_process_areas(self, request, pk=None):
        """
        Advanced resource-based process area discovery (thesis section 4.1).

        Same response schema as `discover_mlpa` — only the engine that decides
        the layering differs, so the frontend can switch between the two by
        changing the URL and nothing else.

        Query parameters: `w_temporal`, `w_cardinality`, `w_divergence`,
        `alpha`, `beta`.
        """
        try:
            user_file = self.get_queryset().get(pk=pk)
        except EventLog.DoesNotExist:
            return Response(
                {"error": "File not found"}, status=status.HTTP_404_NOT_FOUND
            )

        try:
            params = _parse_process_area_params(request.query_params)
        except ValueError as e:
            return Response({"error": str(e)}, status=status.HTTP_400_BAD_REQUEST)

        fp = _parse_filter_params(request)
        try:
            is_filtered = _has_filter(fp)

            # Every parameter is part of the key. Filter params are included so
            # filtered and unfiltered results occupy separate cache entries.
            cache_params = _process_area_cache_params(params)
            if is_filtered:
                cache_params = {**cache_params, **{f"f_{k}": str(v) for k, v in fp.items()}}

            use_full_cache = _should_use_cache(request)
            if use_full_cache:
                cached = get_cached_result(
                    user_file, "discover_process_areas", cache_params
                )
                # Older entries predate the per-arc hover statistics.
                if cached is not None and "relation_stats" in cached:
                    return Response(cached, status=status.HTTP_200_OK)

            # Two-tier cache. Preparation reads the log and depends only on it;
            # the weights and alpha/beta only affect scoring and the ILP solve.
            # Caching the two separately turns a slider change into a solve
            # instead of a full rediscovery.
            # When a filter is active, tier caches hold unfiltered data — skip them.
            use_tier_cache = use_full_cache and not is_filtered
            aggregates = (
                get_cached_result(user_file, "process_area_prep") if use_tier_cache else None
            )
            totem_data = (
                get_cached_result(user_file, "discover_totem_raw") if use_tier_cache else None
            )
            # Entries cached before the hover statistics existed lack them;
            # rediscover once rather than serve arcs without their numbers.
            if totem_data is not None and "relation_stats" not in totem_data:
                totem_data = None

            with job_scope(request, "Process areas") as job:
                progress = Progress(job.report)
                if aggregates is None or totem_data is None:
                    with _with_ocel_db(user_file, job) as db:
                        job.report(None, "Applying filters")
                        with _filter_shadow(db, fp):
                            if aggregates is None:
                                aggregates = prepare_db(db, progress=progress.sub(0.0, 0.4))
                                if use_tier_cache:
                                    set_cached_result(user_file, "process_area_prep", aggregates)
                            if totem_data is None:
                                discovered = totemDiscovery_db(
                                    db, progress=progress.sub(0.4, 0.8)
                                )
                                totem_data = {
                                    **totem_to_dict(discovered),
                                    "relation_stats": _serialize_relation_stats(
                                        discovered
                                    ),
                                }
                                if use_tier_cache:
                                    set_cached_result(
                                        user_file, "discover_totem_raw", totem_data
                                    )

                progress.report(0.85, "Solving the layering")
                process_view = process_areas_from_aggregates(
                    aggregates,
                    weights=params["weights"],
                    alpha=params["alpha"],
                    beta=params["beta"],
                )

            serialized = {
                "layers": _serialize_process_layers(process_view),
                "tempgraph": totem_data["tempgraph"],
                "type_relations": totem_data["type_relations"],
                "all_event_types": totem_data["all_event_types"],
                "object_type_to_event_types": totem_data["object_type_to_event_types"],
                "relation_stats": totem_data.get("relation_stats", []),
            }

            set_cached_result(
                user_file, "discover_process_areas", serialized, cache_params
            )
            return Response(serialized, status=status.HTTP_200_OK)
        except JobCancelled:
            return cancelled_response()
        except Exception as e:
            return Response(
                {"error": f"An error occurred during process area discovery: {e}"},
                status=status.HTTP_500_INTERNAL_SERVER_ERROR,
            )

    @action(detail=True, methods=["get"])
    def discover_ocpn(self, request, pk=None):
        """Discovers an Object-Centric Petri Net from the event log.

        Runs the DuckDB-backed OCPN discovery of totem_lib (inductive
        miner per object type + merge, following van der Aalst & Berti).
        Query params:
          - timeout_s: abort with HTTP 408 after this many seconds
            (default 30; <= 0 disables the timeout).
          - object_types: optional comma-separated subset of object types.
        Returns the OCPN in the "format: ocpn" JSON exchange format.
        """
        try:
            user_file = self.get_queryset().get(pk=pk)
        except EventLog.DoesNotExist:
            return Response({"error": "File not found"}, status=status.HTTP_404_NOT_FOUND)

        try:
            timeout_s = float(request.query_params.get("timeout_s", "30.0"))
            if timeout_s != timeout_s:  # NaN
                raise ValueError("timeout_s must be a number")
            # Clamp server-side: <= 0 used to disable the watchdog entirely,
            # which let one request pin a worker indefinitely.
            timeout_s = min(max(timeout_s, MIN_TIMEOUT_S), MAX_TIMEOUT_S)
        except (TypeError, ValueError):
            timeout_s = 30.0

        fp = _parse_filter_params(request)
        is_filtered = _has_filter(fp)

        raw_object_types = request.query_params.get("object_types")
        object_type_filter = None
        if raw_object_types:
            object_type_filter = sorted(
                t.strip() for t in raw_object_types.split(",") if t.strip()
            ) or None

        # The discovered model only depends on the log and the selected
        # object types, not on the timeout budget — cache accordingly.
        types_key = ",".join(object_type_filter) if object_type_filter else "all"
        if is_filtered:
            filter_suffix = sha1(json.dumps(fp, sort_keys=True).encode()).hexdigest()[:8]
            cache_key = f"ocpn_discovery_{user_file.pk}_{sha1(types_key.encode()).hexdigest()}_{filter_suffix}"
        else:
            cache_key = f"ocpn_discovery_{user_file.pk}_{sha1(types_key.encode()).hexdigest()}"
        cached_result = cache.get(cache_key)
        if cached_result:
            return Response(cached_result, status=status.HTTP_200_OK)

        try:
            with job_scope(request, "Petri net discovery") as job, _with_ocel_db(user_file, job) as db:
                job.report(None, "Applying filters")
                with _filter_shadow(db, fp):
                    model = discover_ocpn_db(
                        db,
                        object_types=object_type_filter,
                        timeout_s=timeout_s,
                        name=os.path.splitext(os.path.basename(user_file.file.name))[0],
                        progress=job.report,
                    )
        except JobCancelled:
            return cancelled_response()
        except TimeoutError as e:
            return Response(
                {
                    "error": str(e),
                    "code": "timeout",
                    "timeout_s": timeout_s,
                    "hint": "Increase the timeout or restrict the discovery "
                            "to fewer object types.",
                },
                status=status.HTTP_408_REQUEST_TIMEOUT,
            )
        except Exception as e:
            return Response(
                {"error": f"An error occurred during OCPN discovery: {e}"},
                status=status.HTTP_500_INTERNAL_SERVER_ERROR,
            )

        result = {"ocpn": model}
        cache.set(cache_key, result, timeout=3600)
        return Response(result, status=status.HTTP_200_OK)

    @staticmethod
    def _occn_content_json(occn):
        """Canonical asset JSON for a (possibly discovered) OCCN.

        ``occn_to_dict`` maps non-positive marker keys (older discovered nets
        numbered key groups from 0) to positive ones group-wise, preserving
        which markers share a key. It does not mutate the net, which may live
        in the shared discovery cache.
        """
        return occn_to_dict(occn)

    @action(detail=True, methods=["post"])
    def save_discovered_model(self, request, pk=None):
        """Discover a model from this event log and store it as a project asset.

        Body: ``{"name": str, "model_type": "TOTEM"|"OCCN"|"OCPN"|"OCDFG",
        "params": {...}}`` where ``params`` carries the discovery settings the
        requesting component currently uses:

        - TOTEM: ``tau`` (float in [0, 1], default 0.0)
        - OCCN:  ``relative_occurrence_threshold`` (float in [0, 1]),
                 ``object_types`` (list of strings, empty = all)
        - OCPN:  ``timeout_s`` (float), ``object_types``
        - OCDFG: ``object_types``

        OCDFG, OCPN and TOTEM may instead send ``content_json``: the canonical
        JSON of the model the component shows (``ocdfg`` / ``ocpn`` /
        ``totem``; hidden types, slider cut-offs, τ and the filters already
        applied). It is stored as sent, after the regular asset validation, so
        the asset is exactly what the user saw; ``params`` then only records
        the view state for traceability. (OCCN components show a display
        form, not the canonical one: they are always discovered here.)

        The filter (query params ``after`` / ``before`` / ``activities`` /
        ``object_types``) is the one the component's read request uses: the
        global filter when enabled, intersected with the component's local
        filter. It is applied exactly like on the corresponding read
        endpoints, so the stored model matches what the component displays.

        Discovery reuses the same caches as the corresponding read endpoints,
        so saving right after viewing a discovered model is cheap. The
        resulting canonical JSON is validated and stored through the regular
        project-asset serializer (name uniqueness included).
        """
        try:
            user_file = self.get_queryset().get(pk=pk)
        except EventLog.DoesNotExist:
            return Response(
                {"error": "File not found"}, status=status.HTTP_404_NOT_FOUND
            )

        name = request.data.get("name")
        model_type = request.data.get("model_type")
        params = request.data.get("params") or {}
        if not isinstance(params, dict):
            return Response(
                {"error": "params must be an object"},
                status=status.HTTP_400_BAD_REQUEST,
            )
        if model_type not in ProjectAsset.AssetType.values:
            return Response(
                {"error": "Unsupported model_type"},
                status=status.HTTP_400_BAD_REQUEST,
            )

        shown_content = request.data.get("content_json")
        if shown_content is not None:
            if model_type not in (
                ProjectAsset.AssetType.OCDFG,
                ProjectAsset.AssetType.OCPN,
                ProjectAsset.AssetType.TOTEM,
            ):
                return Response(
                    {"error": "content_json is only accepted for OC-DFG, OCPN and TOTeM"},
                    status=status.HTTP_400_BAD_REQUEST,
                )
            if not isinstance(shown_content, dict):
                return Response(
                    {"error": "content_json must be an object"},
                    status=status.HTTP_400_BAD_REQUEST,
                )

        fp = _parse_filter_params(request)
        is_filtered = bool(fp)
        fp_non_types = {k: v for k, v in fp.items() if k != "object_types"}

        if shown_content is not None:
            # The model as the component shows it: stored as is (validated by
            # the serializer), no new discovery. An OC-DFG carries the asset's
            # name, as a discovered one does.
            if model_type == ProjectAsset.AssetType.OCDFG:
                shown_content = {**shown_content, "name": name or "Discovered OC-DFG"}
            return self._store_discovered_model(
                request,
                user_file,
                name,
                model_type,
                shown_content,
                params,
                fp,
                saved_from="view",
            )

        object_type_filter = None
        raw_object_types = params.get("object_types")
        if isinstance(raw_object_types, list):
            object_type_filter = sorted(
                t.strip() for t in raw_object_types if isinstance(t, str) and t.strip()
            ) or None
        elif isinstance(raw_object_types, str) and raw_object_types.strip():
            object_type_filter = sorted(
                t.strip() for t in raw_object_types.split(",") if t.strip()
            ) or None

        # The component only ever shows types inside the global filter, so the
        # effective selection is the intersection (empty intersection => the
        # global filter wins), matching what the read endpoints do.
        object_type_filter = _effective_object_types(
            object_type_filter, fp.get("object_types")
        )

        try:
            if model_type == ProjectAsset.AssetType.TOTEM:
                try:
                    tau = float(params.get("tau", 0.0))
                except (TypeError, ValueError):
                    tau = 0.0
                tau = min(1.0, max(0.0, tau))
                with _with_ocel_db(user_file) as db:
                    with _filter_shadow(db, fp):
                        totem = totemDiscovery_db(db, tau=tau)
                content_json = totem_to_dict(totem)

            elif model_type == ProjectAsset.AssetType.OCCN:
                try:
                    threshold = float(params.get("relative_occurrence_threshold", 0.0))
                except (TypeError, ValueError):
                    threshold = 0.0
                threshold = min(1.0, max(0.0, threshold))
                # Mirror the OCCN read endpoint: object types go through the
                # discovery parameters; time/activity filters need a fresh
                # discovery over the filter shadow (the shared base cache is
                # keyed only by file + object types).
                if is_filtered:
                    parameters = (
                        {"object_types": object_type_filter}
                        if object_type_filter
                        else None
                    )
                    with _with_ocel_db(user_file) as db:
                        with _filter_shadow(db, fp_non_types):
                            occn_input = extract_occn_input(db)
                    base_occn = discover_occn(
                        occn_input,
                        relativeOccuranceThreshold=0.0,
                        parameters=parameters,
                    )
                else:
                    base_occn = _get_or_discover_base_occn(user_file, object_type_filter)
                if base_occn is None:
                    return Response(
                        {"error": "Failed to discover OCCN"},
                        status=status.HTTP_500_INTERNAL_SERVER_ERROR,
                    )
                occn = (
                    base_occn.apply_relative_occurrence_threshold(threshold)
                    if threshold > 0
                    else base_occn
                )
                content_json = self._occn_content_json(occn)

            elif model_type == ProjectAsset.AssetType.OCPN:
                try:
                    timeout_s = float(params.get("timeout_s", 30.0))
                    if timeout_s != timeout_s:  # NaN
                        raise ValueError("timeout_s must be a number")
                    # Clamp server-side: <= 0 used to disable the watchdog entirely,
                    # which let one request pin a worker indefinitely.
                    timeout_s = min(max(timeout_s, MIN_TIMEOUT_S), MAX_TIMEOUT_S)
                except (TypeError, ValueError):
                    timeout_s = 30.0
                # Same cache key as discover_ocpn (including the filter
                # suffix), so a save right after viewing reuses the
                # already-discovered net — filtered and unfiltered runs never
                # share an entry.
                types_key = ",".join(object_type_filter) if object_type_filter else "all"
                ocpn_cache_key = (
                    f"ocpn_discovery_{user_file.pk}_{sha1(types_key.encode()).hexdigest()}"
                )
                if is_filtered:
                    filter_suffix = sha1(
                        json.dumps(fp, sort_keys=True).encode()
                    ).hexdigest()[:8]
                    ocpn_cache_key = f"{ocpn_cache_key}_{filter_suffix}"
                cached_result = cache.get(ocpn_cache_key)
                if cached_result and cached_result.get("ocpn"):
                    content_json = cached_result["ocpn"]
                else:
                    with _with_ocel_db(user_file) as db:
                        with _filter_shadow(db, fp):
                            content_json = discover_ocpn_db(
                                db,
                                object_types=object_type_filter,
                                timeout_s=timeout_s,
                                name=os.path.splitext(
                                    os.path.basename(user_file.file.name)
                                )[0],
                            )
                    cache.set(ocpn_cache_key, {"ocpn": content_json}, timeout=3600)

            else:  # OCDFG
                with _with_ocel_db(user_file) as db:
                    # Mirror the new-ocdfg read endpoint: object types go
                    # through the library parameter, the rest through the
                    # filter shadow.
                    with _filter_shadow(db, fp_non_types):
                        graph = NewOCDFGDb.from_ocel_db(
                            db, object_types=object_type_filter
                        )
                object_types = set()
                activities = []
                for node in graph.nodes:
                    node_id = str(node)
                    if node_id.startswith("__start__:") or node_id.startswith("__end__:"):
                        object_types.add(node_id.split(":", 1)[1])
                    else:
                        activities.append(node_id)
                edges = []
                seen_edges = set()
                for source, target, data in graph.edges(data=True):
                    object_type = data.get("objtype") or data.get("object_type")
                    if not object_type:
                        continue
                    key = (str(source), str(target), str(object_type))
                    if key in seen_edges:
                        continue
                    seen_edges.add(key)
                    object_types.add(str(object_type))
                    edges.append(
                        {
                            "source": str(source),
                            "target": str(target),
                            "object_type": str(object_type),
                        }
                    )
                edges.sort(
                    key=lambda e: (e["source"], e["target"], e["object_type"])
                )
                content_json = {
                    "schema": "ocdfg",
                    "version": 1,
                    "name": name or "Discovered OC-DFG",
                    "object_types": sorted(object_types),
                    "activities": sorted(activities),
                    "edges": edges,
                }
        except TimeoutError as e:
            return Response(
                {"error": str(e), "code": "timeout"},
                status=status.HTTP_408_REQUEST_TIMEOUT,
            )
        except Exception as e:
            return Response(
                {"error": f"Model discovery failed: {e}"},
                status=status.HTTP_500_INTERNAL_SERVER_ERROR,
            )

        return self._store_discovered_model(
            request, user_file, name, model_type, content_json, params, fp
        )

    @staticmethod
    def _store_discovered_model(
        request, user_file, name, model_type, content_json, params, fp, saved_from=None
    ):
        """Validate and store a model of ``save_discovered_model`` as a project asset."""
        serializer = ProjectAssetSerializer(
            data={
                "project": user_file.project_id,
                "name": name,
                "asset_type": model_type,
                "content_json": content_json,
                "metadata": {
                    "source": "discovery",
                    "event_log_id": user_file.pk,
                    "params": params,
                    # "view": the graph as the component showed it, not re-mined.
                    **({"saved_from": saved_from} if saved_from else {}),
                    # Traceability: the filter the model was mined under (the
                    # global one, intersected with the component's local one).
                    **({"global_filter": fp} if fp else {}),
                },
            },
            context={"request": request},
        )
        if not serializer.is_valid():
            return Response(serializer.errors, status=status.HTTP_400_BAD_REQUEST)
        serializer.save()
        return Response(serializer.data, status=status.HTTP_201_CREATED)

    @action(detail=True, methods=["get"])
    def statistics(self, request, pk=None):
        """Returns basic statistics of the event log."""
        try:
            user_file = self.get_queryset().get(pk=pk)
        except EventLog.DoesNotExist:
            return Response(
                {"error": "File not found"}, status=status.HTTP_404_NOT_FOUND
            )

        fp = _parse_filter_params(request)
        try:
            is_filtered = _has_filter(fp)
            filter_cache_params = {f"f_{k}": str(v) for k, v in sorted(fp.items())} if is_filtered else None

            if _should_use_cache(request):
                cached = get_cached_result(user_file, "statistics", filter_cache_params)
                if cached is not None:
                    return Response(cached, status=status.HTTP_200_OK)

            with job_scope(request, "Log statistics") as job, _with_ocel_db(user_file, job) as db:
                job.report(None, "Counting events and objects")
                if "rules" in fp or "object_rules" in fp:
                    # Advanced rules and object conditions only exist as
                    # conditions of the shadow.
                    result = _shadow_log_statistics(db, fp)
                else:
                    num_events, num_unique_activities = _filtered_event_counts(fp, db)
                    num_objects, num_object_types = _filtered_object_counts(fp, db)
                    earliest_timestamp, newest_timestamp = _filtered_timestamp_range(fp, db)
                    result = {
                        "num_events": num_events,
                        "num_unique_activities": num_unique_activities,
                        "num_objects": num_objects,
                        "num_object_types": num_object_types,
                        "earliest_timestamp": earliest_timestamp,
                        "newest_timestamp": newest_timestamp,
                    }
            set_cached_result(user_file, "statistics", result, filter_cache_params)
            return Response(result, status=status.HTTP_200_OK)
        except JobCancelled:
            return cancelled_response()
        except Exception as e:
            return Response(
                {"error": f"Failed to compute statistics: {e}"},
                status=status.HTTP_500_INTERNAL_SERVER_ERROR,
            )

    @action(detail=True, methods=["get"])
    def suggested_time_window(self, request, pk=None):
        """Time range covering the first ``max_events`` events of the log.

        The frontend uses it to pre-select a global time-range filter for
        logs too large to analyse at once (default limit:
        ``LARGE_LOG_EVENT_LIMIT``). ``needed`` is false when the whole log
        already fits; ``before`` is inclusive, so ``selected_events`` can
        exceed ``max_events`` when several events share the boundary second.
        """
        try:
            user_file = self.get_queryset().get(pk=pk)
        except EventLog.DoesNotExist:
            return Response(
                {"error": "File not found"}, status=status.HTTP_404_NOT_FOUND
            )

        try:
            max_events = int(request.query_params.get("max_events", LARGE_LOG_EVENT_LIMIT))
        except (TypeError, ValueError):
            return Response(
                {"error": "max_events must be an integer"},
                status=status.HTTP_400_BAD_REQUEST,
            )
        max_events = max(1, min(max_events, 10_000_000))

        try:
            if max_events == LARGE_LOG_EVENT_LIMIT:
                # Computed when the log was loaded: answers immediately even
                # while an algorithm holds the per-file lock.
                result = _get_ocel_time_window(user_file)
            else:
                with job_scope(request, "Choosing time window") as job, _with_ocel_db(user_file, job) as db:
                    result = _log_time_window(db, max_events)
        except JobCancelled:
            return cancelled_response()
        except Exception as e:
            return Response(
                {"error": f"Failed to compute time window: {e}"},
                status=status.HTTP_500_INTERNAL_SERVER_ERROR,
            )

        return Response(result, status=status.HTTP_200_OK)

    @action(detail=True, methods=["get"])
    def oc_dotted_chart(self, request, pk=None):
        """Returns sampled event data for the object-centric dotted chart."""
        try:
            user_file = self.get_queryset().get(pk=pk)
        except EventLog.DoesNotExist:
            return Response(
                {"error": "File not found"}, status=status.HTTP_404_NOT_FOUND
            )

        try:
            row_min = _optional_int(request.query_params.get("row_min"))
            row_max = _optional_int(request.query_params.get("row_max"))
            max_points = int(request.query_params.get("max_points", 3000))
            sample_seed = int(request.query_params.get("sample_seed", 0))
            local_t_min = _optional_int(request.query_params.get("t_min"))
            local_t_max = _optional_int(request.query_params.get("t_max"))
        except ValueError:
            return Response(
                {
                    "error": "row_min, row_max, t_min, t_max, max_points, and sample_seed must be integers"
                },
                status=status.HTTP_400_BAD_REQUEST,
            )
        # Bound the sample size so a single request cannot pin the per-file
        # lock (and worker memory) with an arbitrarily large scan.
        max_points = max(1, min(max_points, OC_DOTTED_CHART_MAX_POINTS))

        fp = _parse_filter_params(request)
        global_after  = fp.get("after")
        global_before = fp.get("before")
        effective_t_min = max(v for v in [local_t_min, global_after]  if v is not None) if any(v is not None for v in [local_t_min, global_after])  else None
        effective_t_max = min(v for v in [local_t_max, global_before] if v is not None) if any(v is not None for v in [local_t_max, global_before]) else None
        fp_non_time = {k: v for k, v in fp.items() if k not in ("after", "before")}

        try:
            with job_scope(request, "Dotted chart") as job, _with_ocel_db(user_file, job) as db:
                job.report(None, "Sampling events")
                with _filter_shadow(db, fp_non_time):
                    result = get_oc_dotted_chart_data(
                        db,
                        t_min=effective_t_min,
                        t_max=effective_t_max,
                        row_min=row_min,
                        row_max=row_max,
                        x_axis=request.query_params.get("x_axis", "time"),
                        y_axis=request.query_params.get("y_axis"),
                        color_by=request.query_params.get("color_by", "activity"),
                        shape_by=request.query_params.get("shape_by", "none"),
                        sort_by=request.query_params.get("sort_by", "time"),
                        row_order=request.query_params.get("row_order", "first_occurrence"),
                        max_points=max_points,
                        sample_seed=sample_seed,
                    )
        except JobCancelled:
            return cancelled_response()
        except Exception as e:
            return Response(
                {"error": f"Failed to load OC dotted chart data: {e}"},
                status=status.HTTP_500_INTERNAL_SERVER_ERROR,
            )

        return Response(result, status=status.HTTP_200_OK)

    @action(detail=True, methods=["get"])
    def oc_dotted_chart_columns(self, request, pk=None):
        """Returns configurable dimensions for the object-centric dotted chart."""
        try:
            user_file = self.get_queryset().get(pk=pk)
        except EventLog.DoesNotExist:
            return Response(
                {"error": "File not found"}, status=status.HTTP_404_NOT_FOUND
            )

        try:
            with _with_ocel_db(user_file) as db:
                result = get_oc_dotted_chart_columns(db)
        except Exception as e:
            return Response(
                {"error": f"Failed to load OC dotted chart columns: {e}"},
                status=status.HTTP_500_INTERNAL_SERVER_ERROR,
            )

        return Response(result, status=status.HTTP_200_OK)

    @action(detail=True, methods=["post"])
    def execute_query(self, request, pk=None):
        """Execute a read-only SQL query against the log's DuckDB tables.

        The query runs on the shared per-file DuckDB (tables: events,
        objects, event_object, object_attribute_history, object_relations)
        under the per-file lock, so it cannot race other algorithm work.
        """
        try:
            user_file = self.get_queryset().get(pk=pk)
        except EventLog.DoesNotExist:
            return Response({"error": "File not found"}, status=status.HTTP_404_NOT_FOUND)

        query = request.data.get('query')
        if not query:
            return Response({"error": "Query parameter is required"}, status=status.HTTP_400_BAD_REQUEST)

        if not isinstance(query, str):
            return Response({"error": "Query must be a string"}, status=status.HTTP_400_BAD_REQUEST)

        # Stored queries of the log's project can be referenced by name like
        # tables; they are prepended as CTEs before validation and execution.
        stored = {
            asset.name: str((asset.content_json or {}).get("query") or "")
            for asset in ProjectAsset.objects.filter(
                project=user_file.project, asset_type=ProjectAsset.AssetType.QUERY
            )
        }
        try:
            query = resolve_query_references(
                query.strip().rstrip(";"), stored, reserved=QUERY_BROWSER_TABLES
            )
        except QueryReferenceError as e:
            return Response({"error": str(e)}, status=status.HTTP_400_BAD_REQUEST)

        # Security check: exactly one statement, and it must be a SELECT.
        # A plain "starts with SELECT" check lets `SELECT 1; COPY ... TO ...`
        # through, so parse with DuckDB and inspect the statement type.
        query = query.strip().rstrip(";").strip()
        try:
            statements = duckdb.extract_statements(query)
        except Exception as e:
            return Response({"error": f"Invalid SQL: {e}"}, status=status.HTTP_400_BAD_REQUEST)
        if len(statements) != 1:
            return Response({"error": "Exactly one SQL statement is allowed"}, status=status.HTTP_400_BAD_REQUEST)
        if statements[0].type != duckdb.StatementType.SELECT:
            return Response({"error": "Only SELECT queries are allowed"}, status=status.HTTP_400_BAD_REQUEST)

        # Optional paging: ``limit`` rows starting at ``offset``. Without an
        # explicit limit the historical cap applies. Fetch one extra row to
        # report whether another page exists.
        raw_offset = request.data.get("offset")
        raw_limit = request.data.get("limit")
        try:
            offset = 0 if raw_offset is None else int(raw_offset)
            limit = EXECUTE_QUERY_MAX_ROWS if raw_limit is None else int(raw_limit)
        except (TypeError, ValueError):
            return Response(
                {"error": "offset and limit must be integers"},
                status=status.HTTP_400_BAD_REQUEST,
            )
        if offset < 0 or limit < 1:
            return Response(
                {"error": "offset must be >= 0 and limit >= 1"},
                status=status.HTTP_400_BAD_REQUEST,
            )
        limit = min(limit, EXECUTE_QUERY_MAX_ROWS)

        # Cap the result size so a `SELECT * FROM event_object` on a large log
        # cannot exhaust worker memory. Note that paging an unordered query is
        # only stable if the query itself has an ORDER BY; the editor tells
        # users so.
        wrapped = (
            f"SELECT * FROM ({query}) AS _user_query "
            f"LIMIT {limit + 1} OFFSET {offset}"
        )

        # Run in a throwaway sandbox connection rather than on the shared
        # registry connection: DuckDB's read-only mode protects the database
        # file only, so user SQL could otherwise call read_text('/etc/passwd'),
        # glob('/**') or ATTACH other files. The sandbox attaches the log
        # read-only and then disables external access for good.
        log_path = user_file.file.path
        if os.path.splitext(log_path)[1].lower() != ".duckdb":
            return Response(
                {"error": "SQL queries are only available for converted (.duckdb) event logs"},
                status=status.HTTP_400_BAD_REQUEST,
            )
        # Global/local filter params shadow `events` with a filtered view.
        filter_params = _parse_filter_params(request)
        try:
            with _sandboxed_query_connection(log_path, filter_params) as conn:
                cursor = conn.execute(wrapped)
                columns = [d[0] for d in cursor.description]
                rows = cursor.fetchall()
        except Exception as e:
            return Response({"error": f"Query execution failed: {e}"}, status=status.HTTP_400_BAD_REQUEST)

        has_more = len(rows) > limit
        rows = rows[:limit]
        data = [dict(zip(columns, row)) for row in rows]
        return Response(
            {
                "data": data,
                "columns": columns,
                "offset": offset,
                "limit": limit,
                "has_more": has_more,
                # Kept for older clients: "truncated" used to mean "more rows
                # than the cap exist".
                "truncated": has_more,
                "max_rows": limit,
            },
            status=status.HTTP_200_OK,
        )

    @action(detail=True, methods=["get"])
    def query_columns(self, request, pk=None):
        """Schema of the tables the SQL editor may reference, for one log.

        Feeds the editor's table/column browser. Runs through the same
        sandbox as ``execute_query`` — it is only DESCRIBE plus a count, but
        there is no reason to reach the filesystem for that either.
        """
        try:
            user_file = self.get_queryset().get(pk=pk)
        except EventLog.DoesNotExist:
            return Response({"error": "File not found"}, status=status.HTTP_404_NOT_FOUND)

        log_path = user_file.file.path
        if os.path.splitext(log_path)[1].lower() != ".duckdb":
            return Response(
                {"error": "SQL queries are only available for converted (.duckdb) event logs"},
                status=status.HTTP_400_BAD_REQUEST,
            )

        try:
            with _sandboxed_query_connection(log_path) as conn:
                tables = []
                for table in QUERY_BROWSER_TABLES:
                    described = conn.execute(f'DESCRIBE "{table}"').fetchall()
                    row_count = conn.execute(
                        f'SELECT count(*) FROM "{table}"'
                    ).fetchone()[0]
                    tables.append(
                        {
                            "name": table,
                            "columns": [
                                {
                                    "name": row[0],
                                    "type": str(row[1]),
                                    "note": QUERY_BROWSER_COLUMN_NOTES.get(
                                        (table, row[0])
                                    ),
                                }
                                for row in described
                            ],
                            "rowCount": int(row_count),
                        }
                    )
        except Exception as e:
            return Response(
                {"error": f"Schema lookup failed: {e}"},
                status=status.HTTP_500_INTERNAL_SERVER_ERROR,
            )
        return Response({"tables": tables}, status=status.HTTP_200_OK)
