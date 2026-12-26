import 'gridstack';
import type {
  TextAlign,
  TextFontFamily,
  TextFontWeight,
  TextVerticalAlign,
} from '@/components/text-box/textBoxFormat';
import type { RichTextDoc } from '@/components/text-box/richText';
import type { ChartStyle } from '@/components/sql-widgets/chartLegendUtils';

declare module 'gridstack' {
  interface GridStackWidget {
    component_id?: number;
    component_name?: string;
    order?: number;
    text?: string;
    // TextBoxComponent block-level formatting (see #373). `sans`/`serif`/`mono`
    // and the align keywords are choice keys mirrored from the Django model.
    font_size?: number;
    font_family?: TextFontFamily;
    font_weight?: TextFontWeight;
    italic?: boolean;
    underline?: boolean;
    text_align?: TextAlign;
    vertical_align?: TextVerticalAlign;
    text_color?: string;
    background_color?: string;
    line_height?: number;
    rich_text?: RichTextDoc | null;
    color?: string;
    image?: string;
    automatic_loading?: boolean;
    leading_object_type?: string;
    extraction?: 'leading_1hop' | 'leading_bfs' | 'connected' | 'resource_aware';
    iso?: 'db_signature' | 'trace' | 'signature' | 'wl' | 'wl+vf2' | 'exact';
    timeout_s?: number;
    business_object_types?: string[];
    business_activities?: string[];
    variants_mode?: 'process_areas' | 'custom';
    area_execution_column?: string;
    area_variant_column?: string;
    // Stored process-area composition of the variants' process-area mode
    process_area_asset?: number | null;
    show_num_events?: boolean;
    show_num_activities?: boolean;
    show_num_objects?: boolean;
    show_num_object_types?: boolean;
    show_earliest_timestamp?: boolean;
    show_newest_timestamp?: boolean;
    show_duration?: boolean;
    show_controls?: boolean;
    initial_interaction_locked?: boolean;
    file_id?: number | null;
    x_axis?: string;
    y_axis?: string;
    color_by?: string;
    shape_by?: string;
    row_order?: 'first_occurrence' | 'last_occurrence';
    row_order_direction?: 'asc' | 'desc';
    max_points?: number;
    show_minimap?: boolean;
    layout_direction?: 'TB' | 'LR';
    // NewOCDFGComponent: layout panel settings ({version, options}), null = defaults
    layout_options?: unknown;
    // ImageComponent (asset store)
    image_asset?: number | null;
    image_asset_url?: string | null;
    image_fit?: string;
    image_alignment?: string;
    // OCPNFlattenedReplayComponent
    ocpn_asset_id?: number | null;
    // OCCNComponent
    relative_occurrence_threshold?: number;
    object_types?: string;
    // TotemMinerComponent: the τ the canvas opens with
    tau?: number;
    // SqlQueryComponent / PieChartComponent
    query?: string;
    // SqlQueryComponent
    name?: string;
    row_limit?: number;
    // SQL-driven widgets: link to a stored query (QUERY project asset)
    query_asset?: number | null;
    query_asset_name?: string | null;
    // KpiComponent
    prefix?: string;
    suffix?: string;
    decimals?: number;
    // BarChartComponent
    horizontal?: boolean;
    show_values?: boolean;
    // ScatterPlotComponent
    x_column?: string;
    y_column?: string;
    series_column?: string;
    x_label?: string;
    y_label?: string;
    ring_text?: string;
    chart_type?: string;
    title?: string;
    show_legend?: boolean;
    show_tooltip?: boolean;
    // PieChartComponent display options (legend, colors, …), stored as JSON
    chart_style?: ChartStyle;
    label_column?: string;
    value_column?: string;
    // FilterStackComponent
    filter_stack_json?: unknown;
    // OCHandoverComponent (show_controls / automatic_loading are shared above)
    resource_types?: string[];
    businessobject_types?: string[];
    max_gap?: number | null;
    normalization?: 'by_source' | 'by_target' | 'by_arcs_in_eog' | 'by_total_weight';
    normalization_scope?: 'global' | 'per_bo_type';
    parallel_filter_enabled?: boolean;
    parallel_threshold?: number;
    min_parallel_observations?: number;
    cluster_by_ot?: boolean;
    view_mode?: 'graph' | 'table' | 'log';
    // OCAlignmentComponent (show_controls, automatic_loading, business_object_types,
    // business_activities and timeout_s are shared above)
    model_asset?: number | null;
    execution_source?: 'area' | 'stored';
    execution_column?: string;
    execution_id?: string;
    max_states?: number;
    show_silent_moves?: boolean;
    // ResourceProfilingComponent (business_object_types / resource_types shared)
    feature_groups?: string[];
    tooltip_feature_groups?: string[];
    compute_clusters?: boolean;
    cluster_method?: 'kmeans' | 'agglomerative' | 'hdbscan';
    n_clusters?: number;
    min_cluster_size?: number;
    distance_metric?: 'euclidean' | 'hellinger';
    point_size?: 'small' | 'medium' | 'large';
    transparent_points?: boolean;
    // ProcessAreaComponent
    algorithm?: 'mlpa' | 'advanced';
    detail_model?: 'ocdfg' | 'ocpn' | 'occn';
    w_temporal?: number;
    w_cardinality?: number;
    w_divergence?: number;
    alpha?: number;
    beta?: number;
    // Local filter params - persisted per widget
    local_filter_params?: Record<string, string> | null;
    // ProcessAreaComponent: stored composition shown instead of the discovery
    composition_asset?: number | null;
  }
}
