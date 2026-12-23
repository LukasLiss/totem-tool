"""
DuckDB-backed object-centric variant discovery with selectable extraction
and isomorphism strategies.

The single entry point is `find_variants(ocel_db, *, extraction, leading_type, iso)`.
Process executions are extracted via the chosen technique (leading-1hop,
leading-BFS, or connected components — see `extraction.py`); equivalence
classes are computed via the chosen iso strategy (`iso_strategies.py`).

`find_variants_naive_db(ocel_db, leading_type)` is preserved as a thin
backwards-compat wrapper for code that pre-dates the new API.
"""

from __future__ import annotations

import threading
import time
from collections import defaultdict
from contextlib import contextmanager
from typing import Dict, Iterable, Iterator, List, Literal, Optional, Set

import networkx as nx
import polars as pl
from tqdm.auto import tqdm as _tqdm

from ..ocel.ocel_duckdb import OcelDuckDB
from ..progress import as_progress
from . import extraction as _ext
from . import iso_strategies as _iso
from .ocvariants import Variant, Variants


Extraction = Literal["leading_1hop", "leading_bfs", "connected", "resource_aware"]
IsoStrategy = Literal[
    "db_signature", "trace", "signature", "wl", "wl+vf2", "exact"
]


# ---------------------------------------------------------------------------
# Timeout watchdog
# ---------------------------------------------------------------------------

@contextmanager
def _timeout_watchdog(
    ocel_db: OcelDuckDB, timeout_s: Optional[float]
) -> Iterator[Optional[threading.Event]]:
    """
    Hybrid timeout: schedules `conn.interrupt()` (cancels any in-flight SQL)
    and sets a `threading.Event` that pure-Python iso loops poll between
    cases. Returns the event (or `None` when `timeout_s is None`) so the
    grouping functions can receive it via `_cancel_event=`.

    When the watchdog trips, DuckDB raises `RuntimeError("Query interrupted
    by user")` from whatever query is running; `find_variants` catches that
    and re-raises as `TimeoutError`.
    """
    if timeout_s is None or timeout_s <= 0:
        # No timeout — the iso loops will receive None and skip the check.
        yield None
        return

    cancel_event = threading.Event()

    def _trip() -> None:
        cancel_event.set()
        # `interrupt()` is documented to be thread-safe; ignore failures
        # (e.g. connection already closed in a race).
        try:
            ocel_db.conn.interrupt()
        except Exception:
            pass

    timer = threading.Timer(timeout_s, _trip)
    timer.daemon = True
    timer.start()
    try:
        yield cancel_event
    finally:
        timer.cancel()


def _is_interrupted_error(exc: BaseException) -> bool:
    """
    DuckDB surfaces an interrupted query as `_duckdb.InterruptException` on
    modern versions; older versions raised `RuntimeError("...interrupted...")`.
    Match on class name / message rather than importing the specific symbol
    (which moved across releases) so we keep working through upgrades.
    """
    cls = type(exc).__name__.lower()
    return "interrupt" in cls or "interrupt" in str(exc).lower()


# ---------------------------------------------------------------------------
# SQL templates — operate on the case_objs / case_events temp tables
# ---------------------------------------------------------------------------

_CREATE_CASE_EVENTS_SQL = """
CREATE OR REPLACE TEMP TABLE case_events AS
SELECT DISTINCT co.case_id, eo.event_id
FROM case_objs co
JOIN event_object eo ON co.obj_id = eo.obj_id
"""

# case_edges: global EOG (consecutive events for one object) restricted to
# pairs whose both endpoints fall inside the same case
# (= eog.subgraph(case_event_ids)). One row per inducing object.
#
# `{case_object_join}` is empty for the classic extractions (every object may
# induce an edge as long as both events belong to the case) and restricts the
# inducing object to the case's own objects for the resource-aware extraction,
# where the resource is deliberately *not* part of the execution.
_CREATE_CASE_EDGES_SQL = """
CREATE OR REPLACE TEMP TABLE case_edges AS
WITH obj_rn AS (
    SELECT
        eo.obj_id,
        eo.event_id,
        ROW_NUMBER() OVER (
            PARTITION BY eo.obj_id
            ORDER BY e.timestamp_unix, eo.event_id
        ) AS rn
    FROM event_object eo
    JOIN events e ON eo.event_id = e.event_id
),
global_eog AS (
    SELECT a.obj_id, a.event_id AS src, b.event_id AS tgt
    FROM obj_rn a
    JOIN obj_rn b ON a.obj_id = b.obj_id AND b.rn = a.rn + 1
)
SELECT DISTINCT ce1.case_id, g.obj_id, g.src, g.tgt
FROM global_eog g
JOIN case_events ce1 ON g.src = ce1.event_id
JOIN case_events ce2 ON g.tgt = ce2.event_id
                    AND ce1.case_id = ce2.case_id
{case_object_join}
"""

_CASE_OBJECT_JOIN_SQL = (
    "JOIN case_objs co ON co.case_id = ce1.case_id AND co.obj_id = g.obj_id"
)


# Number of objects per type on every event of a case, as the text the grouping
# compares (iso_strategies.format_counts). Restricted to the case's own objects
# exactly when case_edges is.
_CREATE_CASE_EVENT_COUNTS_SQL = """
CREATE OR REPLACE TEMP TABLE case_event_counts AS
SELECT case_id, event_id,
       STRING_AGG(obj_type || ':' || n, '|' ORDER BY obj_type) AS object_counts
FROM (
    SELECT ce.case_id, ce.event_id, o.obj_type, COUNT(DISTINCT eo.obj_id) AS n
    FROM case_events ce
    JOIN event_object eo ON eo.event_id = ce.event_id
    JOIN objects o ON o.obj_id = eo.obj_id
    {case_object_join}
    GROUP BY ce.case_id, ce.event_id, o.obj_type
)
GROUP BY case_id, event_id
"""


def _create_case_event_counts(conn, *, restrict_to_case_objects: bool) -> None:
    """Materialise ``case_event_counts`` (see ``_CREATE_CASE_EVENT_COUNTS_SQL``)."""
    join = "JOIN case_objs co ON co.case_id = ce.case_id AND co.obj_id = eo.obj_id"
    conn.execute(
        _CREATE_CASE_EVENT_COUNTS_SQL.format(
            case_object_join=join if restrict_to_case_objects else ""
        )
    )


def _create_case_edges(conn, *, restrict_to_case_objects: bool) -> None:
    """Materialise ``case_edges`` (see ``_CREATE_CASE_EDGES_SQL``)."""
    conn.execute(
        _CREATE_CASE_EDGES_SQL.format(
            case_object_join=_CASE_OBJECT_JOIN_SQL if restrict_to_case_objects else ""
        )
    )

_NODES_SQL = """
SELECT ce.case_id, ce.event_id, e.activity, e.timestamp_unix,
       COALESCE(c.object_counts, '')
FROM case_events ce
JOIN events e ON ce.event_id = e.event_id
LEFT JOIN case_event_counts c
       ON c.case_id = ce.case_id AND c.event_id = ce.event_id
WHERE ce.case_id IN (SELECT DISTINCT case_id FROM case_edges)
"""

_EDGES_SQL = """
SELECT ce.case_id, ce.src, ce.tgt, ce.obj_id, o.obj_type
FROM case_edges ce
JOIN objects o ON ce.obj_id = o.obj_id
"""


# ---------------------------------------------------------------------------
# Public API
# ---------------------------------------------------------------------------


class _ProgressBar:
    """The subset of the tqdm API the variant pipeline uses, forwarding to a
    :class:`~totem_lib.progress.Progress` reporter (and optionally to a real
    tqdm bar for the terminal)."""

    def __init__(self, progress, bar=None, total: int = 0, message: str = ""):
        self._progress = progress
        self._bar = bar
        self.total = max(0, int(total))
        self.n = 0
        self._message = message
        self._progress.report(0.0, message)

    def __enter__(self):
        if self._bar is not None:
            self._bar.__enter__()
        return self

    def __exit__(self, *exc):
        if self._bar is not None:
            self._bar.__exit__(*exc)
        if not exc[0]:
            self._progress.report(1.0)
        return False

    def reset(self, total: int = 0) -> None:
        self.total = max(0, int(total))
        self.n = 0
        if self._bar is not None:
            self._bar.reset(total=total)

    def update(self, n: int = 1) -> None:
        self.n += n
        if self._bar is not None:
            self._bar.update(n)
        if self.total > 0 and (self.n % 200 == 0 or self.n >= self.total):
            self._progress.report(min(1.0, self.n / self.total))

    def set_postfix_str(self, s: str) -> None:
        if self._bar is not None:
            self._bar.set_postfix_str(s)


def find_variants(
    ocel_db: OcelDuckDB,
    *,
    extraction: Extraction = "leading_1hop",
    leading_type: Optional[str] = None,
    business_object_types: Optional[Iterable[str]] = None,
    business_activities: Optional[Iterable[str]] = None,
    iso: IsoStrategy = "wl+vf2",
    timeout_s: Optional[float] = 10.0,
    verbose: bool = True,
    cases: Optional[Dict[str, Set[str]]] = None,
    progress=None,
) -> Variants:
    """
    Discover object-centric variants from an OcelDuckDB.

    :param ocel_db: A populated OcelDuckDB instance.
    :param extraction: Process-execution extraction technique.
        - "leading_1hop":   case = leading object ∪ direct neighbours (fast).
        - "leading_bfs":    paper Definition 6 — BFS with per-type distance pruning.
        - "connected":      paper Definition 5 — one case per connected component.
        - "resource_aware": one case per connected component of the *business
                            objects*, where two business objects are connected
                            iff they share an event of a *business activity*.
                            Resources (object types that are not business
                            objects) never merge executions and do not induce
                            edges in the variant graphs.
    :param leading_type: Required for "leading_*" extraction; ignored otherwise.
    :param business_object_types: Required for "resource_aware"; ignored otherwise.
    :param business_activities: Optional for "resource_aware" (``None`` = every
        activity connects business objects); ignored otherwise.
    :param iso: Equivalence-class (graph isomorphism) strategy. All of them
        tell object counts apart: executions with one and with three items are
        different variants (see :mod:`~.iso_strategies`).
        - "db_signature": SQL multiset signature. Cheapest, may over-merge.
        - "trace":        SQL timestamp-ordered sequence of
                          (activity, obj_type:count) tuples. Over-separates
                          isomorphic cases whose linearisations differ.
        - "signature":    in-Python multiset of (labels, edges).
        - "wl":           Weisfeiler-Lehman hash only.
        - "wl+vf2":       WL bucketing + VF2 refinement (recommended default).
        - "exact":        full pairwise VF2.
    :param timeout_s: Wall-clock budget for the whole call in seconds.
        On expiry, in-flight SQL is interrupted via `conn.interrupt()` and
        pure-Python iso loops abort between cases; `TimeoutError` is raised.
        Pass `None` to disable (used by offline evaluation scripts).
    :param verbose: Show per-step progress bars in the terminal.
    :param cases: Pre-extracted ``case_id -> object ids`` (e.g. from
        :func:`~.process_executions.extract_process_executions`). When given,
        the extraction step is skipped and ``extraction`` only decides how the
        case graphs are built.
    :param progress: Optional ``callback(fraction, message)`` reporting the
        four steps (see :mod:`totem_lib.progress`); raising inside it aborts
        the discovery.
    :return: Variants sorted by support descending.
    """
    if extraction in ("leading_1hop", "leading_bfs") and leading_type is None and cases is None:
        raise ValueError(f"extraction='{extraction}' requires leading_type")
    if extraction == "resource_aware" and not business_object_types and cases is None:
        raise ValueError("extraction='resource_aware' requires business_object_types")
    if extraction not in _ext.EXTRACTIONS:
        raise ValueError(f"unknown extraction: {extraction!r}")

    _bar_kw = dict(dynamic_ncols=True, leave=True, disable=not verbose)

    def _msg(s: str) -> None:
        if verbose:
            _tqdm.write(s)

    total_t0 = time.time()
    conn = ocel_db.conn
    progress = as_progress(progress)

    with _timeout_watchdog(ocel_db, timeout_s) as cancel_event:
        try:
            return _find_variants_inner(
                ocel_db, conn, extraction, leading_type, iso,
                cancel_event, _bar_kw, _msg, total_t0,
                business_object_types=business_object_types,
                business_activities=business_activities,
                cases=cases,
                progress=progress,
            )
        except TimeoutError:
            raise
        except Exception as exc:
            # DuckDB's "Query interrupted..." raised from inside a `.execute()`
            # call → re-classify as TimeoutError. The cancel_event check is
            # belt-and-braces: if interrupted from outside the watchdog
            # somehow, we don't want to mis-label that as our timeout.
            if (
                cancel_event is not None
                and cancel_event.is_set()
                and _is_interrupted_error(exc)
            ):
                raise TimeoutError(
                    f"find_variants timed out after {timeout_s}s"
                ) from exc
            raise


def _find_variants_inner(
    ocel_db: OcelDuckDB,
    conn,
    extraction: Extraction,
    leading_type: Optional[str],
    iso: IsoStrategy,
    cancel_event: Optional[threading.Event],
    _bar_kw: dict,
    _msg,
    total_t0: float,
    *,
    business_object_types: Optional[Iterable[str]] = None,
    business_activities: Optional[Iterable[str]] = None,
    cases: Optional[Dict[str, Set[str]]] = None,
    progress=None,
) -> Variants:
    """The actual `find_variants` body — split out so the timeout context
    manager wraps the whole thing cleanly."""
    progress = as_progress(progress)
    verbose = not _bar_kw.get("disable", False)

    def _bar(lo: float, hi: float, message: str, total: int = 0, **kw) -> _ProgressBar:
        """A progress bar for one step: terminal tqdm when verbose, always
        the ``progress`` reporter (its sub-range ``[lo, hi]``)."""
        real = _tqdm(total=total, **kw, **_bar_kw) if verbose else None
        return _ProgressBar(progress.sub(lo, hi, message), real, total=total, message=message)

    # ---- Step 1: extract cases (unless the caller already did) ----
    if cases is None:
        _extract_label = (
            f"[1/4] extracting ({extraction}"
            + (f" · {leading_type}" if leading_type else "")
            + ")"
        )
        with _bar(
            0.0, 0.3, "Extracting process executions",
            total=0,
            desc=_extract_label,
            unit="obj",
            bar_format="{desc}: {n_fmt}/{total_fmt} {bar} [{elapsed}, {rate_fmt}]",
        ) as pb:
            cases = _ext.extract_cases(
                conn,
                extraction,
                leading_type=leading_type,
                business_object_types=business_object_types,
                business_activities=business_activities,
                _progress_bar=pb,
            )
            pb.set_postfix_str(f"→ {len(cases):,} cases")

    if not cases:
        return Variants([])

    # ---- Step 2: materialise case tables ----
    _table_names = ["case_objs", "case_events", "case_edges", "case_event_counts"]
    with _bar(
        0.3, 0.45, "Building case tables",
        total=3,
        desc="[2/4] building case tables",
        unit="table",
        bar_format="{desc}: {n_fmt}/{total_fmt} {bar} [{elapsed}]",
    ) as pb:
        _materialise_case_objs(conn, cases)
        pb.set_postfix_str("case_objs ✓")
        pb.update(1)

        conn.execute(_CREATE_CASE_EVENTS_SQL)
        pb.set_postfix_str("case_events ✓")
        pb.update(1)

        _create_case_edges(
            conn, restrict_to_case_objects=(extraction == "resource_aware")
        )
        _create_case_event_counts(
            conn, restrict_to_case_objects=(extraction == "resource_aware")
        )
        pb.set_postfix_str("case_edges ✓")
        pb.update(1)

    # Cases with at least one edge — matches the legacy naive 0-edge filter.
    cases_with_edges = {
        r[0] for r in conn.execute("SELECT DISTINCT case_id FROM case_edges").fetchall()
    }
    n_filtered = len(cases) - len(cases_with_edges)
    if n_filtered:
        # `_msg` itself respects the verbose flag (it's the closure passed in).
        _msg(f"         {n_filtered} case(s) skipped (no edges)")

    # ---- Step 3: group into variants ----
    n_cases = len(cases_with_edges)
    case_event_lists = _fetch_case_event_lists(conn, cases_with_edges)

    if iso in ("db_signature", "trace"):
        with _bar(
            0.45, 0.9, f"Grouping executions ({iso})",
            total=1,
            desc=f"[3/4] grouping ({iso})",
            unit="query",
            bar_format="{desc} {bar} [{elapsed}]",
        ) as pb:
            if iso == "db_signature":
                groups = _group_db_signature(conn, cases_with_edges)
            else:
                groups = _group_trace(conn, cases_with_edges)
            pb.set_postfix_str(f"→ {len(groups):,} variants")
            pb.update(1)
    else:
        with _bar(
            0.45, 0.65, "Building execution graphs",
            total=n_cases,
            desc="[3/4] building case graphs",
            unit="case",
            bar_format="{desc}: {n_fmt}/{total_fmt} {bar} [{elapsed}, {rate_fmt}]",
        ) as pb:
            case_graphs = _build_case_graphs(conn, _progress_bar=pb)

        _iso_label = f"[3/4] grouping ({iso})"
        with _bar(
            0.65, 0.9, f"Grouping executions ({iso})",
            total=n_cases,
            desc=_iso_label,
            unit="case",
            bar_format="{desc}: {n_fmt}/{total_fmt} {bar} [{elapsed}, {rate_fmt}]",
        ) as pb:
            if iso == "signature":
                groups = _iso.group_signature(
                    case_graphs, _progress_bar=pb, _cancel_event=cancel_event,
                )
            elif iso == "wl":
                groups = _iso.group_wl(
                    case_graphs, _progress_bar=pb, _cancel_event=cancel_event,
                )
            elif iso == "wl+vf2":
                groups = _iso.group_wl_vf2(
                    case_graphs, _progress_bar=pb, _cancel_event=cancel_event,
                )
            elif iso == "exact":
                groups = _iso.group_exact(
                    case_graphs, _progress_bar=pb, _cancel_event=cancel_event,
                )
            else:
                raise ValueError(f"unknown iso strategy: {iso!r}")
            pb.set_postfix_str(f"→ {len(groups):,} variants")

    # ---- Step 4: format Variant objects ----
    with _bar(
        0.9, 1.0, "Formatting variants",
        total=len(groups),
        desc="[4/4] formatting variants",
        unit="variant",
        bar_format="{desc}: {n_fmt}/{total_fmt} {bar} [{elapsed}]",
    ) as pb:
        variant_list = _format_variants(groups, case_event_lists, _progress_bar=pb)

    total_exec = sum(len(x.executions) for x in variant_list)
    elapsed = time.time() - total_t0
    _msg(
        f"\n  ✓ {len(variant_list)} variant(s) · {total_exec:,} execution(s)"
        f"  [{elapsed:.2f}s total]"
    )

    return Variants(variant_list)


def find_variants_naive_db(ocel_db: OcelDuckDB, leading_type: str) -> Variants:
    """Backwards-compat wrapper: leading_1hop extraction + exact VF2 isomorphism.

    Explicitly disables the timeout to preserve pre-timeout semantics for
    existing offline/evaluation callers.
    """
    return find_variants(
        ocel_db,
        extraction="leading_1hop",
        leading_type=leading_type,
        iso="exact",
        timeout_s=None,
    )


# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------


def _materialise_case_objs(conn, cases: Dict[str, set]) -> None:
    """Register `cases` as the TEMP TABLE case_objs(case_id, obj_id)."""
    rows = [(cid, oid) for cid, objs in cases.items() for oid in objs]
    df = pl.DataFrame(  # noqa: F841 — picked up by DuckDB replacement scan
        {
            "case_id": [r[0] for r in rows],
            "obj_id": [r[1] for r in rows],
        },
        schema={"case_id": pl.Utf8, "obj_id": pl.Utf8},
    )
    conn.execute("CREATE OR REPLACE TEMP TABLE case_objs AS SELECT * FROM df")


def _fetch_case_event_lists(
    conn, allowed: set[str] | None = None
) -> Dict[str, List[str]]:
    """Return case_id -> list of event_ids, optionally restricted to `allowed`."""
    rows = conn.execute("SELECT case_id, event_id FROM case_events").fetchall()
    out: dict[str, list[str]] = defaultdict(list)
    for cid, eid in rows:
        if allowed is None or cid in allowed:
            out[cid].append(eid)
    return out


def _build_case_graphs(conn, _progress_bar=None) -> Dict[str, nx.DiGraph]:
    """Build one nx.DiGraph per case from the case_events temp table."""
    nodes_rows = conn.execute(_NODES_SQL).fetchall()
    edges_rows = conn.execute(_EDGES_SQL).fetchall()

    instance_nodes: dict[str, dict[str, dict]] = defaultdict(dict)
    for case_id, event_id, activity, ts, object_counts in nodes_rows:
        instance_nodes[case_id][event_id] = {
            "label": activity,
            "object_counts": object_counts,
            "timestamp": int(ts) if ts is not None else 0,
        }

    instance_edges: dict[str, dict[tuple, dict]] = defaultdict(
        lambda: defaultdict(lambda: {"types": defaultdict(set), "objects": set()})
    )
    for case_id, src, tgt, obj_id, obj_type in edges_rows:
        edata = instance_edges[case_id][(src, tgt)]
        edata["types"][obj_type].add(obj_id)
        edata["objects"].add(obj_id)

    graphs: dict[str, nx.DiGraph] = {}
    for case_id, nodes in instance_nodes.items():
        g = nx.DiGraph()
        for event_id, attrs in nodes.items():
            g.add_node(event_id, **attrs)
        for (src, tgt), edata in instance_edges.get(case_id, {}).items():
            g.add_edge(
                src,
                tgt,
                type="|".join(sorted(edata["types"])),
                type_counts=_iso.format_counts(
                    {t: len(objs) for t, objs in edata["types"].items()}
                ),
                objects=sorted(edata["objects"]),
            )
        graphs[case_id] = g
        if _progress_bar is not None:
            _progress_bar.update(1)
    return graphs


def _build_one_case_graph(conn, case_id: str) -> Optional[nx.DiGraph]:
    """Build a single representative graph for `case_id`."""
    nodes_rows = conn.execute(
        """
        SELECT ce.event_id, e.activity, e.timestamp_unix
        FROM case_events ce
        JOIN events e ON ce.event_id = e.event_id
        WHERE ce.case_id = $cid
        """,
        {"cid": case_id},
    ).fetchall()
    edges_rows = conn.execute(
        """
        SELECT ce.src, ce.tgt, ce.obj_id, o.obj_type
        FROM case_edges ce
        JOIN objects o ON ce.obj_id = o.obj_id
        WHERE ce.case_id = $cid
        """,
        {"cid": case_id},
    ).fetchall()

    if not edges_rows:
        return None

    g = nx.DiGraph()
    for event_id, activity, ts in nodes_rows:
        g.add_node(event_id, label=activity, timestamp=int(ts) if ts is not None else 0)

    by_pair: dict[tuple, dict] = defaultdict(lambda: {"types": set(), "objects": set()})
    for src, tgt, obj_id, obj_type in edges_rows:
        by_pair[(src, tgt)]["types"].add(obj_type)
        by_pair[(src, tgt)]["objects"].add(obj_id)
    for (src, tgt), edata in by_pair.items():
        g.add_edge(
            src,
            tgt,
            type="|".join(sorted(edata["types"])),
            objects=sorted(edata["objects"]),
        )
    return g


def _group_db_signature(
    conn,
    cases_with_edges: set[str],
) -> List[_iso.VariantGroup]:
    """
    Bucket cases by SQL-side signature, then build a representative graph
    only for the first rep of each bucket.
    """
    return _group_from_sql_buckets(
        conn, cases_with_edges, _iso.db_signature_buckets(conn)
    )


def _group_trace(
    conn,
    cases_with_edges: set[str],
) -> List[_iso.VariantGroup]:
    """
    Bucket cases by their timestamp-ordered trace (with per-event obj-type
    counts), then build a representative graph only for the first rep of
    each bucket.
    """
    return _group_from_sql_buckets(
        conn, cases_with_edges, _iso.trace_buckets(conn)
    )


def _group_from_sql_buckets(
    conn,
    cases_with_edges: set[str],
    buckets: Dict[str, List[str]],
) -> List[_iso.VariantGroup]:
    """Common bucket → VariantGroup conversion for SQL-only iso strategies."""
    groups: list[_iso.VariantGroup] = []
    for _key, members in buckets.items():
        members = [cid for cid in members if cid in cases_with_edges]
        if not members:
            continue
        rep_id = members[0]
        rep_graph = _build_one_case_graph(conn, rep_id)
        if rep_graph is None:
            continue
        groups.append((rep_id, members, rep_graph))
    return groups


def _format_variants(
    groups: List[_iso.VariantGroup],
    case_event_lists: Dict[str, List[str]],
    _progress_bar=None,
) -> List[Variant]:
    out: list[Variant] = []
    for i, (_rep_id, members, rep_graph) in enumerate(groups):
        executions = [case_event_lists.get(cid, []) for cid in members]
        if "sequence" not in rep_graph.graph:
            rep_graph.graph["sequence"] = [
                d["label"]
                for _, d in sorted(
                    rep_graph.nodes(data=True),
                    key=lambda x: x[1].get("timestamp", 0),
                )
            ]
        out.append(
            Variant(
                vid=f"variant_{i}",
                support=len(members),
                executions=executions,
                graph=rep_graph,
                case_ids=list(members),
            )
        )
        if _progress_bar is not None:
            _progress_bar.update(1)
    out.sort(key=lambda v: v.support, reverse=True)
    return out
