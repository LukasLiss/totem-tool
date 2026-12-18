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
  activity's object types are the union over all its input and output marker groups;
  at relative occurrence threshold 0 this equals the types it has in the log.

Run from the totem_lib/ directory:
    python evaluation/occn_net_statistics.py evaluation/results/runs/<run folder>

Writes net_statistics.{csv,md,tex} next to the run's other OCCN discovery tables
(`<run>/figures/occn-discovery/`), or to --out.
"""

from __future__ import annotations

import argparse
import json
import sys
from collections import Counter
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from evaluation import style  # noqa: E402
from evaluation.algorithms import OCCN_DISCOVERY  # noqa: E402
from evaluation.datasets import LOGS  # noqa: E402
from evaluation.figures import write_table  # noqa: E402

COLUMNS = [
    ("log", "Log"),
    ("nodes", "Nodes"),
    ("arcs", "Arcs"),
    ("marker_groups", "Marker groups"),
    ("non_standard_markers", "Markers not (1,1)/(1,inf)"),
    ("shared_key_groups", "Groups with shared keys"),
    ("partial_type_activities", "Activities with partial groups"),
]

_ARTIFICIAL = ("START_", "END_")


def _is_standard(marker: dict) -> bool:
    """(1,1) or (1,inf); infinity is stored as null in the canonical JSON."""
    return marker["min_count"] == 1 and marker["max_count"] in (1, None)


def _has_shared_key(group: dict) -> bool:
    per_key = Counter((m["object_type"], m["marker_key"]) for m in group["markers"])
    return any(count > 1 for count in per_key.values())


def net_statistics(occn: dict) -> dict[str, int]:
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

    return {
        "nodes": len(occn["activities"]),
        "arcs": len(occn["dependency_graph"]["edges"]),
        "marker_groups": len(groups),
        "non_standard_markers": sum(not _is_standard(m) for m in markers),
        "shared_key_groups": sum(_has_shared_key(g) for g in groups),
        "partial_type_activities": partial,
    }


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
    out = args.out or args.run_dir / "figures" / "occn-discovery"
    for path in write_table(rows, out, "net_statistics", COLUMNS):
        print(path)


if __name__ == "__main__":
    main()
