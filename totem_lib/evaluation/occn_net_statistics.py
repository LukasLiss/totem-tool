"""
Structural statistics of the OCCNs a run discovered, one row per log.

Reads the canonical OCCN JSON artifacts a run saved
(`artifacts/<log>/discover_occn_db.json`) and counts, per net:

- nodes: every node of the net, the START_/END_ nodes of each object type included
- arcs: arcs of the dependency graph (one per source, target and object type)
- marker groups: input plus output marker groups
- non-standard markers: markers whose cardinality is neither (1,1) nor (1,inf)
- shared-key groups: marker groups in which two or more markers have the same object
  type and the same key, so the objects of that type are distributed among them
- partial-type activities: activities (START_/END_ left out) with at least one marker
  group that covers fewer object types than the activity is involved with at all. The
  activity's object types are the union over all its input and output marker groups.
  This does NOT mean the type is optional: discovery also leaves a type out of a group
  when its objects have no matching predecessor or successor event. CSV/Markdown only.
- optional-type activities: activities with an object type that some, but not all, of
  their events in the log involve. Counted on the log, because of the above.

Percentages are of all markers, of all marker groups, and of all activities (START_/END_
nodes left out).

Run from the totem_lib/ directory:
    python evaluation/occn_net_statistics.py evaluation/results/runs/<run folder>

Writes net_statistics.{csv,md,tex} next to the run's other OCCN discovery tables
(`<run>/figures/occn-discovery/`), or to --out. The .tex is the complete table
environment of the dissertation; it needs the makecell package.
"""

from __future__ import annotations

import argparse
import json
import sys
from collections import Counter
from concurrent.futures import ProcessPoolExecutor
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from evaluation import style  # noqa: E402
from evaluation.algorithms import OCCN_DISCOVERY  # noqa: E402
from evaluation.datasets import LOGS, get_log  # noqa: E402
from evaluation.figures import write_table  # noqa: E402
from totem_lib.ocel.importer_db import import_ocel_db  # noqa: E402

COLUMNS = [
    ("log", "Log"),
    ("nodes", "Nodes"),
    ("arcs", "Arcs"),
    ("marker_groups", "Marker groups"),
    ("markers", "Markers"),
    ("non_standard_markers", "Markers not (1,1)/(1,inf)"),
    ("non_standard_markers_pct", "% of markers"),
    ("shared_key_groups", "Groups with shared keys"),
    ("shared_key_groups_pct", "% of groups"),
    ("activities", "Activities"),
    ("partial_type_activities", "Activities with partial groups"),
    ("partial_type_activities_pct", "% of activities"),
    ("optional_type_activities", "Activities with optional types"),
    ("optional_type_activities_pct", "% of activities"),
]

_TEX_HEAD = r"""\begin{table}[]
\centering
\small
\begin{tabular*}{\linewidth}{@{}l@{\extracolsep{\fill}}rrrrrr@{}}
\hline
\textbf{log} & \textbf{nodes} & \textbf{arcs} & \makecell[r]{\textbf{marker}\\\textbf{groups}} & \makecell[r]{\textbf{markers}\\\textbf{not} $(1,1)$ /\\$(1,\infty)$} & \makecell[r]{\textbf{groups}\\\textbf{with shared}\\\textbf{keys}} & \makecell[r]{\textbf{nodes with}\\\textbf{optional}\\\textbf{object types}} \\ \hline
"""
_TEX_FOOT = r"""\end{tabular*}
\caption{Structure of the discovered OCCNs on the evaluated object-centric event logs. Percentages are relative to all markers, all marker groups, and all nodes except the artificial start and end nodes, respectively.}
\label{tab:occn-structure}
\end{table}
"""

_ARTIFICIAL = ("START_", "END_")


def _is_standard(marker: dict) -> bool:
    """(1,1) or (1,inf); infinity is stored as null in the canonical JSON."""
    return marker["min_count"] == 1 and marker["max_count"] in (1, None)


def _has_shared_key(group: dict) -> bool:
    per_key = Counter((m["object_type"], m["marker_key"]) for m in group["markers"])
    return any(count > 1 for count in per_key.values())


def _percent(part: int, whole: int) -> float:
    return 100 * part / whole if whole else 0.0


def net_statistics(occn: dict) -> dict[str, int | float]:
    """The counts above for one net, given as the `occn` object of the canonical JSON."""
    groups_by_activity: dict[str, list[dict]] = {}
    for side in ("input_marker_groups", "output_marker_groups"):
        for activity, groups in occn[side].items():
            groups_by_activity.setdefault(activity, []).extend(groups)
    groups = [g for gs in groups_by_activity.values() for g in gs]
    markers = [m for g in groups for m in g["markers"]]

    partial = 0
    for activity, activity_groups in groups_by_activity.items():
        if activity.startswith(_ARTIFICIAL) or not activity_groups:
            continue
        types_per_group = [{m["object_type"] for m in g["markers"]} for g in activity_groups]
        every_type = set().union(*types_per_group)
        if any(types < every_type for types in types_per_group):
            partial += 1

    activities = sum(not a.startswith(_ARTIFICIAL) for a in occn["activities"])
    non_standard = sum(not _is_standard(m) for m in markers)
    shared = sum(_has_shared_key(g) for g in groups)
    return {
        "nodes": len(occn["activities"]),
        "arcs": len(occn["dependency_graph"]["edges"]),
        "marker_groups": len(groups),
        "markers": len(markers),
        "non_standard_markers": non_standard,
        "non_standard_markers_pct": _percent(non_standard, len(markers)),
        "shared_key_groups": shared,
        "shared_key_groups_pct": _percent(shared, len(groups)),
        "activities": activities,
        "partial_type_activities": partial,
        "partial_type_activities_pct": _percent(partial, activities),
    }


def latex_table(rows: list[dict]) -> str:
    """The rows in the dissertation's table layout, counts with their percentages."""
    def number(value: int) -> str:
        return f"{value:,}".replace(",", "{,}")

    def share(row: dict, key: str) -> str:
        return f"{number(row[key])} ({row[key + '_pct']:.1f}\\%)"

    lines = [" & ".join([row["log"], *(number(row[k]) for k in ("nodes", "arcs", "marker_groups")),
                         *(share(row, k) for k in ("non_standard_markers", "shared_key_groups",
                                                   "optional_type_activities"))]) + r" \\"
             for row in rows]
    return _TEX_HEAD + "\n".join(lines) + " \\hline\n" + _TEX_FOOT


def optional_type_activities(conn) -> set[str]:
    """Activities with an object type that only some of their events involve."""
    return {activity for (activity,) in conn.execute("""
        WITH typed AS (
            SELECT DISTINCT e.event_id, e.activity, o.obj_type
            FROM events e JOIN event_object USING (event_id) JOIN objects o USING (obj_id)
        ), totals AS (
            SELECT activity, count(DISTINCT event_id) AS n FROM typed GROUP BY activity
        )
        SELECT DISTINCT activity
        FROM (SELECT activity, obj_type, count(*) AS k FROM typed GROUP BY ALL)
        JOIN totals USING (activity)
        WHERE k < n""").fetchall()}


def _optional_count(log_name: str) -> int:
    ocel_db = import_ocel_db(str(get_log(log_name).path))
    return len(optional_type_activities(ocel_db.conn))


def add_optional_types(rows: list[dict], jobs: int = 4) -> None:
    """Add the counts that need the logs themselves; imports `jobs` logs at a time."""
    with ProcessPoolExecutor(max_workers=jobs) as pool:
        for row, count in zip(rows, pool.map(_optional_count, [r["log_name"] for r in rows])):
            row["optional_type_activities"] = count
            row["optional_type_activities_pct"] = _percent(count, row["activities"])


def collect(run_dir: Path, algorithm: str = OCCN_DISCOVERY) -> list[dict]:
    """One row per log whose net the run saved, ordered like the logs (by events)."""
    order = {log.name: i for i, log in enumerate(LOGS)}
    rows = []
    for path in (run_dir / "artifacts").glob(f"*/{algorithm}.json"):
        log = path.parent.name
        occn = json.loads(path.read_text(encoding="utf-8"))["occn"]
        rows.append({"log_name": log, "log": style.log_style(log).label,
                     **net_statistics(occn)})
    return sorted(rows, key=lambda r: (order.get(r["log_name"], len(order)), r["log_name"]))


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("run_dir", type=Path, help="a run folder with saved OCCN artifacts")
    parser.add_argument("--algorithm", default=OCCN_DISCOVERY,
                        help=f"artifact name to read (default: {OCCN_DISCOVERY})")
    parser.add_argument("--out", type=Path, help="folder for the tables (default: "
                        "<run>/figures/occn-discovery)")
    args = parser.parse_args()

    rows = collect(args.run_dir, args.algorithm)
    if not rows:
        sys.exit(f"No {args.algorithm}.json artifacts under {args.run_dir / 'artifacts'}")
    add_optional_types(rows)
    out = args.out or args.run_dir / "figures" / "occn-discovery"
    paths = write_table(rows, out, "net_statistics", COLUMNS)
    (out / "net_statistics.tex").write_text(latex_table(rows), encoding="utf-8")
    for path in paths:
        print(path)


if __name__ == "__main__":
    main()
