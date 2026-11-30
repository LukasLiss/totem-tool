"""Simulation-quality evaluation: Simple/Advanced vs. AgentSimulator, Simod, OCPS.

Run from ``totem_lib/`` with ``backend/.venv`` active::

    python evaluation/simulation_quality/run_evaluation.py

1. Prepare and split the logs (``prepare.py``) into ``data/splits/<log>/<scenario>/``.
2. Simulate (``simulators.py``): runs and ``runtime.csv`` go to
   ``results/<log>/<scenario>/<model>/``; Simple/Advanced are also timed on
   growing shares of the training log (``scaling.csv``).
3. Score (``metrics.py``) every run against the test log (``metrics.csv``).

The per-tool files are collected into ``results/{runtime,scaling,metrics}.csv``
for ``report.py``. Everything that exists is skipped: to recompute a tool,
delete its folder ``results/<log>/<scenario>/<model>/``; to rescore, delete
the ``metrics.csv`` files.
"""

import csv
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from simulation_quality import config, simulators  # noqa: E402
from simulation_quality.common import all_splits  # noqa: E402
from simulation_quality.metrics import score_run  # noqa: E402
from simulation_quality.prepare import prepare_splits  # noqa: E402


def read_csv(path: Path) -> list[dict]:
    if not path.exists():
        return []
    with open(path, newline="", encoding="utf-8") as f:
        return list(csv.DictReader(f))


def write_csv(path: Path, rows: list[dict]) -> None:
    fieldnames = list(dict.fromkeys(key for row in rows for key in row))
    path.parent.mkdir(parents=True, exist_ok=True)
    with open(path, "w", newline="", encoding="utf-8") as f:
        writer = csv.DictWriter(f, fieldnames=fieldnames, restval="")
        writer.writeheader()
        writer.writerows(rows)


def main() -> None:
    prepare_splits()
    splits = all_splits()

    for tool in config.TOOLS:
        for split in splits:
            if not simulators.simulates(tool, split):
                continue
            keys = {"log": split.log, "scenario": split.scenario, "model": tool}
            path = simulators.output_dir(tool, split) / "runtime.csv"
            rows = read_csv(path)
            n_runs = config.RUNS_OVERRIDE.get((tool, split.log), config.N_RUNS)
            runs = sorted(set(range(n_runs)) - {int(r["run"]) for r in rows})
            for row in simulators.simulate(tool, split, runs) if runs else []:
                rows = sorted(rows + [{**keys, **row}], key=lambda r: int(r["run"]))
                write_csv(path, rows)
                print(f"simulated {split.label}/{tool}: {row}")

            path = simulators.output_dir(tool, split) / "scaling.csv"
            if tool in ("simple", "advanced") and not path.exists():
                write_csv(
                    path, [{**keys, **r} for r in simulators.scaling(tool, split)]
                )
                print(f"scaling {split.label}/{tool} done")

    for split in splits:
        actual, actual_types = split.filtered_test()
        for tool in config.TOOLS:
            keys = {"log": split.log, "scenario": split.scenario, "model": tool}
            path = split.results_dir(tool) / "metrics.csv"
            rows = read_csv(path)
            scored = {r["run"] for r in rows}
            for run, log, types in simulators.runs(tool, split):
                if run in scored:
                    continue
                values = score_run(split, actual, actual_types, log, types)
                rows += [
                    {**keys, "run": run, "metric": m, "detail": d, "value": v}
                    for m, d, v in values
                ]
                write_csv(path, rows)
                print(f"scored {split.label}/{tool}/{run}")

    for name in ("runtime", "scaling", "metrics"):
        files = sorted(config.RESULTS_DIR.glob(f"*/*/*/{name}.csv"))
        write_csv(
            config.RESULTS_DIR / f"{name}.csv",
            [row for path in files for row in read_csv(path)],
        )


if __name__ == "__main__":
    main()
