from django.urls import path, include
from django.conf import settings
from django.conf.urls.static import static
from rest_framework.routers import DefaultRouter
from .views import EventLogViewSet, ImageAssetViewSet, ProjectAssetViewSet, greeting, variants, DashboardViewSet, delete_user_data, NewOCDFGViewSet, NewOCDFGFlowsView, NewOCDFGActivityCountsView, OCDFGBlockStructureView, OCCNViewSet, health_check, playout, playout_export_ocel, cache_stats, cache_clear, upload_limits, user_settings, ochandover, profile_matrix, event_log_table, jobs_status, job_cancel, component_filters, project_view_settings, filter_rule_sets
from . import views_ocel_editor
from . import views_process_executions

router = DefaultRouter()
router.register(r'files', EventLogViewSet, basename="userfile")
router.register(r'assets', ProjectAssetViewSet, basename="projectasset")
router.register(r'image-assets', ImageAssetViewSet, basename="imageasset")
router.register(r'dashboard', DashboardViewSet, basename="dashboard")

urlpatterns = [
    path('health-check/', health_check, name='health-check'),
    path('greeting/', greeting, name='greeting'),
    path('new-ocdfg/', NewOCDFGViewSet, name='new-ocdfg'),
    path('new-ocdfg/flows/', NewOCDFGFlowsView, name='new-ocdfg-flows'),
    path('new-ocdfg/activity-counts/', NewOCDFGActivityCountsView, name='new-ocdfg-activity-counts'),
    path('ocdfg-block-structure/', OCDFGBlockStructureView, name='ocdfg-block-structure'),
    path('projects/<int:project_id>/view-settings/<str:key>/', project_view_settings, name='project-view-settings'),
    # Large filters travel by reference (see views/filter_rule_sets.py).
    path('filter-rule-sets/', filter_rule_sets, name='filter-rule-sets'),
    path('occn/', OCCNViewSet, name='occn'),
    # Process executions stored as event columns (see views_process_executions.py).
    # Registered before the router so the explicit paths win over `files/<pk>/`.
    path("files/<int:pk>/event_columns/", views_process_executions.event_columns, name="event-columns"),
    path("files/<int:pk>/process_executions/", views_process_executions.process_executions, name="process-executions"),
    path("files/<int:pk>/process_area_variants/", views_process_executions.process_area_variants, name="process-area-variants"),
    path("files/<int:pk>/stored_variants/", views_process_executions.stored_variants, name="stored-variants"),
    path("", include(router.urls)),
    path("variants/", variants, name="variants"),
    path("handover/", ochandover, name="handover"),
    path("profile-matrix/", profile_matrix, name="profile_matrix"),
    path("event-log/", event_log_table, name="event_log_table"),
    path("playout/", playout, name="playout"),
    path("playout/export-ocel/", playout_export_ocel, name="playout-export-ocel"),
    path("delete-data/", delete_user_data, name="delete_user_data"),
    # OCEL editor — ephemeral working-copy sessions (see views_ocel_editor.py)
    path("ocel-editor/", views_ocel_editor.sessions, name="ocel-editor-sessions"),
    path("ocel-editor/<uuid:session_id>/", views_ocel_editor.session_detail, name="ocel-editor-session"),
    path("ocel-editor/<uuid:session_id>/events/", views_ocel_editor.events, name="ocel-editor-events"),
    path("ocel-editor/<uuid:session_id>/events/detail/", views_ocel_editor.event_detail, name="ocel-editor-event-detail"),
    path("ocel-editor/<uuid:session_id>/objects/", views_ocel_editor.objects, name="ocel-editor-objects"),
    path("ocel-editor/<uuid:session_id>/objects/detail/", views_ocel_editor.object_detail, name="ocel-editor-object-detail"),
    path("ocel-editor/<uuid:session_id>/relations/", views_ocel_editor.relations, name="ocel-editor-relations"),
    path("ocel-editor/<uuid:session_id>/latex/", views_ocel_editor.latex, name="ocel-editor-latex"),
    path("ocel-editor/<uuid:session_id>/export/", views_ocel_editor.export, name="ocel-editor-export"),
    path("ocel-editor/<uuid:session_id>/save-as-project/", views_ocel_editor.save_as_project, name="ocel-editor-save"),
    path("cache/stats/", cache_stats, name="cache-stats"),
    path("cache/clear/", cache_clear, name="cache-clear"),
    path("settings/", user_settings, name="user-settings"),
    path("upload-limits/", upload_limits, name="upload-limits"),
    # Cancellable computations: progress and cancellation by client job id.
    path("jobs/", jobs_status, name="jobs-status"),
    path("jobs/<str:job_id>/cancel/", job_cancel, name="job-cancel"),
    # Per-user local filter params for overview/analysis page components.
    path("projects/<int:project_id>/component-filters/", component_filters, name="component-filters"),
]

