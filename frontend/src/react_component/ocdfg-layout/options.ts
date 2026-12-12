/**
 * The option catalogue of the layout lab: every swappable aspect with its
 * variants, the defaults and a few hand-picked presets.
 */
import type { LayoutOptions, MapStyle } from './types';

export interface Choice<V extends string = string> {
  value: V;
  label: string;
  hint: string;
}

/** A selectable aspect (one option key with an enumerated set of values). */
export interface Aspect {
  key: keyof LayoutOptions;
  label: string;
  group: AspectGroup;
  choices: Choice[];
}

export type AspectGroup = 'Structure' | 'Object types' | 'Arcs' | 'Look';

/**
 * Which options each map style offers (layout panel, dashboard settings).
 * The metro map reads only these (besides the legend's data filters,
 * DATA_OPTIONS); the lanes read every option but `METRO_ONLY_OPTIONS`.
 */
export const METRO_OPTIONS = [
  'blockDetection',
  'blockNoise',
  'flowMethod',
  'parallelArcs',
  'metroWidthScope',
  'showFrequencies',
] as const satisfies ReadonlyArray<keyof LayoutOptions>;

/** Options about which data is shown, not how: the views' legends own them (never stored with the layout). */
export const DATA_OPTIONS = ['hiddenTypes', 'variantCoverage', 'arcThreshold'] as const satisfies ReadonlyArray<keyof LayoutOptions>;

/** Everything the metro layout reads: a change of any of them lays the map out again. */
export const METRO_LAYOUT_OPTIONS = [...METRO_OPTIONS, ...DATA_OPTIONS] as const;
export type MetroLayoutOption = (typeof METRO_LAYOUT_OPTIONS)[number];

/**
 * The metro map's options in its "Advanced" section of the layout panel (not
 * in the dashboard settings), as the lanes keep them under their "Advanced".
 */
export const METRO_ADVANCED_OPTIONS = new Set<keyof LayoutOptions>(['blockDetection', 'blockNoise', 'flowMethod', 'parallelArcs']);

/** Options only the metro map reads: never offered with the lanes (panel, gallery, export legend). */
export const METRO_ONLY_OPTIONS = new Set<keyof LayoutOptions>(['metroWidthScope']);

/** The lanes' main settings, shown outside "Advanced" in the layout panel. */
export const LANES_MAIN_OPTIONS = new Set<keyof LayoutOptions>([
  'direction',
  'laneOrder',
  'showFrequencies',
  'arcLabels',
]);

/** The aspects (selects) the metro style follows; the others only shape the lanes style. */
export const METRO_ASPECTS = new Set<string>(METRO_OPTIONS);

export const ASPECTS: Aspect[] = [
  // ------------------------------------------------------------- Structure
  {
    key: 'direction',
    label: 'Flow direction',
    group: 'Structure',
    choices: [
      { value: 'TB', label: 'Top → bottom', hint: 'Main flow runs downwards.' },
      { value: 'LR', label: 'Left → right', hint: 'Main flow runs to the right.' },
      { value: 'BT', label: 'Bottom → top', hint: 'Main flow runs upwards.' },
      { value: 'RL', label: 'Right → left', hint: 'Main flow runs to the left.' },
    ],
  },
  {
    key: 'blockDetection',
    label: 'Block structure',
    group: 'Structure',
    choices: [
      { value: 'light', label: 'Light cuts on the DFG', hint: 'Inductive-miner cuts (×, →, ∧, ↺) detected on each type\'s DFG; sub-DFGs are projections, no log splitting. Instant.' },
      { value: 'im', label: 'Inductive miner (log)', hint: 'Full inductive miner per object type on the event log (backend, splits the log after every cut). Needs an event log.' },
      { value: 'none', label: 'None', hint: 'No block structure: every type is one column, parallel/choice branches are only spread apart to avoid overlaps.' },
    ],
  },
  {
    key: 'flowMethod',
    label: 'Main flow per type',
    group: 'Structure',
    choices: [
      { value: 'blocks', label: 'From block structure', hint: 'Order of the block tree: sequence order, loop body before redo. Back arcs are the loop-backs. Falls back to greedy FAS without blocks.' },
      { value: 'greedyFas', label: 'Greedy feedback arc set', hint: 'Eades–Lin–Smyth, weighted by frequency: the lightest set of arcs that breaks all cycles points backwards.' },
      { value: 'dfs', label: 'DFS from start', hint: 'Depth-first search from the start node, heaviest arcs first; arcs to an ancestor are loops.' },
      { value: 'springRank', label: 'SpringRank (least squares)', hint: 'Positions minimising Σ w·(p(target) − p(source) − 1)²; arcs pointing to a lower position are loops.' },
      { value: 'bfs', label: 'Distance from start', hint: 'Order by hop distance from the start node (ties by distance to the end).' },
    ],
  },
  {
    key: 'layering',
    label: 'Ranking (layers)',
    group: 'Structure',
    choices: [
      { value: 'compact', label: 'Compact (short arcs)', hint: 'Longest path, then nodes with slack move to the weighted median of their neighbours.' },
      { value: 'longestPath', label: 'Longest path (ASAP)', hint: 'Every activity as early as its predecessors allow.' },
      { value: 'longestPathBottom', label: 'Longest path (ALAP)', hint: 'Every activity as late as its successors allow.' },
    ],
  },
  {
    key: 'terminalPlacement',
    label: 'Start / end nodes',
    group: 'Structure',
    choices: [
      { value: 'laneTop', label: 'Aligned at lane top/bottom', hint: 'All starts on the first rank, all ends on the last, in their lane — like metro termini.' },
      { value: 'adjacent', label: 'Next to first/last activity', hint: 'Each start right before its first activities, each end right after its last.' },
    ],
  },
  // ---------------------------------------------------------- Object types
  {
    key: 'laneOrder',
    label: 'Order of object types',
    group: 'Object types',
    choices: [
      { value: 'minSpan', label: 'Min. arc span (≈ crossings)', hint: 'Permutation minimising the horizontal span of arcs between the types\' lanes (exhaustive up to 8 types).' },
      { value: 'similarity', label: 'Shared activities adjacent', hint: 'Types sharing many activities become neighbours (best Hamiltonian path on the similarity matrix).' },
      { value: 'centerLongest', label: 'Longest flow in the middle', hint: 'The type with the longest main flow in the centre, shorter ones alternately further out.' },
      { value: 'centerFrequent', label: 'Most frequent in the middle', hint: 'Centre-out by number of objects.' },
      { value: 'centerHub', label: 'Hub type in the middle', hint: 'Centre-out by number of activities shared with other types.' },
      { value: 'firstAppearance', label: 'By first appearance', hint: 'Types that start earlier in the flow are further left (staircase).' },
      { value: 'processAreas', label: 'By process areas', hint: 'Types of the same process area are neighbours, areas ordered by level. Needs an event log.' },
      { value: 'alphabetical', label: 'Alphabetical', hint: 'Baseline.' },
      { value: 'manual', label: 'Manual', hint: 'Use the arrows in the legend.' },
    ],
  },
  {
    key: 'crossPlacement',
    label: 'Cross-axis placement',
    group: 'Object types',
    choices: [
      { value: 'lanes', label: 'Strict lanes', hint: 'Each type keeps its own column; shared activities sit between their types.' },
      {
        value: 'columns',
        label: 'Columns (straight main flows)',
        hint: "Activities stand in fixed columns inside their lane; each type's main flow is one straight column. A shared activity stands in the lane of a type whose main flow passes it; each type's arcs enter and leave in its stretch of the node's stripe. Detours run on the side away from the type's loop-backs; parallel arcs in both directions share one line with two heads; terminals carry no name when the lane titles show. Replaces 'Shared activities', 'Arcs of several types' and the flow-side ports of 'Ports on a side'.",
      },
      { value: 'lanesBarycenter', label: 'Lanes + barycentre', hint: 'Lane positions blended with the neighbours\' positions to reduce crossings.' },
      { value: 'sugiyama', label: 'Sugiyama (no lanes)', hint: 'Classic barycentre crossing minimisation, lanes only as start order.' },
    ],
  },
  {
    key: 'sharedPlacement',
    label: 'Shared activities',
    group: 'Object types',
    choices: [
      { value: 'centroid', label: 'Centre of their lanes', hint: 'Mean position over all types of the activity.' },
      { value: 'dominant', label: 'In the dominant lane', hint: 'Lane of the type with most events at the activity.' },
      { value: 'median', label: 'Median lane', hint: 'Median position over the types of the activity.' },
    ],
  },
  {
    key: 'branchPlacement',
    label: 'Choice / parallel branches',
    group: 'Object types',
    choices: [
      { value: 'mainStraight', label: 'Main branch straight', hint: 'The most frequent branch stays on the lane axis, others alternate to the sides.' },
      { value: 'centered', label: 'Symmetric', hint: 'Branches spread symmetrically around the lane axis.' },
      { value: 'none', label: 'Ignore blocks', hint: 'All activities on the lane axis.' },
    ],
  },
  {
    key: 'loopSide',
    label: 'Loops break out to',
    group: 'Object types',
    choices: [
      { value: 'right', label: 'Right side', hint: 'Redo parts and loop-back channels on the right of the flow.' },
      { value: 'left', label: 'Left side', hint: 'Redo parts and loop-back channels on the left of the flow.' },
      { value: 'outer', label: 'Outer side', hint: 'Away from the middle of the drawing.' },
      { value: 'inner', label: 'Inner side', hint: 'Towards the middle of the drawing.' },
      {
        value: 'quiet',
        label: 'Quieter side',
        hint: 'Columns: towards the neighbouring lane that fewer lines and activities cross into near the loops. Otherwise like the outer side.',
      },
    ],
  },
  // ------------------------------------------------------------------ Arcs
  {
    key: 'edgeStyle',
    label: 'Arc routing',
    group: 'Arcs',
    choices: [
      { value: 'bezier', label: 'Flow curves', hint: 'Smooth S-curves with tangents along the flow.' },
      { value: 'orthogonal', label: 'Orthogonal', hint: 'Horizontal/vertical segments with rounded corners; horizontal parts get their own tracks.' },
      { value: 'octilinear', label: 'Subway (45°)', hint: 'Vertical runs with 45° diagonals, like a metro map.' },
      { value: 'polyline', label: 'Polyline', hint: 'Straight segments through the layers (vertical inside a layer).' },
      { value: 'spline', label: 'Spline', hint: 'Catmull-Rom spline through the layer crossing points.' },
      { value: 'straight', label: 'Straight lines', hint: 'Direct line from port to port, ignoring obstacles.' },
    ],
  },
  {
    key: 'backArcStyle',
    label: 'Loop-back arcs',
    group: 'Arcs',
    choices: [
      { value: 'sideChannel', label: 'Side channel', hint: 'Leave the flow sideways, run upwards in a reserved channel, nested loops further out.' },
      { value: 'curve', label: 'Side curve', hint: 'One curve bulging to the side.' },
      { value: 'reversed', label: 'Through the layers', hint: 'Routed like forward arcs, just upwards (classic Sugiyama).' },
    ],
  },
  {
    key: 'portMode',
    label: 'Where arcs attach',
    group: 'Arcs',
    choices: [
      { value: 'flowAndSides', label: 'Flow sides + loops on sides', hint: 'Forward arcs enter on top and leave at the bottom; loops use the left/right sides.' },
      { value: 'flowOnly', label: 'Top in, bottom out only', hint: 'Every arc enters on top and leaves at the bottom, loops wrap around.' },
      { value: 'nearest', label: 'Nearest side', hint: 'The side facing the other end of the arc.' },
      { value: 'center', label: 'Shortest path (center)', hint: 'Aim at the node centre, cut at the border.' },
    ],
  },
  {
    key: 'portSpread',
    label: 'Ports on a side',
    group: 'Arcs',
    choices: [
      { value: 'distributed', label: 'Distributed', hint: 'Every arc gets its own port, sorted to avoid crossings.' },
      { value: 'byType', label: 'One port per type', hint: 'Each object type has a fixed track through every node.' },
      { value: 'single', label: 'One port per side', hint: 'All arcs meet in the middle of the side.' },
    ],
  },
  {
    key: 'bundling',
    label: 'Arcs of several types',
    group: 'Arcs',
    choices: [
      { value: 'highway', label: 'Highway', hint: 'Arcs between the same activities travel together as a tight band.' },
      { value: 'separate', label: 'Separate', hint: 'Every arc is routed on its own.' },
      { value: 'fanned', label: 'Fanned', hint: 'Shared endpoints, bulging apart in the middle.' },
      { value: 'merged', label: 'Merged (striped)', hint: 'One line, striped in the colours of all its types.' },
    ],
  },
  {
    key: 'selfLoopStyle',
    label: 'Self loops',
    group: 'Arcs',
    choices: [
      { value: 'sideLoop', label: 'Loop on the side', hint: 'Teardrop leaving and re-entering the side.' },
      { value: 'cornerRing', label: 'Ring at a corner', hint: 'Small ring on the node\'s corner, one per type.' },
      { value: 'badge', label: 'Badge', hint: '↻ badge with the count, no line.' },
      { value: 'hidden', label: 'Hidden', hint: 'Not drawn.' },
    ],
  },
  {
    key: 'parallelArcs',
    label: 'Arcs inside parallel blocks',
    group: 'Arcs',
    choices: [
      { value: 'dimmed', label: 'Dimmed', hint: 'Interleaving arcs between parallel branches are drawn faint and dashed.' },
      { value: 'normal', label: 'Normal', hint: 'Drawn like every other arc.' },
      { value: 'hidden', label: 'Hidden', hint: 'Not drawn at all.' },
    ],
  },
  {
    key: 'widthScale',
    label: 'Arc width',
    group: 'Arcs',
    choices: [
      { value: 'sqrt', label: 'Square root', hint: 'Width ∝ √frequency.' },
      { value: 'log', label: 'Logarithmic', hint: 'Width ∝ log(frequency).' },
      { value: 'linear', label: 'Linear', hint: 'Width ∝ frequency.' },
      { value: 'rank', label: 'Quantile', hint: 'Width by rank of the frequency.' },
      { value: 'constant', label: 'Constant', hint: 'Every arc has the same width.' },
    ],
  },
  {
    key: 'widthNormalization',
    label: 'Width relative to',
    group: 'Arcs',
    choices: [
      { value: 'perType', label: 'Own object type', hint: 'The heaviest arc of every type gets the maximal width.' },
      { value: 'global', label: 'All arcs', hint: 'One scale for all object types.' },
    ],
  },
  {
    key: 'metroWidthScope',
    label: 'Line width scale',
    group: 'Arcs',
    choices: [
      {
        value: 'type',
        label: 'Within each object type',
        hint: "Every object type's busiest line is the widest: compare lines of one type.",
      },
      {
        value: 'map',
        label: 'Across the whole map',
        hint: 'One scale for all lines: compare lines of different types; rare types get thin lines.',
      },
    ],
  },
  {
    key: 'arrowStyle',
    label: 'Arrow head',
    group: 'Arcs',
    choices: [
      { value: 'triangle', label: 'Triangle', hint: 'Filled triangle.' },
      { value: 'stealth', label: 'Stealth', hint: 'Barbed, concave triangle.' },
      { value: 'open', label: 'Open chevron', hint: 'Open V.' },
      { value: 'circle', label: 'Dot', hint: 'Dot at the target.' },
      { value: 'chevrons', label: 'Chevrons along the arc', hint: 'Small chevrons repeated along the arc, no head.' },
      { value: 'tapered', label: 'Tapered arc', hint: 'The arc gets thinner towards its target.' },
      {
        value: 'plug',
        label: 'Small, one size',
        hint: "A small head of one size on every arc and self loop, however thick the line. With the column placement it points into the arc's type colour on the node's stripe.",
      },
      { value: 'none', label: 'None', hint: 'Direction only from the layout.' },
    ],
  },
  // ------------------------------------------------------------------ Look
  {
    key: 'nodeStyle',
    label: 'Activity style',
    group: 'Look',
    choices: [
      { value: 'box', label: 'Box with type stripe', hint: 'White box, a stripe in the colours of its types.' },
      { value: 'station', label: 'Metro station', hint: 'Bold outline, dots for the lines stopping here.' },
      { value: 'gradient', label: 'Type gradient', hint: 'Filled with the colours of its types (current OC-DFG look).' },
      { value: 'pill', label: 'Pill', hint: 'Rounded, tinted with the dominant type.' },
      { value: 'minimal', label: 'Label only', hint: 'Just the label with type dots.' },
    ],
  },
  {
    key: 'terminalStyle',
    label: 'Start / end style',
    group: 'Look',
    choices: [
      { value: 'circle', label: 'Circle', hint: 'Coloured circle with ▶ / ■.' },
      { value: 'pill', label: 'Pill with name', hint: 'Coloured pill with the type name.' },
      { value: 'bar', label: 'Terminus bar', hint: 'Metro terminus bar.' },
      { value: 'dot', label: 'Small dot', hint: 'Small dot with label beside it.' },
    ],
  },
];

/** The map styles, for the layout panel's switch and the view's quick switch. */
export const MAP_STYLES: Array<{ value: MapStyle; label: string; hint: string }> = [
  { value: 'lanes', label: 'Lanes', hint: 'Activities in lanes per object type; more layout options under Advanced.' },
  {
    value: 'metro',
    label: 'Metro',
    hint: 'A metro map: one station per activity, one line per object type, every arc on a track of its own. Always top to bottom.',
  },
];

/** Project view-settings key of the analysis OC-DFG layout (it was shared with the overview's before). */
export const OCDFG_PROJECT_LAYOUT_KEY = 'ocdfg-variants';

/** Project view-settings key of the overview's OC-DFG layout: each view keeps its own (style included). */
export const OCDFG_OVERVIEW_LAYOUT_KEY = 'ocdfg-overview';

/** Width of the layout panel of an OC-DFG view (px). */
export const LAYOUT_PANEL_WIDTH = 320;

/** Graphs with more arcs are only laid out on request. */
export const MAX_AUTO_LAYOUT_ARCS = 1500;

/** Bounds of the numeric options (sliders, and validation of stored layouts). */
export const NUMERIC_BOUNDS = {
  blockNoise: { min: 0, max: 0.5, step: 0.01 },
  rankGap: { min: 24, max: 140, step: 2 },
  nodeGap: { min: 8, max: 90, step: 2 },
  laneGap: { min: 0, max: 160, step: 4 },
  cornerRadius: { min: 0, max: 30, step: 1 },
  trackGap: { min: 1, max: 16, step: 0.5 },
  minWidth: { min: 0.5, max: 8, step: 0.1 },
  maxWidth: { min: 0.5, max: 16, step: 0.1 },
  arrowSize: { min: 0.4, max: 2.5, step: 0.05 },
  arcOpacity: { min: 0.2, max: 1, step: 0.05 },
} as const satisfies Partial<Record<keyof LayoutOptions, { min: number; max: number; step: number }>>;

export type NumericOption = keyof typeof NUMERIC_BOUNDS;

/** Switches among the options. */
export const BOOLEAN_OPTIONS = ['mergePoints', 'arcHalo', 'fitNodeWidth', 'showFrequencies', 'showLanes', 'showRanks'] as const satisfies ReadonlyArray<keyof LayoutOptions>;

export const ASPECT_BY_KEY: Partial<Record<keyof LayoutOptions, Aspect>> = Object.fromEntries(
  ASPECTS.map((a) => [a.key, a]),
);

/**
 * The defaults: the "Clean lanes" look (lanes and blocks on a column grid,
 * see PRESETS) in the lanes style.
 */
export const DEFAULT_OPTIONS: LayoutOptions = {
  mapStyle: 'lanes',
  direction: 'TB',
  flowMethod: 'blocks',
  blockDetection: 'light',
  blockNoise: 0.05,
  layering: 'compact',
  terminalPlacement: 'laneTop',
  laneOrder: 'minSpan',
  manualLaneOrder: [],
  crossPlacement: 'columns',
  sharedPlacement: 'centroid',
  branchPlacement: 'mainStraight',
  loopSide: 'quiet',
  edgeStyle: 'bezier',
  cornerRadius: 10,
  backArcStyle: 'sideChannel',
  portMode: 'flowAndSides',
  portSpread: 'distributed',
  mergePoints: false,
  bundling: 'highway',
  parallelArcs: 'dimmed',
  selfLoopStyle: 'sideLoop',
  widthScale: 'sqrt',
  widthNormalization: 'perType',
  metroWidthScope: 'type',
  minWidth: 0.8,
  maxWidth: 4.5,
  arrowStyle: 'plug',
  arrowSize: 0.8,
  arcHalo: true,
  arcOpacity: 0.9,
  arcLabels: 'none',
  nodeStyle: 'box',
  terminalStyle: 'circle',
  fitNodeWidth: false,
  showFrequencies: true,
  rankGap: 64,
  nodeGap: 44,
  laneGap: 56,
  trackGap: 5,
  showLanes: true,
  showRanks: false,
  hiddenTypes: [],
  variantCoverage: 1,
  arcThreshold: 0,
};

export interface Preset {
  id: string;
  label: string;
  description: string;
  options: Partial<LayoutOptions>;
}

/**
 * Strict lanes, the defaults before "Clean lanes" took their place: the
 * other presets build on them, so each keeps the look it was made with.
 */
const STRICT_LANES: Partial<LayoutOptions> = {
  crossPlacement: 'lanes',
  loopSide: 'outer',
  minWidth: 1.2,
  maxWidth: 6,
  arrowStyle: 'triangle',
  arrowSize: 1,
  fitNodeWidth: true,
  rankGap: 56,
  nodeGap: 28,
  laneGap: 48,
};

export const PRESETS: Preset[] = [
  {
    id: 'clean',
    label: 'Clean lanes (default)',
    description: "Lanes & blocks on a column grid: each type's main flow runs in one straight column, shared activities stand in a home lane, arcs enter in their type's colour. Finer lines and heads, more room around the activities for self loops.",
    options: {},
  },
  {
    id: 'lanes',
    label: 'Lanes & blocks',
    description: 'One lane per type, block structure, loops in side channels, highways.',
    options: { ...STRICT_LANES },
  },
  {
    id: 'orthogonal',
    label: 'Engineering',
    description: 'Orthogonal arcs on their own tracks, top-in/bottom-out, merge points.',
    options: {
      ...STRICT_LANES,
      edgeStyle: 'orthogonal',
      portMode: 'flowOnly',
      portSpread: 'byType',
      mergePoints: true,
      bundling: 'separate',
      arrowStyle: 'open',
      nodeStyle: 'box',
      widthScale: 'log',
    },
  },
  {
    id: 'classic',
    label: 'Classic Sugiyama',
    description: 'Baseline: no lanes, no blocks, back arcs through the layers.',
    options: {
      ...STRICT_LANES,
      blockDetection: 'none',
      flowMethod: 'greedyFas',
      crossPlacement: 'sugiyama',
      backArcStyle: 'reversed',
      bundling: 'separate',
      portMode: 'center',
      edgeStyle: 'spline',
      nodeStyle: 'gradient',
      showLanes: false,
      layering: 'longestPath',
    },
  },
  {
    id: 'minimal',
    label: 'Minimal ink',
    description: 'Labels only, thin merged arcs, tapered direction.',
    options: {
      ...STRICT_LANES,
      nodeStyle: 'minimal',
      terminalStyle: 'dot',
      bundling: 'merged',
      arrowStyle: 'tapered',
      widthScale: 'sqrt',
      minWidth: 1.5,
      maxWidth: 5,
      arcHalo: false,
      showLanes: false,
      selfLoopStyle: 'badge',
    },
  },
  {
    id: 'horizontal',
    label: 'Left to right',
    description: 'Horizontal flow with flow curves, loops breaking out on the outer side.',
    options: {
      ...STRICT_LANES,
      direction: 'LR',
      edgeStyle: 'bezier',
      loopSide: 'outer',
      nodeStyle: 'pill',
      terminalStyle: 'pill',
    },
  },
];

export function withDefaults(partial: Partial<LayoutOptions> | null | undefined): LayoutOptions {
  const merged = { ...DEFAULT_OPTIONS, ...(partial ?? {}) } as LayoutOptions;
  // Drop unknown enum values (e.g. from an older saved config).
  for (const aspect of ASPECTS) {
    const value = merged[aspect.key] as unknown as string;
    if (!aspect.choices.some((c) => c.value === value)) {
      (merged as unknown as Record<string, unknown>)[aspect.key] = DEFAULT_OPTIONS[aspect.key];
    }
  }
  if (merged.mapStyle !== 'lanes' && merged.mapStyle !== 'metro') merged.mapStyle = DEFAULT_OPTIONS.mapStyle;
  if (!Array.isArray(merged.hiddenTypes)) merged.hiddenTypes = [];
  if (!Array.isArray(merged.manualLaneOrder)) merged.manualLaneOrder = [];
  return merged;
}

/** A random but sensible combination for "surprise me". */
export function randomOptions(base: LayoutOptions, rng: () => number = Math.random): LayoutOptions {
  const next: LayoutOptions = { ...base };
  for (const aspect of ASPECTS) {
    if (aspect.key === 'direction' || aspect.key === 'laneOrder') continue;
    const pick = aspect.choices[Math.floor(rng() * aspect.choices.length)];
    (next as unknown as Record<string, unknown>)[aspect.key] = pick.value;
  }
  if (next.laneOrder === 'manual' || next.laneOrder === 'processAreas') next.laneOrder = 'minSpan';
  return next;
}
