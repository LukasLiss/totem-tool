"""
OCCN vs OCPN on the most frequent variants of a log.

An OCCN and an OCPN are discovered from the k most frequent variants only (default 3,
no OCCN marker filter). Then every process execution of the whole log is checked on
both nets, and the executions are counted as fitting or not fitting:

- OCCN: the OCCN conformance check (exhaustive replay), one verdict per execution.
- OCPN, flattened replay: the tool's OCPN fitness (token-based replay per object type)
  computed for each execution on its own; fitting only at a fitness of exactly 1.
- OCPN, alignment: fitting only if an object-centric alignment of cost 0 exists. Unlike
  the flattened replay, this also requires the object types to synchronise.

Process executions are read from an events column (default ``px_con_comp``).

Two definitions of a variant are evaluated:

- ``tool``: the variant column stored by the variants explorer (``variant_con_comp``).
  A column stored before the explorer told object counts apart can mix executions with
  1 and with 4 materials in one variant; one stored since equals ``cardinality``.
- ``cardinality``: computed here; events and edges carry the number of objects per
  type, so executions of one variant have the same object counts.

The log file is copied first and never written to.

Usage (from the repository root):

    node scripts/run-python.js totem_lib/evaluation/occn_vs_ocpn_top_variants.py \\
        --log backend/user_files/diss_p2p.duckdb

Results go to evaluation/results/runs/<timestamp>_occn-vs-ocpn/ (gitignored): per
variant definition the two nets (importable as model assets), the verdict of every
execution, and one summary.json / summary.md.
"""

from __future__ import annotations

import argparse
import csv
import json
import shutil
import sys
import tempfile
from collections import Counter, defaultdict
from concurrent.futures import ProcessPoolExecutor
from datetime import datetime
from pathlib import Path

_TOTEM_LIB = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(_TOTEM_LIB / "src"))
sys.path.insert(0, str(_TOTEM_LIB))

import networkx as nx  # noqa: E402

from evaluation.algorithms import quiet  # noqa: E402
from totem_lib.oc_alignments.alignment import compute_oc_alignment  # noqa: E402
from totem_lib.oc_alignments.execution import ProcessExecution, load_stored_executions  # noqa: E402
from totem_lib.occn import occn_to_dict  # noqa: E402
from totem_lib.occn.discover import discover_occn  # noqa: E402
from totem_lib.occn.replay_fitness import occn_replay_fitness  # noqa: E402
from totem_lib.occn.replay_units import (  # noqa: E402
    STORED_COLUMN_REPLAY_STRATEGY,
    extract_occn_replay_units,
)
from totem_lib.ocel.ocel_duckdb import OcelDuckDB  # noqa: E402
from totem_lib.ocpn.flattened_replay import flattened_token_based_replay  # noqa: E402
from totem_lib.ocpn.ocpn_db import discover_ocpn_db  # noqa: E402
from totem_lib.variants.iso_strategies import group_wl_vf2  # noqa: E402

RESULTS = Path(__file__).resolve().parent / "results" / "runs"
DEFINITIONS = ("tool", "cardinality")


# ---------------------------------------------------------------------------
# Executions and variants
# ---------------------------------------------------------------------------

def type_counts(event) -> dict[str, int]:
    return {t: len(ids) for t, ids in event.objects_by_type().items()}


def object_counts(execution: ProcessExecution) -> dict[str, int]:
    """Number of distinct objects per type in the execution."""
    return dict(Counter(execution.object_types_by_object.values()))


def cardinality_graph(execution: ProcessExecution) -> nx.DiGraph:
    """The execution graph with object counts in the node and edge labels."""
    graph = nx.DiGraph()
    last: dict[str, str] = {}
    edges: dict[tuple[str, str], Counter] = defaultdict(Counter)
    for event in execution.events:
        counts = ",".join(f"{t}:{n}" for t, n in sorted(type_counts(event).items()))
        graph.add_node(event.event_id, label=f"{event.activity}{{{counts}}}")
        for object_type, ids in event.objects_by_type().items():
            for obj in ids:
                if obj in last:
                    edges[(last[obj], event.event_id)][object_type] += 1
                last[obj] = event.event_id
    for (source, target), counts in edges.items():
        graph.add_edge(source, target,
                       type="|".join(f"{t}:{n}" for t, n in sorted(counts.items())))
    return graph


def variants_of(definition: str, conn, executions, execution_column: str,
                variant_column: str) -> list[tuple[str, list[str]]]:
    """(variant id, execution ids), most frequent first, ties by id."""
    if definition == "tool":
        members = defaultdict(set)
        for variant, execution in conn.execute(
                f'SELECT DISTINCT "{variant_column}", "{execution_column}" FROM events').fetchall():
            members[variant].add(execution)
        groups = [(v, sorted(m)) for v, m in members.items()]
    else:
        groups = [(representative, sorted(m)) for representative, m, _ in
                  group_wl_vf2({e.execution_id: cardinality_graph(e) for e in executions})]
    return sorted(groups, key=lambda g: (-len(g[1]), g[0]))


def subset_log(source: Path, target: Path, execution_column: str, execution_ids) -> OcelDuckDB:
    """A copy of the log with only these executions and the objects they touch."""
    shutil.copy(source, target)
    db = OcelDuckDB.load(str(target))
    conn = db.conn
    conn.execute("CREATE TEMP TABLE keep AS SELECT unnest(?) AS id", [list(execution_ids)])
    conn.execute(f'DELETE FROM events WHERE "{execution_column}" IS NULL '
                 f'OR "{execution_column}" NOT IN (SELECT id FROM keep)')
    conn.execute("DELETE FROM event_object WHERE event_id NOT IN (SELECT event_id FROM events)")
    conn.execute("DELETE FROM objects WHERE obj_id NOT IN (SELECT obj_id FROM event_object)")
    return db


# ---------------------------------------------------------------------------
# OCPN checks
# ---------------------------------------------------------------------------

def flattened_fitness(ocpn: dict, execution: ProcessExecution) -> float:
    """The tool's OCPN fitness of one execution: the mean over its object types."""
    traces: dict[str, list[str]] = defaultdict(list)
    for event in execution.events:
        for ids in event.objects_by_type().values():
            for obj in ids:
                traces[obj].append(event.activity)
    by_type: dict[str, Counter] = defaultdict(Counter)
    for obj, trace in traces.items():
        by_type[execution.object_types_by_object[obj]][tuple(trace)] += 1
    result = flattened_token_based_replay(ocpn, by_type)
    if any(t.unmapped_activities for t in result.object_types):
        return 0.0  # an activity the net does not have at all
    return result.average_fitness


def canonical(execution: ProcessExecution) -> tuple:
    """Equal for executions that differ only in object, event ids and times."""
    names: dict[str, int] = {}
    return tuple(
        (e.activity, tuple((t, tuple(sorted(names.setdefault(o, len(names)) for o in sorted(ids))))
                           for t, ids in sorted(e.objects_by_type().items())))
        for e in execution.events)


def _align(args) -> dict:
    ocpn, execution, max_states, timeout_s = args
    result = compute_oc_alignment(ocpn, execution, max_states=max_states, timeout_s=timeout_s,
                                  approximate_fallback=False)
    if result.status == "optimal":
        fits = result.cost == 0
    elif result.status == "no_alignment":
        fits = False  # the final marking is unreachable with the execution's objects
    else:  # stopped at a limit: a lower bound above 0 still proves a deviation
        fits = False if result.lower_bound else None
    return {"status": result.status, "cost": result.cost, "fits": fits}


def align_all(ocpn, executions, workers, max_states, timeout_s) -> dict[str, dict]:
    """The alignment verdict per execution id; identical executions are aligned once."""
    classes: dict[tuple, list[ProcessExecution]] = defaultdict(list)
    for execution in executions:
        classes[canonical(execution)].append(execution)
    members = list(classes.values())
    out = {}
    with ProcessPoolExecutor(workers) as pool:
        jobs = [(ocpn, group[0], max_states, timeout_s) for group in members]
        for index, (group, verdict) in enumerate(zip(members, pool.map(_align, jobs))):
            for execution in group:
                out[execution.execution_id] = verdict
            if (index + 1) % 100 == 0:
                print(f"    aligned {index + 1} of {len(members)} distinct executions", flush=True)
    return out


# ---------------------------------------------------------------------------
# The evaluation
# ---------------------------------------------------------------------------

def material_range(executions) -> dict[str, list[int]]:
    types = {t for e in executions for t in object_counts(e)}
    return {t: [min(object_counts(e).get(t, 0) for e in executions),
                max(object_counts(e).get(t, 0) for e in executions)] for t in sorted(types)}


def evaluate(definition: str, log: Path, conn, executions, units, scratch: Path, out: Path,
             args) -> dict:
    by_id = {e.execution_id: e for e in executions}
    variants = variants_of(definition, conn, executions, args.execution_column,
                           args.variant_column)
    top = variants[:args.top]
    top_ids = {execution for _, members in top for execution in members}
    print(f"  {definition}: {len(variants)} variants, top {args.top} = {len(top_ids)} executions",
          flush=True)

    subset = subset_log(log, scratch / f"{definition}.duckdb", args.execution_column, top_ids)
    try:
        with quiet():
            occn = discover_occn(subset, 0)
            ocpn = json.loads(json.dumps(discover_ocpn_db(subset, name=f"ocpn_{definition}")))
    finally:
        subset.close()
    (out / f"{definition}_occn.json").write_text(json.dumps(occn_to_dict(occn), indent=1))
    (out / f"{definition}_ocpn.json").write_text(json.dumps(ocpn, indent=1))

    # Replay units carry ids of their own; an event belongs to exactly one execution.
    execution_of = {event.event_id: e.execution_id for e in executions for event in e.events}
    names = {u.unit_id: execution_of[u.events[0].event_id] for u in units}
    replay = {names[r.unit_id]: r for r in
              occn_replay_fitness(occn, units, max_states=None).unit_results}
    assert replay.keys() == by_id.keys()
    flattened = {e.execution_id: flattened_fitness(ocpn, e) for e in executions}
    aligned = ({} if args.no_alignments else
               align_all(ocpn, executions, args.workers, args.max_states, args.align_timeout))

    rows = []
    for execution_id, execution in by_id.items():
        result = replay[execution_id]
        verdict = aligned.get(execution_id, {})
        rows.append({
            "execution": execution_id,
            "in_top_variants": execution_id in top_ids,
            "occn_fits": result.status.value == "fitting",
            "ocpn_flattened_fitness": flattened[execution_id],
            "ocpn_flattened_fits": flattened[execution_id] == 1.0,
            "ocpn_alignment_fits": verdict.get("fits"),
            "ocpn_alignment_status": verdict.get("status"),
            "ocpn_alignment_cost": verdict.get("cost"),
            "occn_stopped_at": result.stopping_activity,
            "occn_stopping_reason": result.stopping_reason,
            "events": len(execution.events),
            "objects": json.dumps(object_counts(execution), sort_keys=True),
        })
    with open(out / f"{definition}_executions.csv", "w", newline="") as handle:
        writer = csv.DictWriter(handle, fieldnames=list(rows[0]))
        writer.writeheader()
        writer.writerows(rows)

    def split(key: str) -> dict:
        known = [r for r in rows if r[key] is not None]
        return {
            "fitting": sum(r[key] for r in known),
            "not_fitting": sum(not r[key] for r in known),
            "undecided": len(rows) - len(known),
            "only_occn_not_fitting": sum(r[key] and not r["occn_fits"] for r in known),
            "only_ocpn_not_fitting": sum(r["occn_fits"] and not r[key] for r in known),
        }

    return {
        "variants": len(variants),
        "top": [{"variant": v, "executions": len(m),
                 "objects": material_range([by_id[i] for i in m])} for v, m in top],
        "top_executions": len(top_ids),
        "executions": len(rows),
        "occn": {"fitting": sum(r["occn_fits"] for r in rows),
                 "not_fitting": sum(not r["occn_fits"] for r in rows)},
        "ocpn_flattened": split("ocpn_flattened_fits"),
        "ocpn_alignment": None if args.no_alignments else split("ocpn_alignment_fits"),
    }


def write_summary(out: Path, summary: dict) -> None:
    (out / "summary.json").write_text(json.dumps(summary, indent=1))
    lines = [f"# OCCN vs OCPN from the top {summary['top_k']} variants of {summary['log']}", ""]
    for definition, r in summary["definitions"].items():
        lines += [f"## Variants: {definition}", "",
                  f"{r['variants']} variants; the top {summary['top_k']} hold "
                  f"{r['top_executions']} of {r['executions']} executions.", "",
                  "| Variant | Executions | Objects per execution (min-max) |", "|---|---|---|"]
        lines += [f"| {t['variant']} | {t['executions']} | " + ", ".join(
            f"{k} {a}" if a == b else f"{k} {a}-{b}" for k, (a, b) in t["objects"].items()) + " |"
            for t in r["top"]]
        lines += ["", "| Check | Fitting | Not fitting | Undecided | Not fitting only on the OCCN "
                  "| Not fitting only on the OCPN |", "|---|---|---|---|---|---|",
                  f"| OCCN | {r['occn']['fitting']} | {r['occn']['not_fitting']} | 0 | - | - |"]
        for key, label in (("ocpn_flattened", "OCPN, flattened replay"),
                           ("ocpn_alignment", "OCPN, alignment")):
            if r[key]:
                s = r[key]
                lines.append(f"| {label} | {s['fitting']} | {s['not_fitting']} | {s['undecided']} "
                             f"| {s['only_occn_not_fitting']} | {s['only_ocpn_not_fitting']} |")
        lines.append("")
    (out / "summary.md").write_text("\n".join(lines))


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("--log", type=Path, required=True, help="OCEL as a .duckdb file")
    parser.add_argument("--top", type=int, default=3)
    parser.add_argument("--execution-column", default="px_con_comp")
    parser.add_argument("--variant-column", default="variant_con_comp")
    parser.add_argument("--definitions", default=",".join(DEFINITIONS))
    parser.add_argument("--no-alignments", action="store_true")
    parser.add_argument("--workers", type=int, default=4)
    parser.add_argument("--max-states", type=int, default=2_000_000)
    parser.add_argument("--align-timeout", type=float, default=300)
    parser.add_argument("--out", type=Path)
    args = parser.parse_args()

    out = args.out or RESULTS / f"{datetime.now():%Y-%m-%d_%H-%M-%S}_occn-vs-ocpn"
    out.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory() as tmp:
        scratch = Path(tmp)
        copy = scratch / "log.duckdb"
        shutil.copy(args.log, copy)
        source = scratch / "source.duckdb"  # stays closed, so it can be copied again
        shutil.copy(copy, source)
        db = OcelDuckDB.load(str(copy))
        try:
            executions = load_stored_executions(db.conn, args.execution_column)
            units = extract_occn_replay_units(db, strategy=STORED_COLUMN_REPLAY_STRATEGY,
                                              execution_column=args.execution_column)
            summary = {"log": args.log.name, "top_k": args.top, "definitions": {}}
            for definition in args.definitions.split(","):
                summary["definitions"][definition] = evaluate(
                    definition, source, db.conn, executions, units, scratch, out, args)
                write_summary(out, summary)
        finally:
            db.close()
    print((out / "summary.md").read_text())
    print(f"written to {out}")


if __name__ == "__main__":
    main()
