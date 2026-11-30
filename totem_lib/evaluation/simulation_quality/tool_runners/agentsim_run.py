"""Discover once, then time every AgentSimulator run separately.

Runs inside AgentSimulator's own environment with its repository as working
directory (``source`` must be importable); it does not import totem_lib.
The loop mirrors ``source.simulation.simulate_process`` (all runs share the
discovered case arrival times, as there) and only adds per-run seeding and
timing.

Usage::

    python agentsim_run.py --train train.csv --test test.csv --out DIR --runs 0 1 2
"""

import argparse
import concurrent.futures
import json
import random
import time
from functools import partial
from pathlib import Path

import numpy as np
import pandas as pd

# AgentSimulator's concurrency oracle opens ProcessPoolExecutor() with one
# worker per core; each worker imports pm4py, which exhausts the memory of a
# 16-core laptop. Fewer workers change only the parallelism, not the results.
MAX_WORKERS = 4
concurrent.futures.ProcessPoolExecutor = partial(
    concurrent.futures.ProcessPoolExecutor, max_workers=MAX_WORKERS
)

from source.agent_simulator import AgentSimulator  # noqa: E402
from source.discovery import discover_simulation_parameters  # noqa: E402
from source.simulation import BusinessProcessModel, Case  # noqa: E402

COLUMNS = ("case_id", "activity_name", "resource", "start_timestamp", "end_timestamp")


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--train", required=True)
    parser.add_argument("--test", required=True)
    parser.add_argument("--out", required=True)
    parser.add_argument("--runs", nargs="+", type=int, required=True)
    parser.add_argument("--seed", type=int, default=0)
    args = parser.parse_args()

    params = {
        "PATH_LOG": args.train,
        "PATH_LOG_test": args.test,
        "train_and_test": True,
        "column_names": {c: c for c in COLUMNS},
        "num_simulations": len(args.runs),
        # The paper's main results let AgentSimulator choose orchestration and
        # extraneous delays on the validation set.
        "determine_automatically": True,
        "central_orchestration": False,
        "discover_extr_delays": False,
        "discover_parallel_work": False,
    }
    simulator = AgentSimulator(params)
    df_train, df_test, n_test, df_val, n_val = simulator._split_log()
    start = time.perf_counter()
    df_train, sim_params = discover_simulation_parameters(
        df_train,
        df_test,
        df_val,
        simulator.data_dir,
        n_test,
        n_val,
        params["determine_automatically"],
        params["central_orchestration"],
        params["discover_extr_delays"],
    )
    discovery_s = time.perf_counter() - start

    first_arrival = sim_params["case_arrival_times"][0]
    sim_params["start_timestamp"] = first_arrival
    sim_params["case_arrival_times"] = sim_params["case_arrival_times"][1:]

    out = Path(args.out)
    out.mkdir(parents=True, exist_ok=True)
    runtimes = []
    for run in args.runs:
        random.seed(args.seed + run)
        np.random.seed(args.seed + run)
        start = time.perf_counter()
        model = BusinessProcessModel(df_train, sim_params)
        cases = [Case(case_id=0, start_timestamp=first_arrival)]
        while model.sampled_case_starting_times:
            model.step(cases)
        log = pd.DataFrame(model.simulated_events)
        log["resource"] = log["agent"].map(sim_params["agent_to_resource"])
        simulation_s = time.perf_counter() - start
        log.to_csv(out / f"run_{run}.csv", index=False)
        runtimes.append(
            {
                "run": run,
                "seed": args.seed + run,
                "discovery_s": discovery_s,
                "simulation_s": simulation_s,
                "events": len(log),
            }
        )
        print(f"run {run}: {simulation_s:.2f} s, {len(log)} events", flush=True)
    with open(out / "runtime.json", "w") as f:
        json.dump(runtimes, f, indent=2)


if __name__ == "__main__":
    main()
