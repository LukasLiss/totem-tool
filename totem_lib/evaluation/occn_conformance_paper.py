"""
Recreate the evaluation of the OCCN conformance-checking paper with totem_lib.

The paper ("Fitness Computation on Object-Centric Causal Nets", CAiSE 2026 submission)
ran its evaluation with the PM4Py fork in github.com/LukasLiss/OCCN-ConfCheck
(evaluation/occn_cc_qualitative_evaluation.py and occn_cc_quantitative_evaluation.py).
This script repeats both experiments on totem_lib's implementation, with the paper's
inputs, and reports the paper's numbers next to the new ones.

Qualitative experiment (P2P)
    The three most frequent variants of ocel2-p2p (24.16% of its 927 process
    executions, event ids in assets/occn_conformance_paper/) are taken as the desired
    process. An OCCN is mined from them (threshold 0) and every process execution of the
    whole log is replayed on it. The paper found 703 executions not fitting. It also
    aligned every execution with an OCPN mined from the same variants (683 not fitting,
    so 20 deviations only the OCCN found). That comparison is repeated on the paper's
    own OCPN (mined by PM4Py, assets/occn_conformance_paper/) with totem_lib's
    object-centric alignments; see ocpn_verdict for how an alignment is read.

Quantitative experiment (runtime per process execution)
    Four logs, every process execution replayed on its own and timed:

    - ocel2-p2p against the paper's hand-built P2P OCCN (24 nodes, 63 markers);
    - container_logistics against the paper's hand-built OCCN of Handling Unit and
      Container (8 nodes, 18 markers);
    - Road Traffic Fine Management and BPI Challenge 2017, two case-centric XES logs
      with one object per case, against an OCCN mined from the log and filtered at a
      relative occurrence threshold of 0.2 (the threshold of the paper's script).

    The two hand-built nets restrict which (object type, activity) relations count,
    exactly like the paper's script: executions are the connected components of the
    log restricted to the extraction relations, and their events are then cut down to
    the relations the net knows. The nets are in assets/occn_conformance_paper/, copied
    unchanged from OCCN-ConfCheck's p2p_occn.py and container_logistics_occn.py.

Logs
    ocel2-p2p and container_logistics are the bundled ones in test_data/small (the P2P
    file is byte-identical to the paper's; the container logistics file is a later
    version with 41 fewer events). The case-centric logs come from 4TU.ResearchData, as
    linked from https://www.processmining.org/event-data.html; they are in the evaluation
    manifest (evaluation/datasets.py) and fetched with --download.

Usage (from totem_lib/):

    python evaluation/occn_conformance_paper.py --download
    python evaluation/occn_conformance_paper.py
    python evaluation/occn_conformance_paper.py --experiments quantitative --logs road-traffic-fine

Results go to evaluation/results/runs/<timestamp>_occn-conformance-paper/ (gitignored):
per-execution CSVs, summary.json, summary.md and the figures (PNG and PDF): the
paper's runtime figure (time per execution over events and objects, linear and log
time axis), the mean time per execution next to the paper's, and the qualitative split
of the P2P executions between OCCN and OCPN. Redraw them with --figures <run folder>.
"""

from __future__ import annotations

import argparse
import csv
import json
import shutil
import sys
import tempfile
import time
from dataclasses import asdict, dataclass
from datetime import datetime
from pathlib import Path

_TOTEM_LIB = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(_TOTEM_LIB / "src"))
sys.path.insert(0, str(_TOTEM_LIB))

from evaluation import style  # noqa: E402
from evaluation.algorithms import quiet, replay_each  # noqa: E402
from evaluation.datasets import SMALL, get_log  # noqa: E402
from evaluation.download_logs import download_log  # noqa: E402
from evaluation.outcomes import ReplayedUnit  # noqa: E402
from totem_lib.oc_alignments.batch import align_executions  # noqa: E402
from totem_lib.oc_alignments.execution import ProcessExecution, make_event  # noqa: E402
from totem_lib.occn import OCCausalNet  # noqa: E402
from totem_lib.occn.discover import discover_occn  # noqa: E402
from totem_lib.occn.replay_units import (  # noqa: E402
    OCCNReplayEvent,
    OCCNReplayUnit,
    build_connected_component_replay_units,
    replay_events_from_duckdb,
)
from totem_lib.ocel.importer_db import import_ocel_db  # noqa: E402

ASSETS = Path(__file__).resolve().parent / "assets" / "occn_conformance_paper"
RESULTS = Path(__file__).resolve().parent / "results" / "runs"


# ---------------------------------------------------------------------------
# What the paper used and reported
# ---------------------------------------------------------------------------

@dataclass(frozen=True)
class PaperLog:
    name: str
    path: Path
    # A flat (XES) log of the manifest, imported with its flat_mapping: one "case"
    # object per trace, as PM4Py's from_traditional_log did.
    case_centric: bool = False
    # Hand-built net in ASSETS, or None to mine one at `threshold`.
    model: str | None = None
    threshold: float | None = None
    # Paper: activities per object type for extracting executions, and those the net
    # knows. None keeps every relation.
    extraction: dict[str, tuple[str, ...]] | None = None
    in_model: dict[str, tuple[str, ...]] | None = None
    # What the paper reported.
    paper_nodes: int | None = None
    paper_markers: int | None = None
    paper_mean_ms: float | None = None


_P2P_ACTIVITIES = {
    "purchase_requisition": ("Create Purchase Requisition", "Approve Purchase Requisition",
                             "Delegate Purchase Requisition Approval",
                             "Create Request for Quotation"),
    "material": ("Create Purchase Requisition", "Approve Purchase Requisition",
                 "Delegate Purchase Requisition Approval"),
    "quotation": ("Create Request for Quotation", "Create Purchase Order",
                  "Approve Purchase Order"),
    "purchase_order": ("Create Purchase Order", "Approve Purchase Order",
                       "Create Goods Receipt", "Execute Payment"),
    "goods receipt": ("Create Goods Receipt", "Create Invoice Receipt",
                      "Perform Two-Way Match", "Execute Payment"),
    "invoice receipt": ("Create Invoice Receipt", "Perform Two-Way Match", "Execute Payment"),
    "payment": ("Execute Payment",),
}

PAPER_LOGS: dict[str, PaperLog] = {
    log.name: log for log in (
        PaperLog(
            name="ocel2-p2p", path=SMALL / "ocel2-p2p.json", model="p2p_occn.json",
            extraction=_P2P_ACTIVITIES, in_model=_P2P_ACTIVITIES,
            paper_nodes=24, paper_markers=63, paper_mean_ms=0.75),
        PaperLog(
            # The paper's "ContainerLogistics.json-small".
            name="container_logistics", path=SMALL / "container_logistics.json",
            model="container_logistics_occn.json",
            extraction={
                "Handling Unit": ("Collect Goods", "Load Truck"),
                "Container": ("Order Empty Containers", "Pick Up Empty Container", "Load Truck",
                              "Drive to Terminal", "Weigh", "Place in Stock",
                              "Bring to Loading Bay", "Load to Vehicle",
                              "Reschedule Container"),
            },
            in_model={
                "Handling Unit": ("Collect Goods", "Load Truck"),
                "Container": ("Order Empty Containers", "Pick Up Empty Container", "Load Truck"),
            },
            paper_nodes=8, paper_markers=18, paper_mean_ms=9.72),
        PaperLog(
            name="road-traffic-fine",
            path=get_log("road-traffic-fine").path, case_centric=True, threshold=0.2,
            paper_nodes=13, paper_markers=59, paper_mean_ms=0.24),
        PaperLog(
            name="bpi-2017", path=get_log("bpi-2017").path, case_centric=True, threshold=0.2,
            paper_nodes=28, paper_markers=98, paper_mean_ms=1.3),
    )
}

# Qualitative experiment, as reported.
PAPER_QUALITATIVE = {
    "executions": 927,
    "variants": 447,
    "top_variants": 3,
    "top_variant_share": 0.2416,
    "occn_not_fitting": 703,
    "ocpn_not_fitting": 683,
    "only_occn_not_fitting": 20,
}

# ---------------------------------------------------------------------------
# Inputs
# ---------------------------------------------------------------------------

def download(logs) -> None:
    """Fetch the case-centric logs from 4TU through the manifest's downloader."""
    for log in logs:
        if not log.case_centric:
            continue
        entry = get_log(log.name)
        if entry.available:
            print(f"{log.name}: present")
            continue
        print(f"{log.name}: downloading {entry.download_url}")
        download_log(entry)


def load_db(log: PaperLog, scratch: Path):
    if not log.path.exists():
        raise FileNotFoundError(f"{log.path} is missing; run with --download")
    db_path = Path(tempfile.mkdtemp(dir=scratch)) / f"{log.name}.duckdb"
    return import_ocel_db(str(log.path), db_path=str(db_path),
                          mapping=get_log(log.name).flat_mapping if log.case_centric else None)


def load_model(file_name: str) -> OCCausalNet:
    """A hand-built net from ASSETS, in OCCausalNet.from_dict's format."""
    raw = json.loads((ASSETS / file_name).read_text())
    groups = {
        activity: {
            kind: [[(a, ot, tuple(counts), key) for a, ot, counts, key in group]
                   for group in sides.get(kind, [])]
            for kind in ("img", "omg") if kind in sides
        }
        for activity, sides in raw.items()
    }
    return OCCausalNet.from_dict(groups)


def restrict(events, allowed: dict[str, tuple[str, ...]]) -> tuple[OCCNReplayEvent, ...]:
    """
    Keep an event's objects of type t only if its activity is allowed for t, and drop
    events left without objects: PM4Py's filter_ocel_object_types_allowed_activities.
    """
    allowed_sets = {ot: frozenset(acts) for ot, acts in allowed.items()}
    kept = []
    for event in events:
        groups = tuple((ot, ids) for ot, ids in event.objects_by_type
                       if event.activity in allowed_sets.get(ot, ()))
        if groups:
            kept.append(event if len(groups) == len(event.objects_by_type) else OCCNReplayEvent(
                event_id=event.event_id, activity=event.activity,
                timestamp_unix=event.timestamp_unix, objects_by_type=groups))
    return tuple(kept)


def paper_executions(db, log: PaperLog) -> tuple[OCCNReplayUnit, ...]:
    """The process executions the paper's script replayed for this log."""
    events = replay_events_from_duckdb(db)
    if log.extraction is None:
        return build_connected_component_replay_units(events)
    units = build_connected_component_replay_units(restrict(events, log.extraction))
    # Then every execution is cut down to the events and relations the net knows.
    in_model = {event.event_id: event for event in restrict(events, log.in_model)}
    activities = {a for acts in log.in_model.values() for a in acts}
    cut = []
    for unit in units:
        kept = tuple(in_model[e.event_id] for e in unit.events
                     if e.activity in activities and e.event_id in in_model)
        if kept:
            cut.append(OCCNReplayUnit(unit_id=unit.unit_id, strategy=unit.strategy, events=kept))
    return tuple(cut)


def net_size(occn: OCCausalNet) -> dict:
    markers = sum(len(group.markers)
                  for groups in (occn.input_marker_groups, occn.output_marker_groups)
                  for activity_groups in groups.values() for group in activity_groups)
    return {"nodes": len(occn.activities), "markers": markers,
            "object_types": len(occn.object_types)}


# ---------------------------------------------------------------------------
# Quantitative experiment
# ---------------------------------------------------------------------------

def quantitative(log: PaperLog, scratch: Path, out: Path, max_states) -> dict:
    started = time.perf_counter()
    db = load_db(log, scratch)
    import_s = time.perf_counter() - started
    try:
        if log.model is not None:
            occn, discovery_s = load_model(log.model), None
        else:
            started = time.perf_counter()
            with quiet():
                mined = discover_occn(db, 0)
            discovery_s = time.perf_counter() - started
            occn = mined.apply_relative_occurrence_threshold(log.threshold)
        units = paper_executions(db, log)
    finally:
        db.close()

    print(f"  {log.name}: {len(units):,} executions, net {net_size(occn)}", flush=True)
    started = time.perf_counter()
    _, replayed = replay_each(occn, units, max_states=max_states)
    total_s = time.perf_counter() - started

    _write_units(out / f"{log.name}_executions.csv", replayed)
    seconds = sorted(u.seconds for u in replayed)
    fitting = sum(u.status == "fitting" for u in replayed)
    not_fitting = sum(u.status == "non_fitting" for u in replayed)
    return {
        "log": log.name,
        "model": log.model or f"mined, threshold {log.threshold}",
        **net_size(occn),
        "paper_nodes": log.paper_nodes, "paper_markers": log.paper_markers,
        "executions": len(replayed),
        "fitting": fitting, "not_fitting": not_fitting,
        "inconclusive": len(replayed) - fitting - not_fitting,
        "fitness": fitting / (fitting + not_fitting) if fitting + not_fitting else None,
        "mean_ms": 1000 * sum(seconds) / len(seconds) if seconds else None,
        "median_ms": 1000 * seconds[len(seconds) // 2] if seconds else None,
        "max_ms": 1000 * seconds[-1] if seconds else None,
        "paper_mean_ms": log.paper_mean_ms,
        "max_events": max((u.events for u in replayed), default=None),
        "max_objects": max((u.objects for u in replayed), default=None),
        "replay_total_s": total_s, "import_s": import_s, "discovery_s": discovery_s,
    }


def _write_units(path: Path, units: list[ReplayedUnit]) -> None:
    with open(path, "w", newline="") as handle:
        writer = csv.DictWriter(handle, fieldnames=list(ReplayedUnit.__dataclass_fields__))
        writer.writeheader()
        writer.writerows(asdict(u) for u in units)


# ---------------------------------------------------------------------------
# Figures
# ---------------------------------------------------------------------------

# The paper's legend names.
PAPER_LABELS = {
    "road-traffic-fine": "Road Traffic Fine Management",
    "bpi-2017": "BPI Challenge 2017",
    "container_logistics": "Container Logistics",
    "ocel2-p2p": "P2P",
}


# Short enough to sit side by side under a bar.
BAR_LABELS = {
    "road-traffic-fine": "Road Traffic\nFine Mgmt.",
    "bpi-2017": "BPI Challenge\n2017",
    "container_logistics": "Container\nLogistics",
    "ocel2-p2p": "P2P",
}


def _save(fig, out: Path, name: str) -> list[Path]:
    import matplotlib.pyplot as plt

    written = []
    for suffix in ("png", "pdf"):
        path = out / f"{name}.{suffix}"
        fig.savefig(path, dpi=200)
        written.append(path)
    plt.close(fig)
    return written


def _executions(out: Path, name: str) -> list[dict]:
    path = out / f"{name}_executions.csv"
    return list(csv.DictReader(open(path))) if path.exists() else []


def _without_outliers(rows: list[dict]) -> list[dict]:
    """The paper's notebook filter: drop times more than 3 standard deviations from the mean."""
    import statistics

    secs = [float(r["seconds"]) for r in rows]
    if len(secs) < 2:
        return rows
    mean, sd = statistics.fmean(secs), statistics.pstdev(secs)
    return [r for r, t in zip(rows, secs) if abs(t - mean) <= 3 * sd]


def runtime_figure(out: Path, names: list[str], log_y: bool = False,
                   exclude: tuple[str, ...] = (), drop_outliers: bool = False,
                   stem: str | None = None) -> list[Path]:
    """
    The paper's Fig. 5: the time of every process execution over its number of events
    (left) and its number of objects (right), all logs in one scatter, linear axes and
    the legend inside each panel as in the paper. `log_y` draws the time on a log axis,
    which separates the fast logs that the linear axis squeezes onto zero. `exclude`
    leaves logs out, and `drop_outliers` applies the paper's 3-sigma filter per log.
    """
    import matplotlib.pyplot as plt

    fig, axes = plt.subplots(1, 2, figsize=(16, 5.5))
    for name in [n for n in PAPER_LABELS if n in names and n not in exclude]:
        rows = _executions(out, name)
        if drop_outliers:
            rows = _without_outliers(rows)
        if not rows:
            continue
        look = style.log_style(name)
        secs = [float(r["seconds"]) * 1000 for r in rows]
        for ax, key in zip(axes, ("events", "objects")):
            kwargs = dict(s=30, alpha=0.6, color=look.color, marker=look.marker,
                          label=PAPER_LABELS[name])
            if look.marker not in style._LINE_MARKERS:
                kwargs["linewidths"] = 0
            ax.scatter([int(r[key]) for r in rows], secs, **kwargs)
    for ax, xlabel in zip(axes, ("Number of Events", "Number of Objects")):
        style.finish_axes(ax, xlabel, "Time (ms)", log_y=log_y)
        ax.grid(True, linestyle="--", alpha=0.5)
        if not log_y:
            ax.legend(loc="upper right", markerscale=1.2)
    if log_y:  # the points fill the panels up to the top, so the legend goes above them
        handles, labels = axes[0].get_legend_handles_labels()
        fig.legend(handles, labels, loc="lower center", bbox_to_anchor=(0.5, 0.89),
                   ncol=len(labels), markerscale=1.2)
    if stem is None:
        stem = "runtime_per_execution_log" if log_y else "runtime_per_execution"
    return _save(fig, out, stem)


def runtime_grid_figure(out: Path, names: list[str]) -> list[Path]:
    """
    One column per log, each on its own log-scaled time axis: time over events (top) and
    over objects (bottom). Fitting executions are drawn in the log's colour and
    non-fitting ones in grey. Every log stays readable however far the
    others' sizes and times lie from it. A case-centric log has one object per
    execution, so its bottom panel only says so.
    """
    import matplotlib.pyplot as plt

    logs = [n for n in PAPER_LABELS if n in names and _executions(out, n)]
    if not logs:
        return []
    fig, axes = plt.subplots(2, len(logs), figsize=(4.2 * len(logs), 7.5), squeeze=False)
    for col, name in enumerate(logs):
        rows = _executions(out, name)
        look = style.log_style(name)
        axes[0][col].set_title(PAPER_LABELS[name].replace(" Management", "\nManagement"))
        for row, key in enumerate(("events", "objects")):
            ax = axes[row][col]
            xlabel = "Number of Events" if key == "events" else "Number of Objects"
            if len({r[key] for r in rows}) == 1:
                ax.axis("off")
                ax.text(0.5, 0.5, f"{rows[0][key]} object per execution\n(case-centric log)",
                        ha="center", va="center", transform=ax.transAxes, color="0.4",
                        fontsize=style.LABEL_SIZE)
                continue
            for status, color, label, alpha in (
                    ("non_fitting", "0.55", "not fitting", 0.3),
                    ("fitting", look.color, "fitting", 0.45)):
                part = [r for r in rows if r["status"] == status]
                kwargs = dict(s=18, alpha=alpha, color=color, marker=look.marker,
                              label=f"{label} ({len(part):,})")
                if look.marker not in style._LINE_MARKERS:
                    kwargs["linewidths"] = 0
                ax.scatter([int(r[key]) for r in part],
                           [float(r["seconds"]) * 1000 for r in part], **kwargs)
            style.finish_axes(ax, xlabel, "Time (ms)" if col == 0 else None, log_y=True)
            ax.grid(True, linestyle="--", alpha=0.5)
            if row == 0:
                ax.legend(loc="lower right", fontsize=10, markerscale=1.3)
    fig.tight_layout()
    return _save(fig, out, "runtime_per_log")


def mean_time_figure(out: Path, rows: list[dict]) -> list[Path]:
    """Mean time per execution of every log, as the paper reported it and as measured."""
    import matplotlib.pyplot as plt
    import numpy as np

    rows = [r for r in rows if "error" not in r and r.get("mean_ms") is not None]
    if not rows:
        return []
    fig, ax = plt.subplots(figsize=(8, 4.5))
    x = np.arange(len(rows))
    width = 0.38
    bars = [(-width / 2, "paper_mean_ms", "Paper (PM4Py)", "#bbbbbb"),
            (width / 2, "mean_ms", "totem_lib", "#1f77b4")]
    for offset, key, label, color in bars:
        values = [r[key] or 0 for r in rows]
        drawn = ax.bar(x + offset, values, width, label=label, color=color,
                       edgecolor="black", linewidth=0.5)
        ax.bar_label(drawn, labels=[f"{v:.2f}" for v in values], padding=2, fontsize=10)
    ax.set_xticks(x, [BAR_LABELS.get(r["log"], r["log"]) for r in rows])
    style.finish_axes(ax, None, "Mean time per execution (ms)")
    ax.grid(True, axis="y", linestyle="--", alpha=0.5)
    ax.grid(False, axis="x")
    ax.set_ylim(0, max(max(r["mean_ms"], r["paper_mean_ms"] or 0) for r in rows) * 1.15)
    ax.legend()
    return _save(fig, out, "mean_time_vs_paper")


def qualitative_counts(out: Path) -> dict[str, int] | None:
    """How the 927 P2P executions split between the two nets, from the alignment CSV."""
    path = out / "qualitative_ocpn_alignments.csv"
    if not path.exists():
        return None
    counts = {"fit_both": 0, "only_occn": 0, "both": 0, "only_ocpn": 0, "undecided": 0}
    for row in csv.DictReader(open(path)):
        occn_bad = row["occn_status"] == "non_fitting"
        if row["fits"] == "":
            counts["undecided"] += 1
        elif row["fits"] == "True":
            counts["only_occn" if occn_bad else "fit_both"] += 1
        else:
            counts["both" if occn_bad else "only_ocpn"] += 1
    return counts


def qualitative_figure(out: Path) -> list[Path]:
    """
    The qualitative result as one bar per source: executions fitting both nets, not
    fitting the OCCN only (the deviations an OCPN cannot express), not fitting either,
    not fitting the OCPN only, and OCPN alignments that stayed undecided.
    """
    import matplotlib.pyplot as plt

    counts = qualitative_counts(out)
    if counts is None:
        return []
    p = PAPER_QUALITATIVE
    paper = {"fit_both": p["executions"] - p["occn_not_fitting"],
             "only_occn": p["only_occn_not_fitting"],
             "both": p["occn_not_fitting"] - p["only_occn_not_fitting"],
             "only_ocpn": 0, "undecided": 0}
    segments = [("fit_both", "Fits OCCN and OCPN", "#2ca02c"),
                ("only_occn", "Not fitting: OCCN only", "#d62728"),
                ("both", "Not fitting: both", "#7f7f7f"),
                ("only_ocpn", "Not fitting: OCPN only", "#9467bd"),
                ("undecided", "OCPN alignment undecided", "#ffbf00")]
    fig, ax = plt.subplots(figsize=(10, 3.2))
    bars = [("Paper (PM4Py)", paper), ("totem_lib", counts)]
    for y, (_, values) in enumerate(bars):
        left = 0
        for key, label, color in segments:
            width = values[key]
            if width == 0:
                continue
            ax.barh(y, width, left=left, color=color, edgecolor="black", linewidth=0.5,
                    label=label if y == 0 or key not in bars[0][1] or not bars[0][1][key]
                    else None)
            ax.text(left + width / 2, y, f"{width}", ha="center", va="center",
                    fontsize=11, color="white" if key in ("both", "only_occn") else "black")
            left += width
    ax.set_yticks(range(len(bars)), [name for name, _ in bars])
    ax.invert_yaxis()
    style.finish_axes(ax, "Process executions of P2P", None)
    ax.grid(True, axis="x", linestyle="--", alpha=0.5)
    ax.grid(False, axis="y")
    handles, labels = ax.get_legend_handles_labels()
    unique = dict(zip(labels, handles))
    fig.legend(unique.values(), unique.keys(), loc="lower center", ncol=3,
               bbox_to_anchor=(0.5, 1.0), frameon=False)
    return _save(fig, out, "qualitative_occn_vs_ocpn")


def figures(out: Path) -> list[Path]:
    """Every figure of a run, drawn from its CSVs and summary.json alone."""
    summary = json.loads((out / "summary.json").read_text())
    rows = summary.get("quantitative") or []
    names = [r["log"] for r in rows if "error" not in r]
    written = []
    if names:
        written += runtime_figure(out, names)
        written += runtime_figure(out, names, log_y=True)
        written += runtime_figure(out, names, exclude=("container_logistics",),
                                  drop_outliers=True,
                                  stem="runtime_per_execution_without_contlog")
        written += runtime_grid_figure(out, names)
        written += mean_time_figure(out, rows)
    written += qualitative_figure(out)
    return written


# ---------------------------------------------------------------------------
# Qualitative experiment
# ---------------------------------------------------------------------------

def _subset_db(log: PaperLog, scratch: Path, event_ids: set[str]):
    """A copy of the log holding only these events and the objects they touch."""
    db = import_ocel_db(str(log.path), db_path=str(scratch / f"{log.name}-top-variants.duckdb"))
    conn = db.conn
    conn.execute("CREATE TEMP TABLE keep (event_id VARCHAR)")
    conn.executemany("INSERT INTO keep VALUES (?)", [(e,) for e in sorted(event_ids)])
    conn.execute("DELETE FROM events WHERE event_id NOT IN (SELECT event_id FROM keep)")
    conn.execute("DELETE FROM event_object WHERE event_id NOT IN (SELECT event_id FROM events)")
    conn.execute("DELETE FROM objects WHERE obj_id NOT IN (SELECT obj_id FROM event_object)")
    tables = {row[0] for row in conn.execute("SHOW TABLES").fetchall()}
    if "object_relations" in tables:
        conn.execute("""DELETE FROM object_relations
                        WHERE source_obj_id NOT IN (SELECT obj_id FROM objects)
                           OR target_obj_id NOT IN (SELECT obj_id FROM objects)""")
    if "object_attribute_history" in tables:
        conn.execute("DELETE FROM object_attribute_history "
                     "WHERE obj_id NOT IN (SELECT obj_id FROM objects)")
    return db


def _as_execution(unit: OCCNReplayUnit) -> ProcessExecution:
    return ProcessExecution(unit.unit_id, tuple(
        make_event(e.event_id, e.activity, e.timestamp_unix, dict(e.objects_by_type))
        for e in unit.events))


def ocpn_verdict(row: dict) -> bool | None:
    """
    Whether an execution fits the OCPN, from its alignment row; None if undecided.

    An alignment of cost 0 means it fits (an approximate one too: its cost is an upper
    bound). "no_alignment" means the net cannot reach its final marking with the
    execution's objects at all, so it cannot be replayed: not fitting. A search that
    stopped at its state or time limit still proves a deviation when its admissible
    lower bound is above 0.
    """
    if row["status"] in ("optimal", "approximate"):
        return row["cost"] == 0
    if row["status"] == "no_alignment":
        return False
    if row.get("lower_bound"):
        return False
    return None


def qualitative(scratch: Path, out: Path, max_states, align_timeout_s: float,
                align_max_states: int) -> dict:
    log = PAPER_LOGS["ocel2-p2p"]
    top = set((ASSETS / "ocel2-p2p_top_3_variants_event_ids.txt").read_text().split())

    db = load_db(log, scratch)
    try:
        units = build_connected_component_replay_units(replay_events_from_duckdb(db))
    finally:
        db.close()
    in_top = [u for u in units if set(u.event_ids) <= top]

    subset = _subset_db(log, scratch, top)
    try:
        with quiet():
            occn = discover_occn(subset, 0)
    finally:
        subset.close()
    # The paper's own OCPN, mined by PM4Py from the same three variants (OCCN-ConfCheck
    # evaluation/discovered_ocpns/serialized), converted to totem_lib's OCPN format.
    ocpn = json.loads((ASSETS / "p2p_top_3_variants_ocpn.json").read_text())

    print(f"  qualitative: {len(units)} executions, {len(in_top)} in the top variants, "
          f"OCCN {net_size(occn)}", flush=True)
    _, replayed = replay_each(occn, units, max_states=max_states)
    _write_units(out / "qualitative_occn_executions.csv", replayed)
    occn_status = {u.unit_id: u.status for u in replayed}

    started = time.perf_counter()
    aligned = align_executions(ocpn, [_as_execution(u) for u in units],
                               max_states=align_max_states, timeout_s=align_timeout_s,
                               total_timeout_s=None).to_dict()
    align_s = time.perf_counter() - started
    rows = aligned.pop("rows")
    ocpn_fits = {r["id"]: ocpn_verdict(r) for r in rows}
    with open(out / "qualitative_ocpn_alignments.csv", "w", newline="") as handle:
        writer = csv.writer(handle)
        writer.writerow(["unit_id", "status", "cost", "lower_bound", "exact", "fits",
                         "occn_status", "event_count", "object_count", "elapsed_ms"])
        for r in rows:
            writer.writerow([r["id"], r["status"], r["cost"], r["lower_bound"], r["exact"],
                             ocpn_fits[r["id"]], occn_status[r["id"]], r["event_count"],
                             r["object_count"], r["elapsed_ms"]])

    occn_bad = {u for u, s in occn_status.items() if s == "non_fitting"}
    ocpn_bad = {u for u, fits in ocpn_fits.items() if fits is False}
    ocpn_unknown = {u for u, fits in ocpn_fits.items() if fits is None}
    return {
        "executions": len(units),
        "top_variant_executions": len(in_top),
        "top_variant_share": len(in_top) / len(units) if units else None,
        "occn": net_size(occn),
        "ocpn_places": len(ocpn["places"]),
        "ocpn_transitions": len(ocpn["transitions"]),
        "occn_not_fitting": len(occn_bad),
        "occn_inconclusive": sum(s == "inconclusive" for s in occn_status.values()),
        "ocpn_not_fitting": len(ocpn_bad),
        "ocpn_unresolved": len(ocpn_unknown),
        "ocpn_status_counts": aligned["status_counts"],
        "only_occn_not_fitting": len(occn_bad - ocpn_bad - ocpn_unknown),
        "only_ocpn_not_fitting": len(ocpn_bad - occn_bad),
        "occn_replay_total_s": sum(u.seconds for u in replayed),
        "ocpn_align_total_s": align_s,
        "paper": PAPER_QUALITATIVE,
    }


# ---------------------------------------------------------------------------
# Report
# ---------------------------------------------------------------------------

def _fmt(value, digits=2):
    if value is None:
        return "-"
    if isinstance(value, float):
        return f"{value:,.{digits}f}"
    if isinstance(value, int):
        return f"{value:,}"
    return str(value)


def write_report(out: Path, summary: dict) -> Path:
    lines = ["# OCCN conformance paper, recreated with totem_lib", "",
             f"Run: {summary['created_at']} (commit {summary['git_commit']}), "
             f"replay state limit: {summary['max_states'] or 'none'}", ""]
    q = summary.get("qualitative")
    if q:
        p = q["paper"]
        lines += [
            "## Qualitative experiment (ocel2-p2p, net mined from the top 3 variants)", "",
            "| | Paper | totem_lib |", "|---|---|---|",
            f"| Process executions | {p['executions']} | {_fmt(q['executions'])} |",
            f"| Share in the top 3 variants | {p['top_variant_share']:.2%} | "
            f"{q['top_variant_share']:.2%} |",
            f"| OCCN: not fitting | {p['occn_not_fitting']} | {_fmt(q['occn_not_fitting'])} |",
            f"| OCPN alignments: not fitting | {p['ocpn_not_fitting']} | "
            f"{_fmt(q['ocpn_not_fitting'])} |",
            f"| Not fitting only on the OCCN | {p['only_occn_not_fitting']} | "
            f"{_fmt(q['only_occn_not_fitting'])} |",
            f"| Not fitting only on the OCPN | - | {_fmt(q['only_ocpn_not_fitting'])} |",
            f"| OCPN undecided (search limit, lower bound 0) | - | "
            f"{_fmt(q['ocpn_unresolved'])} |",
            "",
            f"OCCN: {q['occn']['nodes']} nodes, {q['occn']['markers']} markers; "
            f"{q['occn_inconclusive']} executions inconclusive. "
            f"OCPN: {q['ocpn_places']} places, {q['ocpn_transitions']} transitions; "
            f"alignment statuses {q['ocpn_status_counts']}. "
            f"OCCN replay {q['occn_replay_total_s']:.1f} s, alignments "
            f"{q['ocpn_align_total_s']:.1f} s.", ""]
    rows = summary.get("quantitative") or []
    if rows:
        lines += [
            "## Quantitative experiment (time per process execution)", "",
            "| Log | Net | Nodes (paper) | Markers (paper) | Executions | Fitting | "
            "Not fitting | Inconclusive | Mean ms | Paper mean ms | Median ms | Max ms | "
            "Max events | Max objects |",
            "|---|---|---|---|---|---|---|---|---|---|---|---|---|---|"]
        for r in rows:
            if "error" in r:
                lines.append(f"| {r['log']} | error: {r['error']} |" + " |" * 12)
                continue
            lines.append(
                f"| {r['log']} | {r['model']} | {r['nodes']} ({_fmt(r['paper_nodes'])}) | "
                f"{r['markers']} ({_fmt(r['paper_markers'])}) | {_fmt(r['executions'])} | "
                f"{_fmt(r['fitting'])} | {_fmt(r['not_fitting'])} | {_fmt(r['inconclusive'])} | "
                f"{_fmt(r['mean_ms'], 3)} | {_fmt(r['paper_mean_ms'])} | "
                f"{_fmt(r['median_ms'], 3)} | {_fmt(r['max_ms'], 1)} | "
                f"{_fmt(r['max_events'])} | {_fmt(r['max_objects'])} |")
        lines.append("")
    path = out / "summary.md"
    path.write_text("\n".join(lines))
    return path


def _git_commit() -> str:
    import subprocess
    try:
        return subprocess.run(["git", "rev-parse", "--short", "HEAD"], cwd=_TOTEM_LIB,
                              capture_output=True, text=True, check=True).stdout.strip()
    except Exception:  # noqa: BLE001 - only for the report
        return "unknown"


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("--experiments", default="qualitative,quantitative")
    parser.add_argument("--logs", default=",".join(PAPER_LOGS),
                        help="quantitative logs, comma-separated")
    parser.add_argument("--max-states", type=int, default=None,
                        help="replay state limit per execution (default: none, exhaustive)")
    parser.add_argument("--align-timeout", type=float, default=300.0,
                        help="seconds per OCPN alignment in the qualitative experiment")
    # 200k states left 83 of the 927 P2P executions undecided; with 2M each of them
    # ends in a definite answer within seconds.
    parser.add_argument("--align-max-states", type=int, default=2_000_000,
                        help="state limit per OCPN alignment in the qualitative experiment")
    parser.add_argument("--download", action="store_true",
                        help="fetch the case-centric logs and exit")
    parser.add_argument("--out", type=Path, default=None)
    parser.add_argument("--figures", type=Path, default=None, metavar="RUN_DIR",
                        help="only redraw the figures of an earlier run and exit")
    args = parser.parse_args(argv)

    if args.figures is not None:
        for path in figures(args.figures):
            print(path)
        return 0

    logs = [PAPER_LOGS[name] for name in args.logs.split(",") if name]
    if args.download:
        download(logs)
        return 0
    experiments = set(args.experiments.split(","))
    created = datetime.now()
    out = args.out or RESULTS / f"{created:%Y-%m-%d_%H-%M-%S}_occn-conformance-paper"
    out.mkdir(parents=True, exist_ok=True)
    summary = {"created_at": created.isoformat(timespec="seconds"),
               "git_commit": _git_commit(), "max_states": args.max_states}
    scratch = Path(tempfile.mkdtemp(prefix="occn-paper-"))
    try:
        if "qualitative" in experiments:
            print("qualitative experiment", flush=True)
            summary["qualitative"] = qualitative(scratch, out, args.max_states,
                                                 args.align_timeout, args.align_max_states)
            write_report(out, summary)
        if "quantitative" in experiments:
            print("quantitative experiment", flush=True)
            summary["quantitative"] = []
            for log in logs:
                try:
                    summary["quantitative"].append(
                        quantitative(log, scratch, out, args.max_states))
                except Exception as exc:  # noqa: BLE001 - keep the other logs
                    summary["quantitative"].append({"log": log.name, "error": repr(exc)})
                    print(f"  {log.name}: {exc!r}", flush=True)
                (out / "summary.json").write_text(json.dumps(summary, indent=1))
                write_report(out, summary)
    finally:
        shutil.rmtree(scratch, ignore_errors=True)
    (out / "summary.json").write_text(json.dumps(summary, indent=1))
    figures(out)
    print(f"\nwritten to {out}\n")
    print(write_report(out, summary).read_text())
    return 0


if __name__ == "__main__":
    sys.exit(main())
