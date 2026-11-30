"""Discover a Simod model on the training split and time the discovery.

Runs inside the Simod environment; it does not import totem_lib. Simod runs
with its default configuration (``SimodSettings.default()``); only the training
log and its column names are set. Without a test log Simod skips its final
evaluation, which is not part of discovery. The model (BPMN + Prosimos JSON) and
the settings actually used end up in ``<out>/best_result/``, the discovery time
in ``<out>/discovery.json``.

Usage::

    python simod_discover.py --train train.csv --out DIR --seed 0
"""

import argparse
import json
import os
import random
import time
from pathlib import Path

import numpy as np

LOG_COLUMNS = {
    "case": "case_id",
    "activity": "activity_name",
    "resource": "resource",
    "start_time": "start_timestamp",
    "end_time": "end_timestamp",
}


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--train", required=True)
    parser.add_argument("--out", required=True)
    parser.add_argument("--seed", type=int, default=0)
    args = parser.parse_args()

    out = Path(args.out).resolve()
    out.mkdir(parents=True, exist_ok=True)

    os.environ["HYPEROPT_FMIN_SEED"] = str(args.seed)
    random.seed(args.seed)
    np.random.seed(args.seed)

    from pix_framework.io.event_log import EventLogIDs
    from simod.event_log.event_log import EventLog
    from simod.settings.simod_settings import SimodSettings
    from simod.simod import Simod

    settings = SimodSettings.default()
    settings.common.train_log_path = Path(args.train).resolve()
    settings.common.log_ids = EventLogIDs(**LOG_COLUMNS)
    start = time.perf_counter()
    event_log = EventLog.from_path(
        log_ids=settings.common.log_ids,
        train_log_path=settings.common.train_log_path,
        test_log_path=None,
        preprocessing_settings=settings.preprocessing,
        need_test_partition=False,
    )
    Simod(settings, event_log=event_log, output_dir=out).run()
    discovery_s = time.perf_counter() - start

    with open(out / "discovery.json", "w") as f:
        json.dump({"seed": args.seed, "discovery_s": discovery_s}, f, indent=2)
    print(f"discovery: {discovery_s:.0f} s", flush=True)


if __name__ == "__main__":
    main()
