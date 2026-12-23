"""
Isomorphism-grouping strategies for object-centric variant discovery.

Each strategy takes a dict of per-case process-execution graphs and returns
a list of variants — one variant per equivalence class — preserving every
member case_id (used downstream to build executions lists).

What makes two executions equal
    Their graphs are isomorphic with equal event labels and equal edge labels.
    An event label is its activity plus the number of objects per type on the
    event (node attribute ``object_counts``); an edge label is the number of
    objects per type that induce the edge (edge attribute ``type_counts``). So
    an order with one item and an order with three items are two variants. The
    edge attribute ``type`` (type names without counts) is for display; it is
    the fallback for graphs that carry no counts.

Strategies in increasing order of strictness / cost:

  - db_signature   : SQL-side multiset signature on case_events. The only
                     strategy that does NOT take per-case graphs as input —
                     it works directly off the case_events temp table and
                     never builds graphs except for a single representative
                     per bucket. False merges possible.
  - signature      : in-Python sorted multiset of (node_labels, edges_typed).
                     Order-blind, blind to topology beyond direct edges.
  - wl             : Weisfeiler-Lehman graph hash. Sound on real OCEL data;
                     CFI-style false merges are theoretically possible but
                     vanishingly rare.
  - wl+vf2         : WL hash bucketing followed by pairwise VF2 refinement.
                     Recommended default. Sound and exact.
  - exact          : full pairwise VF2 across all cases. Reference oracle.

All strategies (except db_signature) return:
    list[tuple[case_id_representative, list[case_id_members], nx.DiGraph]]

Each grouping function accepts an optional `_progress_bar` keyword argument.
When provided it must be a tqdm-compatible bar (supporting `.update(n)`);
it is advanced once per case processed.
"""

from __future__ import annotations

from collections import defaultdict
from typing import Dict, List, Mapping, Tuple

import duckdb
import networkx as nx


VariantGroup = Tuple[str, List[str], nx.DiGraph]


# ---------------------------------------------------------------------------
# In-memory strategies (operate on pre-built per-case nx.DiGraph instances)
# ---------------------------------------------------------------------------

def _check_cancel(cancel_event) -> None:
    """
    Polled once per case by the in-Python iso loops. When the watchdog in
    `find_variants` trips, the event is set and we raise `TimeoutError` so
    the outer function can re-raise it cleanly.
    """
    if cancel_event is not None and cancel_event.is_set():
        raise TimeoutError("variant grouping cancelled (timeout)")


def _wl_hash(g: nx.DiGraph) -> str:
    """
    Weisfeiler-Lehman graph hash over the node and edge labels (see module
    doc), safe for non-ASCII names.

    networkx hashes its intermediate WL labels with `label.encode("ascii")`, so
    an activity or object type containing anything outside ASCII — an en-dash,
    CJK, an emoji, all valid OCEL 2.0 — raises UnicodeEncodeError. Escaping the
    attributes first sidesteps that; the escape is injective, so two graphs hash
    alike exactly when they did before.
    """
    escaped = nx.DiGraph()
    for node, data in g.nodes(data=True):
        escaped.add_node(node, label=_ascii_escape(_node_label(data)))
    for u, v, data in g.edges(data=True):
        escaped.add_edge(u, v, type=_ascii_escape(_edge_label(data)))
    return nx.weisfeiler_lehman_graph_hash(
        escaped, node_attr="label", edge_attr="type", iterations=3
    )


def format_counts(counts: Mapping[str, int]) -> str:
    """``{"item": 2, "order": 1}`` -> ``"item:2|order:1"``, sorted by type."""
    return "|".join(f"{t}:{n}" for t, n in sorted(counts.items()))


def _node_label(data: Mapping) -> str:
    """Activity plus objects per type, e.g. ``Pick{item:2|order:1}``."""
    return f"{data.get('label', '')}{{{data.get('object_counts', '')}}}"


def _edge_label(data: Mapping) -> str:
    """Objects per type on the edge; the bare types if the graph has no counts."""
    return data.get("type_counts", data.get("type", ""))


def _ascii_escape(value) -> str:
    """Escape a label into pure ASCII, injectively (see `_wl_hash`)."""
    return str(value).encode("unicode_escape").decode("ascii")


def group_signature(
    case_graphs: Dict[str, nx.DiGraph],
    *,
    _progress_bar=None,
    _cancel_event=None,
) -> List[VariantGroup]:
    """Sorted multiset of node and edge labels. Topology-blind."""
    buckets: dict[str, list[str]] = defaultdict(list)
    for cid, g in case_graphs.items():
        _check_cancel(_cancel_event)
        buckets[_struct_signature(g)].append(cid)
        if _progress_bar is not None:
            _progress_bar.update(1)
    return [(members[0], members, case_graphs[members[0]]) for members in buckets.values()]


def group_wl(
    case_graphs: Dict[str, nx.DiGraph],
    *,
    _progress_bar=None,
    _cancel_event=None,
) -> List[VariantGroup]:
    """Bucket by Weisfeiler-Lehman graph hash over node and edge labels."""
    buckets: dict[str, list[str]] = defaultdict(list)
    for cid, g in case_graphs.items():
        _check_cancel(_cancel_event)
        h = _wl_hash(g)
        buckets[h].append(cid)
        if _progress_bar is not None:
            _progress_bar.update(1)
    return [(members[0], members, case_graphs[members[0]]) for members in buckets.values()]


def group_wl_vf2(
    case_graphs: Dict[str, nx.DiGraph],
    *,
    _progress_bar=None,
    _cancel_event=None,
) -> List[VariantGroup]:
    """WL bucketing + VF2 refinement within each bucket. Sound and exact."""
    wl_buckets: dict[str, list[str]] = defaultdict(list)
    for cid, g in case_graphs.items():
        _check_cancel(_cancel_event)
        h = _wl_hash(g)
        wl_buckets[h].append(cid)
        if _progress_bar is not None:
            _progress_bar.update(1)

    groups: list[VariantGroup] = []
    for members in wl_buckets.values():
        if len(members) == 1:
            cid = members[0]
            groups.append((cid, [cid], case_graphs[cid]))
            continue
        # Refine: each member is matched against existing reps in this bucket.
        bucket_groups: list[VariantGroup] = []
        for cid in members:
            _check_cancel(_cancel_event)
            g = case_graphs[cid]
            matched = False
            for i, (rep_id, rep_members, rep_g) in enumerate(bucket_groups):
                if same_variant(g, rep_g):
                    rep_members.append(cid)
                    matched = True
                    break
            if not matched:
                bucket_groups.append((cid, [cid], g))
        groups.extend(bucket_groups)
    return groups


def group_exact(
    case_graphs: Dict[str, nx.DiGraph],
    *,
    _progress_bar=None,
    _cancel_event=None,
) -> List[VariantGroup]:
    """Full pairwise VF2. No bucketing. O(n²) iso checks."""
    groups: list[VariantGroup] = []
    for cid, g in case_graphs.items():
        _check_cancel(_cancel_event)
        matched = False
        for i, (rep_id, rep_members, rep_g) in enumerate(groups):
            if same_variant(g, rep_g):
                rep_members.append(cid)
                matched = True
                break
        if not matched:
            groups.append((cid, [cid], g))
        if _progress_bar is not None:
            _progress_bar.update(1)
    return groups


# ---------------------------------------------------------------------------
# DB-side strategy
# ---------------------------------------------------------------------------

_DB_SIG_SQL = """
WITH ev_labels AS (
    SELECT ce.case_id, ce.event_id,
           e.activity || '{' || COALESCE(c.object_counts, '') || '}' AS label
    FROM case_events ce
    JOIN events e USING(event_id)
    LEFT JOIN case_event_counts c
           ON c.case_id = ce.case_id AND c.event_id = ce.event_id
),
ev_features AS (
    SELECT case_id,
           COUNT(DISTINCT event_id)                   AS n_events,
           STRING_AGG(label, '|' ORDER BY label)      AS activities
    FROM ev_labels
    GROUP BY case_id
),
edge_features AS (
    SELECT case_id,
           STRING_AGG(
               sa || '>' || ta || ':' || edge_type, '|'
               ORDER BY sa, ta, edge_type
           ) AS edges
    FROM (
        SELECT t.case_id, ls.label AS sa, lt.label AS ta,
               STRING_AGG(t.obj_type || ':' || t.n, '|' ORDER BY t.obj_type) AS edge_type
        FROM (
            SELECT ied.case_id, ied.src, ied.tgt, o.obj_type,
                   COUNT(DISTINCT ied.obj_id) AS n
            FROM case_edges ied
            JOIN objects o ON ied.obj_id = o.obj_id
            GROUP BY ied.case_id, ied.src, ied.tgt, o.obj_type
        ) t
        JOIN ev_labels ls ON ls.case_id = t.case_id AND ls.event_id = t.src
        JOIN ev_labels lt ON lt.case_id = t.case_id AND lt.event_id = t.tgt
        GROUP BY t.case_id, t.src, t.tgt, ls.label, lt.label
    )
    GROUP BY case_id
)
SELECT ev.case_id,
       ev.n_events || '#' || ev.activities || '#' || COALESCE(ef.edges, '') AS sig
FROM ev_features ev
LEFT JOIN edge_features ef USING(case_id)
"""


def db_signature_buckets(conn: duckdb.DuckDBPyConnection) -> Dict[str, List[str]]:
    """
    Compute one bucket per cheap multiset signature in pure SQL.
    Requires the TEMP TABLEs `case_events`, `case_edges` and
    `case_event_counts` to be present.

    Returns: dict[signature -> list of case_ids in that bucket].
    """
    rows = conn.execute(_DB_SIG_SQL).fetchall()
    buckets: dict[str, list[str]] = defaultdict(list)
    for case_id, sig in rows:
        buckets[sig].append(case_id)
    return buckets


# ---------------------------------------------------------------------------
# Trace strategy — total order of events with per-event object-type counts
# ---------------------------------------------------------------------------
#
# A "trace" is the timestamp-ordered concatenation of (activity, obj_type:count
# multiset) tuples. Two cases collide iff they share the exact same sequence
# of activities AND the same per-event object-type counts. Over-separates
# isomorphic cases that linearise differently (concurrent events) but is
# the cheapest strategy after `db_signature` and gives a useful baseline
# for "how much does temporal order match structural equivalence?".

_TRACE_SQL = """
WITH event_obj_counts AS (
    SELECT ce.case_id, ce.event_id, o.obj_type, COUNT(*) AS n
    FROM case_events ce
    JOIN event_object eo ON ce.event_id = eo.event_id
    JOIN objects     o   ON eo.obj_id   = o.obj_id
    GROUP BY ce.case_id, ce.event_id, o.obj_type
),
event_obj_sig AS (
    SELECT case_id, event_id,
           STRING_AGG(obj_type || ':' || n, ',' ORDER BY obj_type) AS obj_part
    FROM event_obj_counts
    GROUP BY case_id, event_id
),
event_step AS (
    SELECT ce.case_id, ce.event_id, e.activity, e.timestamp_unix,
           COALESCE(eos.obj_part, '') AS obj_part
    FROM case_events ce
    JOIN events e ON ce.event_id = e.event_id
    LEFT JOIN event_obj_sig eos
           ON eos.case_id = ce.case_id AND eos.event_id = ce.event_id
)
SELECT case_id,
       STRING_AGG(activity || '{' || obj_part || '}', '|'
                  ORDER BY timestamp_unix, event_id) AS trace
FROM event_step
GROUP BY case_id
"""


def trace_buckets(conn: duckdb.DuckDBPyConnection) -> Dict[str, List[str]]:
    """
    Compute one bucket per timestamp-ordered trace in pure SQL.

    Each event in the trace is encoded as `activity{obj_type:n,...}` where
    `obj_type:n` lists the count of objects of each type involved in that
    event. Cases sharing the exact same trace string land in the same bucket.

    Requires a TEMP TABLE `case_events(case_id, event_id)` to be present.

    Returns: dict[trace -> list of case_ids in that bucket].
    """
    rows = conn.execute(_TRACE_SQL).fetchall()
    buckets: dict[str, list[str]] = defaultdict(list)
    for case_id, tr in rows:
        buckets[tr].append(case_id)
    return buckets


# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------

def _struct_signature(g: nx.DiGraph) -> str:
    node_labels = sorted(_node_label(d) for _, d in g.nodes(data=True))
    edges = sorted(
        (
            _node_label(g.nodes[u]),
            _node_label(g.nodes[v]),
            _edge_label(d),
        )
        for u, v, d in g.edges(data=True)
    )
    return f"n:{'|'.join(node_labels)};e:{'|'.join(map(str, edges))}"


def same_variant(g1: nx.DiGraph, g2: nx.DiGraph) -> bool:
    """Exact check that two execution graphs are the same variant (VF2)."""
    return nx.is_isomorphic(
        g1,
        g2,
        node_match=lambda n1, n2: _node_label(n1) == _node_label(n2),
        edge_match=lambda e1, e2: _edge_label(e1) == _edge_label(e2),
    )
