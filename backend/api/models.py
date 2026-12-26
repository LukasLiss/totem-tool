from django.db import models
from django.core.files.storage import FileSystemStorage
from django.contrib.auth.models import User
from django.core.validators import MinValueValidator, MaxValueValidator
from django.conf import settings
import os
import uuid
# Create your models here.

#This is the general OCM datastructure

def user_directory_path(instance, filename):
    # Redirect to the new function (or just return a flat path)
    return os.path.join("legacy", filename)

def project_directory_path(instance, filename):
    return os.path.join(instance.dashboard.project.name, filename)

class UserSettings(models.Model):
    """Per-user application settings, independent of any project.

    Kept as a separate OneToOne row (rather than columns on the auth User)
    so we can add more preferences over time without touching auth. Created
    lazily on first access via ``get_or_create``.
    """
    user = models.OneToOneField(
        User, on_delete=models.CASCADE, related_name="settings"
    )
    # When True the frontend adds ``?bypass_cache=1`` to every request so the
    # backend recomputes results instead of serving them from the disk cache.
    bypass_cache = models.BooleanField(default=False)

    def __str__(self):
        return f"Settings for {self.user.username}"


class Project(models.Model):
    users = models.ManyToManyField(User)
    # Slug derived from the uploaded file name. Also used as a directory name
    # (see project_directory_path), so it stays filesystem-safe and is never
    # set from user input.
    name = models.CharField(max_length=30)
    # What the user sees and can rename. Blank means "fall back to the event
    # log's file name", which is what every project showed before renaming
    # existed.
    display_name = models.CharField(max_length=120, blank=True, default="")
    created_at = models.DateTimeField(auto_now_add=True)
    # Per-project preferences of analysis views, keyed by view (e.g. the
    # OC-DFG layout under "ocdfg-variants"). Written through
    # /api/projects/<id>/view-settings/<key>/; the frontend validates what it
    # reads and falls back to its defaults when an entry is unusable.
    view_settings = models.JSONField(default=dict, blank=True)
    # Set while this project is a user's private copy of a shipped example
    # (api/examples.py): the id of that example. Such a copy stays out of the
    # project list and the project limit, and the frontend treats it as read
    # only. "Add to my projects" clears it, which makes it an ordinary project.
    example_id = models.CharField(max_length=64, blank=True, default="")

    def __str__(self):
        return f"{self.display_name or self.name}"


class EventLog(models.Model):
    project = models.ForeignKey(Project, on_delete=models.CASCADE)
    file = models.FileField()
    uploaded_at = models.DateTimeField(auto_now_add=True)

    def __str__(self):
        return f"{self.project.name} - {self.file.name}"

class OcelEditorSession(models.Model):
    """
    Ephemeral working copy for the OCEL editor.

    Each session owns a `.duckdb` working file under
    MEDIA_ROOT/_ocel_editor/. The file only becomes a proper Project /
    EventLog when the user explicitly saves; discarded or stale sessions
    are deleted together with their files (see signals.py and the cleanup
    in views_ocel_editor.py).
    """
    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    user = models.ForeignKey(User, on_delete=models.CASCADE)
    name = models.CharField(max_length=100, default="Untitled OCEL")
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    @property
    def working_dir(self) -> str:
        return os.path.join(settings.MEDIA_ROOT, "_ocel_editor")

    @property
    def working_path(self) -> str:
        return os.path.join(self.working_dir, f"{self.id}.duckdb")

    def export_path(self, extension: str) -> str:
        """Scratch path for downloads; lives and dies with the session."""
        return os.path.join(self.working_dir, f"{self.id}-export{extension}")

    def __str__(self):
        return f"OcelEditorSession {self.id} ({self.name})"

class ProjectAsset(models.Model):
    class AssetType(models.TextChoices):
        TOTEM = "TOTEM", "TOTeM"
        OCCN = "OCCN", "OCCN"
        OCPN = "OCPN", "OCPN"
        OCDFG = "OCDFG", "OC-DFG"
        # A stored SQL query (content_json: {"schema": "sql-query", "version": 1,
        # "query": "...", "description": "..."}). Dashboard components can link
        # one so that editing the stored query updates every consumer.
        QUERY = "QUERY", "SQL Query"
        # A named composition of process areas (content_json: {"schema":
        # "process-areas", "version": 1, "levels": [...]}), discovered and/or
        # adjusted by hand in the Process Area view. Variants and alignment
        # components can pick its areas by name.
        PROCESS_AREAS = "PROCESS_AREAS", "Process Areas"

    project = models.ForeignKey(
        Project,
        on_delete=models.CASCADE,
        related_name="assets",
    )
    name = models.CharField(max_length=100)
    asset_type = models.CharField(max_length=20, choices=AssetType.choices)
    content_json = models.JSONField()
    metadata = models.JSONField(default=dict, blank=True)
    created_by = models.ForeignKey(
        User,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
    )
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        constraints = [
            models.UniqueConstraint(
                fields=["project", "name"],
                name="unique_project_asset_name",
            ),
        ]
        indexes = [
            models.Index(fields=["project", "asset_type"]),
        ]

    def __str__(self):
        return f"{self.project.name} - {self.name} ({self.asset_type})"


def image_asset_directory_path(instance, filename):
    return os.path.join("image_assets", str(instance.project_id), filename)


class ImageAsset(models.Model):
    """A project-scoped image (png/jpeg/jpg/svg) managed in the asset store.

    Unlike model assets (which store parsed JSON), images keep their uploaded
    file. Dashboard image components reference an ImageAsset instead of owning
    a private upload, so the same image can be reused across dashboards and is
    managed (upload / rename / delete) in one place.
    """

    project = models.ForeignKey(
        Project,
        on_delete=models.CASCADE,
        related_name="image_assets",
    )
    name = models.CharField(max_length=100)
    image = models.FileField(upload_to=image_asset_directory_path)
    content_type = models.CharField(max_length=100, blank=True, default="")
    created_by = models.ForeignKey(
        User,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
    )
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        constraints = [
            models.UniqueConstraint(
                fields=["project", "name"],
                name="unique_project_image_asset_name",
            ),
        ]

    def __str__(self):
        return f"{self.project.name} - {self.name} (image)"


class Dashboard(models.Model):
    project = models.ForeignKey(Project, on_delete=models.CASCADE)
    name = models.CharField(max_length=30)
    order_in_project = models.IntegerField()
    created_at = models.DateTimeField(auto_now_add=True)
    # Dashboard settings: the graph widgets' control pills start collapsed.
    pills_collapsed = models.BooleanField(default=False)
    # Dashboard settings: the graph widgets' legends start collapsed.
    legends_collapsed = models.BooleanField(default=True)
    # Dashboard settings: the widgets' filter pills (global and local filter,
    # next to the title) only show while the pointer is over the widget.
    filter_pills_on_hover = models.BooleanField(default=True)


class DashboardComponent(models.Model):
    dashboard = models.ForeignKey(
        Dashboard,
        on_delete=models.CASCADE,
        related_name="components"
    )

    # GridStack-native geometry
    x = models.IntegerField()
    y = models.IntegerField()
    w = models.IntegerField()
    h = models.IntegerField()

    # The actual component name, matching your React componentMap
    component_name = models.CharField(max_length=100)

    order = models.IntegerField(default=0)  # for z-order or stable sorting

    # Per-widget local filter params (activity/date/object-type selections).
    # Stored as a flat string→string dict matching the axios `params` shape.
    local_filter_params = models.JSONField(null=True, blank=True, default=None)

    class Meta:
        verbose_name = "Dashboard Component"
        verbose_name_plural = "Dashboard Components"


class NumberofEventsComponent(DashboardComponent):
    color = models.CharField(max_length=20, default="blue")


class TextBoxComponent(DashboardComponent):
    # Box-level formatting. For a plain box (no `rich_text`) every option
    # applies to the whole text; once a box has a document, only
    # background_color and vertical_align stay box-level and the document
    # carries the rest per run and per paragraph (#373). The defaults below
    # reproduce the unformatted look the widget had before formatting
    # existed, so dashboards saved earlier render unchanged.
    FONT_FAMILY_CHOICES = [
        ('sans', 'Sans serif'),
        ('serif', 'Serif'),
        ('mono', 'Monospace'),
    ]
    FONT_WEIGHT_CHOICES = [
        ('normal', 'Normal'),
        ('bold', 'Bold'),
    ]
    TEXT_ALIGN_CHOICES = [
        ('left', 'Left'),
        ('center', 'Center'),
        ('right', 'Right'),
        ('justify', 'Justify'),
    ]
    VERTICAL_ALIGN_CHOICES = [
        ('top', 'Top'),
        ('middle', 'Middle'),
        ('bottom', 'Bottom'),
    ]

    text = models.TextField()
    font_size = models.IntegerField(default=14)
    # Choice keys, not CSS values: the frontend maps them onto the design
    # system's system-font stacks. No webfonts — the packaged desktop app
    # has no network, so a remote font would silently fail there only.
    font_family = models.CharField(
        max_length=16, choices=FONT_FAMILY_CHOICES, default='sans'
    )
    font_weight = models.CharField(
        max_length=16, choices=FONT_WEIGHT_CHOICES, default='normal'
    )
    italic = models.BooleanField(default=False)
    underline = models.BooleanField(default=False)
    # CSS keywords, as on ImageComponent.image_fit.
    text_align = models.CharField(
        max_length=16, choices=TEXT_ALIGN_CHOICES, default='left'
    )
    vertical_align = models.CharField(
        max_length=16, choices=VERTICAL_ALIGN_CHOICES, default='top'
    )
    # "#rgb" or "#rrggbb" hex literals, validated in the save_layout view.
    text_color = models.CharField(max_length=20, default='#1e293b')
    background_color = models.CharField(max_length=20, default='#ffffff')
    line_height = models.FloatField(default=1.5)

    # Per-selection formatting (#373 follow-up): a TipTap/ProseMirror document.
    # Null means "no rich text yet" — the box renders `text` with the block
    # fields above, which is exactly how every box saved before this change
    # behaves. The fields above stay meaningful either way: they are the
    # document's base style, which individual runs and paragraphs override.
    #
    # Stored as structured JSON, never HTML, and rendered by walking the tree
    # into React elements — so there is no markup to sanitise and no
    # dangerouslySetInnerHTML anywhere in the path. `validated_rich_text` in
    # api/rich_text.py rebuilds it from a whitelist on the way in.
    rich_text = models.JSONField(null=True, blank=True)

class ImageComponent(DashboardComponent):
    # Legacy per-component upload, kept so old dashboards still render.
    image = models.ImageField(upload_to=project_directory_path, null=True, blank=True)
    # New source of truth: a shared image from the project asset store.
    image_asset = models.ForeignKey(
        "ImageAsset",
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="dashboard_components",
    )
    # CSS object-fit keyword: contain / cover / fill / none / scale-down.
    image_fit = models.CharField(max_length=20, default="contain")
    # CSS object-position keyword pair, e.g. "center", "top left".
    image_alignment = models.CharField(max_length=30, default="center")


class VariantsComponent(DashboardComponent):
    automatic_loading = models.BooleanField(default=False, null=True, blank=True)
    leading_object_type = models.CharField(max_length=100, null=True, blank=True)
    # Advanced settings — persist user's chosen extraction / iso / timeout
    # so reloading the dashboard restores them. Defaults match `find_variants`.
    extraction = models.CharField(max_length=32, default="leading_1hop", null=True, blank=True)
    iso = models.CharField(max_length=32, default="wl+vf2", null=True, blank=True)
    timeout_s = models.FloatField(default=10.0, null=True, blank=True)
    # Resource-aware extraction: which object types are business objects and
    # which activities are business activities. Stored as JSON lists; empty
    # lists mean "not chosen yet".
    business_object_types = models.JSONField(default=list, blank=True)
    business_activities = models.JSONField(default=list, blank=True)
    # "process_areas" (default: connected components per process area,
    # stored in the two columns below) or "custom" (the settings above).
    variants_mode = models.CharField(max_length=32, default="process_areas", blank=True)
    area_execution_column = models.CharField(
        max_length=64, default="process-executions-cc-process-areas", blank=True
    )
    area_variant_column = models.CharField(
        max_length=64, default="variant-cc-process-areas", blank=True
    )
    # Stored process-area composition the "process_areas" mode runs on.
    # Null: the areas currently shown by the Process Area component (or a
    # default discovery). Deleting the asset falls back to that (SET_NULL).
    process_area_asset = models.ForeignKey(
        "ProjectAsset",
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="+",
    )


class ProcessAreaComponent(DashboardComponent):
    # Which engine decides the object-type hierarchy. "advanced" is the
    # default: it is the thesis section 4.1 algorithm, it reproduces MLPA's
    # hierarchy on the reference logs at these defaults, and it is faster.
    ALGORITHM_CHOICES = [
        ('mlpa', 'MLPA (temporal)'),
        ('advanced', 'Advanced (resource indicators)'),
    ]
    algorithm = models.CharField(
        max_length=16, choices=ALGORITHM_CHOICES, default='advanced'
    )

    # Parameters of the advanced algorithm. Weights per resource indicator,
    # then the two halves of the ILP objective: alpha weights the resource
    # force (separation), beta the attractive force (cohesion). These follow
    # the thesis convention, not the reference implementation's, which swaps
    # the two names.
    w_temporal = models.FloatField(default=1.0, validators=[MinValueValidator(0.0)])
    w_cardinality = models.FloatField(default=1.0, validators=[MinValueValidator(0.0)])
    w_divergence = models.FloatField(default=1.0, validators=[MinValueValidator(0.0)])
    alpha = models.FloatField(default=2.0, validators=[MinValueValidator(0.0)])
    beta = models.FloatField(default=1.0, validators=[MinValueValidator(0.0)])

    # The model an opened process area shows of its object types.
    DETAIL_MODEL_CHOICES = [
        ('ocdfg', 'Directly-follows graph'),
        ('ocpn', 'Object-centric Petri net'),
        ('occn', 'Object-centric causal net'),
    ]
    detail_model = models.CharField(
        max_length=16, choices=DETAIL_MODEL_CHOICES, default='ocdfg'
    )

    # Stored process-area composition to show instead of the discovered one
    # (a ProjectAsset of type PROCESS_AREAS). Null shows the discovery.
    composition_asset = models.ForeignKey(
        "ProjectAsset",
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="+",
    )


class TotemMinerComponent(DashboardComponent):
    # The preselected τ: the share of objects a cardinality has to cover to be
    # shown; the miner's slider starts here. 0.8 is the value it always had.
    tau = models.FloatField(
        default=0.8,
        validators=[MinValueValidator(0.0), MaxValueValidator(1.0)],
    )


class LogStatisticsComponent(DashboardComponent):
    show_num_events = models.BooleanField(default=True)
    show_num_activities = models.BooleanField(default=True)
    show_num_objects = models.BooleanField(default=True)
    show_num_object_types = models.BooleanField(default=True)
    show_earliest_timestamp = models.BooleanField(default=False)
    show_newest_timestamp = models.BooleanField(default=False)
    show_duration = models.BooleanField(default=False)


class FilterStackComponent(DashboardComponent):
    filter_stack_json = models.JSONField(default=list, blank=True)


def _query_asset_field():
    """FK to a stored SQL query (``ProjectAsset`` of type QUERY).

    When set, the component runs the asset's current query instead of its
    own ``query`` text, so editing the stored query updates every consumer.
    Deleting the asset unlinks the component (SET_NULL) and its last local
    ``query`` text takes over again.
    """
    return models.ForeignKey(
        ProjectAsset,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="+",
    )


class SqlQueryComponent(DashboardComponent):
    # Display name of the query (shown as the widget title in view mode).
    name = models.CharField(max_length=100, blank=True, default="")
    query = models.TextField(
        default="SELECT activity, count(*) AS n FROM events GROUP BY activity"
    )
    query_asset = _query_asset_field()
    # Rows fetched per page of the result table.
    row_limit = models.PositiveIntegerField(default=25)


class OCDottedChartComponent(DashboardComponent):
    file_id = models.PositiveIntegerField(null=True, blank=True)
    x_axis = models.CharField(max_length=255, default="time")
    y_axis = models.CharField(max_length=255, default="activity")
    color_by = models.CharField(max_length=255, default="activity")
    shape_by = models.CharField(max_length=255, default="none")
    row_order = models.CharField(max_length=32, default="first_occurrence")
    row_order_direction = models.CharField(max_length=4, default="asc")
    max_points = models.PositiveIntegerField(default=10000)
    show_minimap = models.BooleanField(default=True)
    show_controls = models.BooleanField(default=True)


class NewOCDFGComponent(DashboardComponent):
    show_controls = models.BooleanField(default=True)
    initial_interaction_locked = models.BooleanField(default=True)
    layout_direction = models.CharField(
        max_length=2,
        choices=[('TB', 'Top to Bottom'), ('LR', 'Left to Right')],
        default='TB',
    )
    # Layout preferences chosen in the widget's layout panel
    # ({"version": 1, "options": {...}}); null means the defaults.
    layout_options = models.JSONField(null=True, blank=True, default=None)

class PieChartComponent(DashboardComponent):
    query = models.TextField(default="SELECT * FROM events LIMIT 10")
    query_asset = _query_asset_field()
    ring_text = models.CharField(max_length=200, blank=True, default="")
    chart_type = models.CharField(max_length=20, default="donut")
    title = models.CharField(max_length=200, blank=True, default="")
    label_column = models.CharField(max_length=100, blank=True, default="")
    value_column = models.CharField(max_length=100, blank=True, default="")
    show_legend = models.BooleanField(default=True)
    show_tooltip = models.BooleanField(default=True)
    # Display options edited in the frontend's settings popup: legend style
    # and values, category count footer, max categories, colors. Validated
    # on save (see _validated_chart_style in views/dashboards.py).
    chart_style = models.JSONField(default=dict, blank=True)


class KpiComponent(DashboardComponent):
    """A single number computed by a SQL query (first row, one column)."""

    title = models.CharField(max_length=200, blank=True, default="")
    query = models.TextField(default="SELECT count(*) AS value FROM events")
    query_asset = _query_asset_field()
    # Column holding the value; empty means "the first column of the result".
    value_column = models.CharField(max_length=100, blank=True, default="")
    # Free text rendered before / after the number (e.g. "€", "events").
    prefix = models.CharField(max_length=50, blank=True, default="")
    suffix = models.CharField(max_length=50, blank=True, default="")
    decimals = models.PositiveSmallIntegerField(default=0)


class BarChartComponent(DashboardComponent):
    """One bar per result row: a label column and a numeric value column."""

    title = models.CharField(max_length=200, blank=True, default="")
    query = models.TextField(
        default="SELECT activity AS label, count(*) AS value FROM events GROUP BY activity ORDER BY value DESC"
    )
    query_asset = _query_asset_field()
    label_column = models.CharField(max_length=100, blank=True, default="")
    value_column = models.CharField(max_length=100, blank=True, default="")
    horizontal = models.BooleanField(default=False)
    show_values = models.BooleanField(default=False)
    # Display options edited in the frontend's settings popup: max categories
    # and colors. Validated on save (see _validated_chart_style in
    # views/dashboards.py).
    chart_style = models.JSONField(default=dict, blank=True)


class ScatterPlotComponent(DashboardComponent):
    """One point per result row: numeric x/y columns, optional series column."""

    title = models.CharField(max_length=200, blank=True, default="")
    query = models.TextField(
        default="SELECT count(*) AS x, count(DISTINCT activity) AS y FROM events"
    )
    query_asset = _query_asset_field()
    x_column = models.CharField(max_length=100, blank=True, default="")
    y_column = models.CharField(max_length=100, blank=True, default="")
    series_column = models.CharField(max_length=100, blank=True, default="")
    x_label = models.CharField(max_length=100, blank=True, default="")
    y_label = models.CharField(max_length=100, blank=True, default="")
    # Display options edited in the frontend's settings popup: legend, max
    # series and colors. Validated on save (see _validated_chart_style in
    # views/dashboards.py).
    chart_style = models.JSONField(default=dict, blank=True)


class OCPNComponent(DashboardComponent):
    # Start OCPN discovery automatically when the dashboard loads.
    automatic_loading = models.BooleanField(default=False, null=True, blank=True)
    # Discovery budget in seconds (<= 0 disables the timeout).
    timeout_s = models.FloatField(default=30.0, null=True, blank=True)


class OCPNFlattenedReplayComponent(DashboardComponent):
    """Dashboard widget for the OCPN flattened (per object type) token-based replay."""

    # Stored OCPN asset (ProjectAsset of type OCPN) the log is replayed on;
    # null = none selected yet. Kept as a plain id like OCDottedChart's
    # file_id: a deleted asset simply shows the selector again.
    ocpn_asset_id = models.PositiveIntegerField(null=True, blank=True)
    # Run the replay as soon as the dashboard opens.
    automatic_loading = models.BooleanField(default=False)


class OCCNComponent(DashboardComponent):
    relative_occurrence_threshold = models.FloatField(
        default=0.0,
        validators=[MinValueValidator(0.0), MaxValueValidator(1.0)],
    )
    show_controls = models.BooleanField(default=True)
    initial_interaction_locked = models.BooleanField(default=True)
    layout_direction = models.CharField(
        max_length=2,
        choices=[('TB', 'Top to Bottom'), ('LR', 'Left to Right')],
        default='LR',
    )
    # Comma-separated object type filter; empty = discover on all types.
    object_types = models.TextField(default="", blank=True)


class OCHandoverComponent(DashboardComponent):
    """Dashboard widget for the object-centric handover-of-work explorer.

    The fields preselect the settings the explorer opens with; they are not
    editable from the dashboard's view mode. Object types are stored as JSON
    lists of type names.

    ``show_controls``, ``method``, ``case_type`` and ``flat_resource_type``
    are retained so older saved layouts still load, but nothing reads or
    writes them. The view mode has no settings panel, and the flattened
    (single case type) method was removed — the explorer is object-centric
    only. They are left exactly as they were, columns and choices included,
    so that removing the feature needs no migration against existing
    dashboards.
    """
    show_controls = models.BooleanField(default=True)
    # Start the computation as soon as the dashboard opens.
    automatic_loading = models.BooleanField(default=False)
    method = models.CharField(
        max_length=16,
        choices=[("oc", "Object-centric"), ("flattened", "Flattened")],
        default="oc",
    )
    resource_types = models.JSONField(default=list, blank=True)
    businessobject_types = models.JSONField(default=list, blank=True)
    case_type = models.CharField(max_length=100, blank=True, default="")
    flat_resource_type = models.CharField(max_length=100, blank=True, default="")
    # Maximum number of non-resource events between two handover events; null = unlimited.
    max_gap = models.PositiveIntegerField(null=True, blank=True)
    normalization = models.CharField(max_length=32, default="by_arcs_in_eog")
    normalization_scope = models.CharField(max_length=16, default="global")
    parallel_filter_enabled = models.BooleanField(default=False)
    parallel_threshold = models.FloatField(
        default=0.5,
        validators=[MinValueValidator(0.0), MaxValueValidator(1.0)],
    )
    min_parallel_observations = models.PositiveIntegerField(default=1)
    cluster_by_ot = models.BooleanField(default=False)
    view_mode = models.CharField(
        max_length=8,
        choices=[("graph", "Graph"), ("table", "Table"), ("log", "Log")],
        default="graph",
    )


class ResourceProfilingComponent(DashboardComponent):
    """Dashboard widget for the resource profiling (organizational mining) explorer.

    The fields preselect the settings the explorer opens with; they are not
    editable from the dashboard's view mode. Type and feature-group
    selections are JSON lists.

    ``show_controls`` is retained so older saved layouts still load, but
    nothing reads it: the view mode has no settings panel to show.
    """
    show_controls = models.BooleanField(default=True)
    automatic_loading = models.BooleanField(default=False)
    resource_types = models.JSONField(default=list, blank=True)
    business_object_types = models.JSONField(default=list, blank=True)
    # Feature groups that enter distance/MDS/clustering; empty = activity fractions.
    feature_groups = models.JSONField(default=list, blank=True)
    # Feature groups computed for tooltips only.
    tooltip_feature_groups = models.JSONField(default=list, blank=True)
    compute_clusters = models.BooleanField(default=True)
    cluster_method = models.CharField(
        max_length=16,
        choices=[("kmeans", "K-Means"), ("agglomerative", "Agglomerative"), ("hdbscan", "HDBSCAN")],
        default="hdbscan",
    )
    n_clusters = models.PositiveIntegerField(default=3)
    min_cluster_size = models.PositiveIntegerField(default=2)
    distance_metric = models.CharField(
        max_length=16,
        choices=[("euclidean", "Euclidean"), ("hellinger", "Hellinger")],
        default="euclidean",
    )
    view_mode = models.CharField(
        max_length=8,
        choices=[("graph", "Graph"), ("table", "Table")],
        default="graph",
    )
    # Look of the resources in the graph (style settings of the dashboard widget).
    point_size = models.CharField(
        max_length=8,
        choices=[("small", "Small"), ("medium", "Medium"), ("large", "Large")],
        default="medium",
    )
    transparent_points = models.BooleanField(default=False)


class ProjectComponentFilter(models.Model):
    """Per-user, per-project, per-component local filter params."""
    user = models.ForeignKey(User, on_delete=models.CASCADE, related_name="component_filters")
    project = models.ForeignKey(Project, on_delete=models.CASCADE, related_name="component_filters")
    component_key = models.CharField(max_length=100)
    local_filter_params = models.JSONField(default=dict)

    class Meta:
        unique_together = [("user", "project", "component_key")]

class FilterRuleSet(models.Model):
    """A list of advanced filter rules, stored so requests can name it by key.

    Filters travel as query parameters on every data request. A variant or
    value selection can list thousands of ids, far more than a request line
    holds (gunicorn refuses lines over 4 KiB, Django's dev server over 64 KiB),
    so the frontend registers a large rule list once and sends
    ``filter_rules_ref=<key>`` instead. The key is a hash of the normalized
    rules, so the same filter always maps to the same row.
    """

    user = models.ForeignKey(User, on_delete=models.CASCADE, related_name="filter_rule_sets")
    key = models.CharField(max_length=64)
    rules = models.JSONField(default=list)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        unique_together = [("user", "key")]


class SeedState(models.Model):
    """Records one-off provisioning that must never run twice.

    ``migrate`` runs on every desktop-app launch (electron/main.js), so a seed
    that only checked "does this row exist?" would resurrect itself the moment
    the user deleted what it created. A row here means that seed has happened;
    it is written in the same transaction as the objects it describes, and it
    is deliberately never cleaned up when those objects are deleted.

    Wiping the local database (a full reset) clears this table too, which is
    the intended way to get a seed to run again. See api/sample_project.py.
    """
    key = models.CharField(max_length=64, unique=True)
    completed_at = models.DateTimeField(auto_now_add=True)

    def __str__(self):
        return self.key


class OCAlignmentComponent(DashboardComponent):
    """Dashboard widget for object-centric alignments (Liss, 2023).

    Aligns one process execution against a stored OCPN asset. The execution
    comes either from execution ids stored in an events column
    (``execution_source="stored"``) or from the connected components of a set
    of business object types and activities (``"area"``, e.g. a process
    area). All fields preselect what the view mode opens with.
    """

    # Show the source / execution picker in the dashboard's view mode.
    show_controls = models.BooleanField(default=True)
    # Compute the alignment as soon as the dashboard opens.
    automatic_loading = models.BooleanField(default=False)
    model_asset = models.ForeignKey(
        ProjectAsset,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="+",
    )
    execution_source = models.CharField(
        max_length=8,
        choices=[("area", "Process area / manual"), ("stored", "Stored executions")],
        default="area",
    )
    execution_column = models.CharField(max_length=200, blank=True, default="")
    business_object_types = models.JSONField(default=list, blank=True)
    business_activities = models.JSONField(default=list, blank=True)
    execution_id = models.CharField(max_length=500, blank=True, default="")
    max_states = models.PositiveIntegerField(default=200_000)
    timeout_s = models.FloatField(default=60.0)
    show_silent_moves = models.BooleanField(default=False)
