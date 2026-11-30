"""Time Prosimos runs of a discovered Simod model.

Runs inside the Prosimos environment; it does not import totem_lib. Each run
simulates the test log's number of cases from the test log's first case start,
as Simod's own evaluation does.

Usage::

    python prosimos_run.py --bpmn model.bpmn --json model.json --cases 200 \\
        --start "2023-04-20 08:00:00+00:00" --out DIR --runs 0 1 2
"""

import argparse
import json
import random
import time
from pathlib import Path

import numpy as np
import pandas as pd
from prosimos.simulation_engine import run_simulation


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--bpmn", required=True)
    parser.add_argument("--json", required=True)
    parser.add_argument("--cases", type=int, required=True)
    parser.add_argument("--start", required=True)
    parser.add_argument("--out", required=True)
    parser.add_argument("--runs", nargs="+", type=int, required=True)
    parser.add_argument("--seed", type=int, default=0)
    args = parser.parse_args()

    out = Path(args.out)
    out.mkdir(parents=True, exist_ok=True)
    runtimes = []
    for run in args.runs:
        random.seed(args.seed + run)
        np.random.seed(args.seed + run)
        log_path = out / f"run_{run}.csv"
        start = time.perf_counter()
        run_simulation(
            bpmn_path=args.bpmn,
            json_path=args.json,
            total_cases=args.cases,
            log_out_path=str(log_path),
            starting_at=args.start,
        )
        simulation_s = time.perf_counter() - start
        events = len(pd.read_csv(log_path))
        runtimes.append(
            {
                "run": run,
                "seed": args.seed + run,
                "discovery_s": None,
                "simulation_s": simulation_s,
                "events": events,
            }
        )
        print(f"run {run}: {simulation_s:.2f} s, {events} events", flush=True)
    with open(out / "runtime.json", "w") as f:
        json.dump(runtimes, f, indent=2)


if __name__ == "__main__":
    main()
