# OC-DFG Conformance — implementation notes

User-facing description: [user-guide/ocdfg-conformance.md](user-guide/ocdfg-conformance.md).
Method: Gyunam Park, Jan Niklas Adams, Wil M.P. van der Aalst, *Conformance Checking and
Performance Analysis Using Object-Centric Directly-Follows Graphs*. The authors' reference
implementation is [Explori](https://github.com/gyunamister/Explori), built on `ocpa`.

Checks an object-centric event log against a stored OC-DFG model asset
(`schema: "ocdfg"`, see [MODEL_EDITORS.md](MODEL_EDITORS.md)) and draws every deviation on
the OC-DFG itself.

## The approach: decompose and recombine

1. Split the OC-DFG into one DFG per object type.
2. Split the OCEL into one trace per object.
3. Align each (trace, DFG) pair on its own.
4. Draw the deviations from every object type back onto the one picture.

**The stored model carries no frequencies.** It is a structural document — activities, typed
edges, and the `__start__:<type>` / `__end__:<type>` pseudo nodes. So the check is "does this
arc exist for this object type", never "is this arc frequent enough". That is also why the
conformance canvas turns the node frequency labels off.

## Library (`totem_lib/src/totem_lib/dfg/conformance/`)

| Module | Content |
| --- | --- |
| `projection.py` | `project_ocdfg_asset(asset) -> {object_type: ProjectedDfg}` (§4.1). Also the single definition of `OCDFG_START_PREFIX` / `OCDFG_END_PREFIX`, which `backend/api/asset_formats.py` imports rather than respelling. |
| `traces.py` | `object_traces(ocel_db, object_types)` (§4.2) — one DuckDB query ordered by `(timestamp_unix, event_id)`, the same total order `NewOCDFGDb.from_ocel_db` uses, streamed in batches and grouped per object. |
| `alignment.py` | `align_trace(dfg, trace) -> DfgAlignment`, and `align_object_traces` with the variant cache and the budget. |
| `deviations.py` | `aggregate_deviations(...) -> [DeviationArc]` (§4.4). |
| `result.py` | `load_conformance_input` (touches DuckDB) / `conformance_from_input` (pure), composed by `conformance_of_ocdfg`. |

### Why the search is not a Petri-net alignment

The paper's DFG-to-workflow-net translation makes **places out of nodes** and **transitions
out of edges**: for an edge `(s, t)` there are arcs `s → (s,t) → t`, the transition is
labelled `t`, and the transition into `end` is silent. That net is a **state machine** — one
token, and its position is "which DFG node am I in".

So an optimal alignment is a shortest path over `(i, node)`, where `i` is how much of the
trace has been consumed. Costs are only 0 or 1, so **0-1 BFS over a deque** finds the optimum
in linear time. No pm4py, no synchronous product net, no A* heuristic.

| Move | Transition | Cost |
| --- | --- | --- |
| Synchronous | `(i,n) → (i+1, trace[i])` when the edge `(n, trace[i])` exists | 0 |
| Log move | `(i,n) → (i+1, n)` | 1 |
| Model move | `(i,n) → (i, t)` for an edge `(n,t)` | 1 |
| Silent (τ) model move | `(i,n) → (i, end)` | 0 |

Start `(0, start_ot)`, goal `(len(trace), end_ot)`. The τ move into `end` is free and may fire
at any point; `end` has no outgoing edges, so firing it early just turns the remaining events
into trailing log moves — which is exactly what the paper draws.

**The tie-break is fixed and load-bearing.** Optimal alignments are not unique and the
*picture* depends on which one is chosen, so relaxations go in the order synchronous, log,
model (successors sorted by name), and only a strictly cheaper path replaces an existing one.
The first optimal path discovered therefore wins, and the same log and model always draw the
same thing.

**The variant cache is what makes it usable.** Results are memoised per
`(object_type, tuple(trace))`. On `container_logistics` that collapses 13,882 objects into a
few hundred distinct searches.

### Deviation placement (§4.4)

Anchored on synchronous moves; silent moves are ignored and the pseudo nodes are the anchors
at either end.

| Where the log move sits | Arc drawn |
| --- | --- |
| before the first synchronous move | `start_ot ⇢ a` |
| between synchronous moves on `a` and `b` | `a ⇢ b` |
| …and its activity equals `a` | dotted self-loop on `a` |
| …and its activity equals `b` | dotted self-loop on `b` |
| after the last synchronous move | `a ⇢ end_ot` |
| no synchronous moves at all | `start_ot ⇢ end_ot` |

The two self-loop cases are checked **in that order** — the paper checks `a` first, and when
`a == b` the choice is visible.

A model move becomes an arc from the previous anchor to the next, recording the
nodes it bypassed. The paper gives no rule for a *chain* of model moves; here every model move
between the same pair of anchors collapses into **one** arc listing every skipped node, because
drawing one arc per skipped node would multiply a single deviation into several.

Hovering a deviation names the activity behind it — `skipped_nodes` for a model move,
`activities` for a log move — because the arc is anchored between the moves that *matched* and
so never points at the offending node itself.

Each arc carries both an **object** count and an **event** count. The paper labels event
counts in Fig. 5(g) and object counts in its case study; the UI shows objects on the arc and
both in the tooltip.

### Fitness

`1 − total_cost / (trace length + shortest path through the model)`, count-weighted per object
type and overall. An object type with no objects, or a model whose end node is unreachable,
scores `None` — never `0.0`, so "no data" cannot be read as "terrible". A layer that has edges
but no start-to-end path is listed in `object_types_without_path`: every one of its objects comes
back unalignable and no deviation is drawn, which would otherwise look exactly like "nothing to
report". `to_dict()` is
deterministically ordered and survives `json.dumps(..., allow_nan=False)`.

## Backend

| Endpoint | Body | Response |
| --- | --- | --- |
| `POST /api/files/<pk>/ocdfg_conformance/` | `asset_id`, optional `max_objects` (default 100k) and `timeout_s` (1–240, default 120) | `{file_id, asset_id, max_objects, timeout_s, **result.to_dict()}` |

`backend/api/views/ocdfg_conformance.py`, a mixin on `EventLogViewSet`. It honours the global
filter (`_filter_shadow`) and is a cancellable job. **The log is read under the per-file lock
and the search runs after it is released** — hence the `load_conformance_input` /
`conformance_from_input` split; holding the lock through a two-minute alignment would block
every other request for the same file. A test asserts that ordering.

The asset ladder answers each failure distinctly: unseen asset 404, wrong project 400, wrong
type 400, unparseable model 400. Validation never opens the OCEL.

## Frontend

`frontend/src/components/ocdfg-conformance/`: `OcdfgConformanceView` (Conformance → OC-DFG
Conformance), `OcdfgAssetSelector`, `useOcdfgConformanceWorkflow`, `visualizationPreparation`
(the ready/invalid/empty gate), `OcdfgConformanceSummary`, `modelGraph.ts` and
`OcdfgConformanceVisualization`. API client: `src/api/ocdfgConformanceApi.ts`.

The canvas is the **existing** OC-DFG renderer (`react_component/ocdfg-layout/`), which is
bespoke SVG, not React Flow. `assetToLabGraph` builds a `LabGraph` from the stored model and
appends the deviations as arcs carrying `ArcDeviation`; `LanesCanvas`'s `ArcShape` draws a log
move **dotted** and a model move **solid with a dark casing** (a slate-800 outline under the
coloured line), both in a brightened (`vivid`, `deviationColors.ts`) version of the object
type's colour and at full opacity, so they carry against the model. The casing tells a model
move from the solid model arcs by shape, not by colour alone. `vivid` raises the saturation and
then lowers the lightness until the colour has at least **3:1** contrast against white (the WCAG
minimum for graphics), so light types (lime, green, amber, cyan) do not fade into the pale grey
model. A deviation is never styled as a parallel ("interleave") arc: no dash, no dimming.

`deviationEmphasis` controls how far the model is pushed back. The conformance view always
asks for `greyscale`, which renders every model arc and node in grey so only the deviations
carry colour; `none` is the ordinary per-type colouring and stays the default, so the OC-DFG
discovery views are unaffected. Under `greyscale` the lane titles and start/end labels keep the
type colour, darkened to at least 4.5:1 (`readableOnWhite`), so they stay legible.
Deviations are rendered in a sibling SVG group **outside** the one the token animation fades,
so pressing play dims the model and leaves the deviations at full strength.

Deviation arcs are **exempt from the coverage and weight sliders** (`filterGraph`): a deviation
is usually rare by definition, so the sliders would hide exactly what the view exists to show.
Only hiding its object type hides it. Likewise `computeLayout` keeps them under the layout
options that hide arcs: `parallelArcs: 'hidden'` hides only model arcs, and under
`selfLoopStyle: 'hidden'` or `'badge'` a deviating self loop is drawn as a `cornerRing`, keeping
its dotted line and its count. A deviation's count label follows hover focus like the arc, and
the frequency labels (`arcLabels: 'frequency'`) skip deviations so they carry one number.

## Limitations, inherited from the method

**Local alignments can disagree.** An activity shared by several object types can be a model
move in one object's alignment and a synchronous move in another's. The paper has no
recombination step that reconciles them, so the global picture can be incoherent — an offer
cancelled while its application is not. Nothing here fixes that; the per-type arcs simply show
what each type's own alignment concluded.

**DFGs serialise concurrency.** Genuinely parallel activities appear as a sequence, so a model
move can be reported where the real process simply did two things in the other order.

## Tests

- `totem_lib/tests/dfg/test_ocdfg_conformance_projection.py` — projection and traces,
  including that the directly-follows pairs derived from traces are exactly the edges
  `NewOCDFGDb` discovers.
- `totem_lib/tests/dfg/test_ocdfg_conformance_contract.py` — an exhaustive-search oracle, the
  paper's Fig. 4 alignments and Fig. 5(g) arc counts pinned exactly, the `None`-not-zero and
  empty-model cases, and the JSON determinism contract.
- `backend/api/test_ocdfg_conformance.py` — the error ladder, the global filter, the
  lock-then-search ordering, and that validation errors never open the OCEL.
- `frontend/src/components/ocdfg-conformance/*.test.ts(x)` and
  `react_component/ocdfg-layout/__tests__/deviationArcs.test.ts`.

**A discovered model is perfectly fitting on the log it came from.** That invariant is pinned
in both the library and the API tests, and it is the quickest way to tell whether a change
broke the projection or the search.
