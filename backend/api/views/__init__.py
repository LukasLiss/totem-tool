"""API views package.

Split out of the former monolithic ``api/views.py``. Public names used by
``api/urls.py`` (and a handful of private helpers referenced by tests and
signals) are re-exported here so ``api.views.<name>`` keeps working.
"""

from ._ocel_db import (
    _OCEL_DB_REGISTRY,
    _activities_with_counts,
    _rewrite_ocel_db_file,
    _OCEL_DB_REGISTRY_LOCK,
    _OCEL_OBJECT_TYPES_REGISTRY,
    _build_ocel_db_from_path,
    _filter_shadow,
    _get_ocel_object_types,
    _get_or_load_ocel_db,
    _object_types,
    _with_ocel_db,
)
from ._filters import _effective_object_types, _parse_filter_params, _should_use_cache
from ._process_view import _parse_process_area_params, _process_area_cache_params
from .assets import ImageAssetViewSet, ProjectAssetViewSet
from .dashboards import DashboardViewSet
from .event_log import EventLogViewSet
from .filter_rule_sets import filter_rule_sets
from .misc import (
    cache_clear,
    cache_stats,
    component_filters,
    delete_user_data,
    greeting,
    health_check,
    job_cancel,
    jobs_status,
    upload_limits,
    user_settings,
)
from .ocdfg import NewOCDFGActivityCountsView, NewOCDFGFlowsView, NewOCDFGViewSet, OCDFGBlockStructureView
from .occn import OCCNViewSet, _occn_base_cache
from .ochandover import event_log_table, ochandover, profile_matrix
from .playout import playout, playout_export_ocel
from .project_settings import project_view_settings
from .variants import _layout_shim, variants

__all__ = [
    "EventLogViewSet",
    "ProjectAssetViewSet",
    "ImageAssetViewSet",
    "DashboardViewSet",
    "NewOCDFGViewSet",
    "NewOCDFGActivityCountsView",
    "NewOCDFGFlowsView",
    "OCDFGBlockStructureView",
    "OCCNViewSet",
    "variants",
    "ochandover",
    "profile_matrix",
    "event_log_table",
    "playout",
    "playout_export_ocel",
    "project_view_settings",
    "greeting",
    "health_check",
    "delete_user_data",
    "cache_stats",
    "cache_clear",
    "upload_limits",
    "user_settings",
    "jobs_status",
    "job_cancel",
    "component_filters",
    "filter_rule_sets",
    # Private helpers re-exported for tests and signals that reference
    # ``api.views.<name>`` directly.
    "_OCEL_DB_REGISTRY",
    "_OCEL_DB_REGISTRY_LOCK",
    "_OCEL_OBJECT_TYPES_REGISTRY",
    "_build_ocel_db_from_path",
    "_filter_shadow",
    "_get_ocel_object_types",
    "_get_or_load_ocel_db",
    "_object_types",
    "_with_ocel_db",
    "_activities_with_counts",
    "_rewrite_ocel_db_file",
    "_effective_object_types",
    "_layout_shim",
    "_parse_filter_params",
    "_should_use_cache",
    "_parse_process_area_params",
    "_process_area_cache_params",
    "_occn_base_cache",
]
