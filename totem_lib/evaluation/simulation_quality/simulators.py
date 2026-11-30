"""Step 2: running the simulators.

Our model (Simple, Advanced) and the comparison tools (AgentSimulator, Simod,
OCPS). Per tool: ``simulate(tool, split, runs)`` writes the runs to the tool's
results folder and yields one runtime row per run; ``runs(tool, split)`` yields
``(run_name, filtered_log, resource_type_map)`` of the stored runs. The test
window is applied by the metrics.

- simple / advanced: our model from ``totem_lib``, on every scenario; also
  timed on growing shares of the training log (``scaling``).
- agentsim / simod: case-centric logs only, each in its own environment via
  ``tool_runners/``. Simod runs its default configuration and is simulated
  with Prosimos for the test log's number of cases from its first case start.
- ocps: object-centric logs, driven through its Flask backend (see the OCPS
  section).

The comparison tools run in their own Python environments: the scripts in
``tool_runners/`` execute there, this module drives them from ours.
"""

import datetime as dt
import json
import os
import random
import shutil
import subprocess
import time
import urllib.parse
import urllib.request
import uuid
from pathlib import Path

import numpy as np
import pandas as pd
import pm4py
import polars as pl

from totem_lib import ObjectCentricEventLog
from totem_lib.ocel.exporter import export_ocel_to_json
from totem_lib.ocel.importer import import_ocel
from totem_lib.simulation.simulation import OCProcessAreaSimulationModel

from . import config
from .common import (
    components,
    execution_spans,
    load_case_centric_simulation,
    load_ocel,
    results_dir,
    save_ocel,
    with_events,
)

# ---------------------------------------------------------------------------
# Configuration
# ---------------------------------------------------------------------------

RUNNERS_DIR = Path(__file__).resolve().parent / "tool_runners"

OCPS_SEED_TYPES = {"order_management": "orders", "procurechange": "PurchaseRequisition"}
OCPS_DEPTH = 2
OCPS_MAX_STEPS = 10_000_000
OCPS_PORT = 5055
OCPS_BACKEND_DIR = config.EVAL_TOOLS_DIR / "OCPS" / "backend"
WEEK_S = 7 * 24 * 3600

# ---------------------------------------------------------------------------
# Dispatch
# ---------------------------------------------------------------------------


def output_dir(tool, split) -> Path:
    if tool == "ocps":
        return results_dir(split.log, "entire", "ocps")
    return split.results_dir(tool)


def simulates(tool, split) -> bool:
    if tool in ("agentsim", "simod"):
        return not split.object_centric
    if tool == "ocps":
        return split.object_centric and split.scenario == "entire"
    return True


def simulate(tool, split, runs):
    return {
        "simple": simulate_ours,
        "advanced": simulate_ours,
        "agentsim": simulate_agentsim,
        "simod": simulate_simod,
        "ocps": simulate_ocps,
    }[tool](tool, split, runs)


def runs(tool, split):
    if tool in ("simple", "advanced"):
        return runs_ours(tool, split)
    if tool == "ocps":
        return runs_ocps(split)
    if split.object_centric:
        return []
    columns = {
        "agentsim": {
            "case": "case_id",
            "activity": "activity_name",
            "resource": "resource",
            "end": "end_timestamp",
        },
        "simod": {
            "case": "case_id",
            "activity": "activity",
            "resource": "resource",
            "end": "end_time",
        },
    }[tool]
    roles = split.meta.get("roles", {})
    return (
        (path.stem, *load_case_centric_simulation(path, columns, roles))
        for path in sorted(output_dir(tool, split).glob("run_*.csv"))
    )


# ---------------------------------------------------------------------------
# Our model: Simple / Advanced
# ---------------------------------------------------------------------------


def discover(tool, train, area):
    start = time.perf_counter()
    if tool == "simple":
        model = OCProcessAreaSimulationModel.for_simple_simulation(train, area)
    else:
        model = OCProcessAreaSimulationModel.for_advanced_simulation(train, area)
    return model, time.perf_counter() - start


def play_out(model, meta, seed, extra_s=0, arrival_end=None):
    """One seeded run over the test window. The engine floors its start to the
    full hour, so the duration is measured from that hour."""
    random.seed(seed)
    np.random.seed(seed)
    t_start = meta["t_split"]
    hour_start = t_start - t_start % 3600
    start = time.perf_counter()
    sim, finished, spawned = model.run(
        sim_duration_s=int(meta["t_end"] - hour_start + extra_s),
        resource_pool=meta["resource_pool"],
        start_datetime=dt.datetime.fromtimestamp(t_start, tz=dt.timezone.utc),
        arrival_duration_s=(
            None if arrival_end is None else int(arrival_end - hour_start + 1)
        ),
    )
    return sim, time.perf_counter() - start, finished, spawned


def last_arrival(split) -> int:
    """Start of the test log's latest execution: the source logs stop admitting
    cases before they end, and the other tools simulate exactly the test log's
    number of cases."""
    return max(first for first, _ in execution_spans(split.filtered_test()[0]).values())


def simulate_ours(tool, split, runs):
    meta = split.meta
    train = split.train()
    model, discovery_s = discover(tool, train, split.area(train))
    arrival_end = last_arrival(split)
    # Logs of completed cases only: run on until the longest training execution
    # could finish; unfinished executions are dropped by the metrics.
    extra_s = 0
    if meta["complete_cases_only"]:
        extra_s = max(
            (
                last - first
                for first, last in execution_spans(model.filtered_ocel).values()
            ),
            default=0,
        )
    out = output_dir(tool, split)
    for run in runs:
        seed = config.BASE_SEED + run
        sim, simulation_s, finished, spawned = play_out(
            model, meta, seed, extra_s, arrival_end
        )
        save_ocel(sim, out / f"run_{run}")
        yield {
            "run": run,
            "seed": seed,
            "discovery_s": round(discovery_s, 3),
            "simulation_s": round(simulation_s, 3),
            "spawned": spawned,
            "finished": finished,
            "events": sim.events.height,
        }


def runs_ours(tool, split):
    out = output_dir(tool, split)
    types = {
        f"{rtype}_{i + 1}": rtype
        for rtype, count in split.meta["resource_pool"].items()
        for i in range(count)
    }
    for events_file in sorted(out.glob("run_*.events.parquet")):
        run = events_file.name.removesuffix(".events.parquet")
        yield run, load_ocel(out / run), types


# ---------------------------------------------------------------------------
# Our model: runtime scaling
# ---------------------------------------------------------------------------


def scaling(tool, split):
    """Discovery and play-out on ``SCALING_SHARES`` of the training executions
    (sampled with ``BASE_SEED``), ``N_RUNS`` runs each."""
    meta = split.meta
    train = split.train()
    area = split.area(train)
    arrival_end = last_arrival(split)
    component = components(
        train.filter_by_process_area(area).events.get_column("_objects").to_list()
    )
    ids = sorted(set(component.values()))
    for share in config.SCALING_SHARES:
        chosen = set(
            random.Random(config.BASE_SEED).sample(ids, max(1, round(share * len(ids))))
        )
        dropped = {o for o, cc in component.items() if cc not in chosen}
        keep = [
            not dropped.intersection(objs or [])
            for objs in train.events.get_column("_objects").to_list()
        ]
        subset = with_events(train, train.events.filter(pl.Series(keep)))
        model, discovery_s = discover(tool, subset, area)
        for run in range(config.N_RUNS):
            sim, simulation_s, _, _ = play_out(
                model, meta, config.BASE_SEED + run, arrival_end=arrival_end
            )
            yield {
                "share": share,
                "run": run,
                "train_executions": len(chosen),
                "train_events": model.filtered_ocel.events.height,
                "discovery_s": round(discovery_s, 3),
                "simulation_s": round(simulation_s, 3),
                "simulated_events": sim.events.height,
            }


# ---------------------------------------------------------------------------
# Comparison tools: shared helper
# ---------------------------------------------------------------------------


def run_in_tool_env(venv, script, args, cwd=None):
    """Runs a ``tool_runners/`` script with the Python of ``venv``."""
    python = config.EVAL_TOOLS_DIR / venv / "Scripts" / "python.exe"
    env = {**os.environ, "PYTHONPATH": str(cwd)} if cwd else None
    subprocess.run(
        [str(python), str(RUNNERS_DIR / script), *map(str, args)],
        cwd=cwd,
        env=env,
        check=True,
    )


# ---------------------------------------------------------------------------
# Comparison tool: AgentSimulator
# ---------------------------------------------------------------------------


def simulate_agentsim(tool, split, runs):
    """AgentSimulator discovers once and times every run (its train/test mode
    needs ``tool_runners/agentsim.patch``)."""
    out = output_dir(tool, split)
    run_in_tool_env(
        "venv_agentsim",
        "agentsim_run.py",
        ["--train", split.dir / "train.csv", "--test", split.dir / "test.csv"]
        + ["--out", out, "--seed", config.BASE_SEED, "--runs", *runs],
        cwd=config.EVAL_TOOLS_DIR / "AgentSimulator",
    )
    return json.loads((out / "runtime.json").read_text())


# ---------------------------------------------------------------------------
# Comparison tool: Simod (simulated with Prosimos)
# ---------------------------------------------------------------------------


def simulate_simod(tool, split, runs):
    out = output_dir(tool, split)
    discovery = out / "discovery"
    if not (discovery / "discovery.json").exists():
        run_in_tool_env(
            "venv_simod",
            "simod_discover.py",
            ["--train", split.dir / "train.csv", "--out", discovery]
            + ["--seed", config.BASE_SEED],
        )
    discovery_s = json.loads((discovery / "discovery.json").read_text())["discovery_s"]
    bpmn = next((discovery / "best_result").glob("*.bpmn"))
    test = pd.read_csv(split.dir / "test.csv")
    start = pd.to_datetime(test["start_timestamp"], utc=True, format="mixed").min()
    run_in_tool_env(
        "venv_prosimos",
        "prosimos_run.py",
        ["--bpmn", bpmn, "--json", bpmn.with_suffix(".json")]
        + ["--cases", test["case_id"].nunique()]
        + ["--start", start.strftime("%Y-%m-%d %H:%M:%S.%f%z"), "--out", out]
        + ["--seed", config.BASE_SEED, "--runs", *runs],
    )
    rows = json.loads((out / "runtime.json").read_text())
    return [{**row, "discovery_s": discovery_s} for row in rows]


# ---------------------------------------------------------------------------
# Comparison tool: OCPS (Knopp et al.)
# ---------------------------------------------------------------------------
#
# Driven through its Flask backend. Settings follow the paper ("Discovering
# Object-Centric Process Simulation Models", ICPM 2023) where it states them and
# OCPS's defaults elsewhere: input is the entire scenario's training log
# (business objects only); leading type per activity is OCPS's first candidate,
# all allowed types selected; the object model is generated with
# execution-model depth 2 (the paper's G2); the seed type is the root object,
# with as many seed objects as the test log has; simulation runs until every
# generated object is processed.
#
# OCPS cannot be seeded through its API and simulates the entire log only; the
# process-area scenarios are filtered from those runs, which are first moved by
# whole weeks into the test window (OCPS starts its clock at the first event of
# the uploaded log). It writes OCEL 1.0 JSON, converted with pm4py.
#
# OCPS's HEAD (75e4baa) only works with its bundled example; the clone carries
# ``tool_runners/ocps.patch`` (changes marked "eval patch"). The backend is
# started through ``tool_runners/ocps_server.py`` (room for its deep pickles).
# Its export route is broken, so the simulated log is read from the session
# folder.


class OcpsClient:
    """Minimal HTTP client for the OCPS backend routes."""

    def __init__(self):
        self.base_url = f"http://127.0.0.1:{OCPS_PORT}/"
        self.session_key = None

    def request(self, route, query=None, data=None, headers=None, timeout=36000):
        query = dict(query or {})
        if self.session_key:
            query.setdefault("sessionKey", self.session_key)
        url = self.base_url + route + "?" + urllib.parse.urlencode(query)
        req = urllib.request.Request(url, data=data, headers=headers or {})
        with urllib.request.urlopen(req, timeout=timeout) as response:
            return response.read()

    def post_form(self, route, fields):
        body = urllib.parse.urlencode(fields).encode()
        headers = {"Content-Type": "application/x-www-form-urlencoded"}
        return self.request(route, data=body, headers=headers)

    def post_file(self, route, field, filename, content):
        boundary = uuid.uuid4().hex
        head = (
            f"--{boundary}\r\n"
            f'Content-Disposition: form-data; name="{field}"; filename="{filename}"\r\n'
            "Content-Type: application/octet-stream\r\n\r\n"
        ).encode()
        body = head + content + f"\r\n--{boundary}--\r\n".encode()
        headers = {"Content-Type": f"multipart/form-data; boundary={boundary}"}
        return self.request(route, data=body, headers=headers)

    def wait_until_up(self, timeout_s=120):
        deadline = time.time() + timeout_s
        while time.time() < deadline:
            try:
                self.request("", timeout=5)
                return
            except OSError:
                time.sleep(1)
        raise TimeoutError("OCPS backend did not start")

    def upload_and_configure(self, path: Path) -> dict:
        """Uploads the log and sends the frontend's default configuration."""
        info = json.loads(
            self.post_file("upload-ocel", "file", path.name, path.read_bytes())
        )
        self.session_key = info["sessionKey"]
        leading = {
            act: candidates[0]
            for act, candidates in info["activity_leading_type_candidates"].items()
            if candidates
        }
        selected = {
            act: list(types) for act, types in info["activity_allowed_types"].items()
        }
        config_dto = {
            "otypes": info["otypes"],
            "acts": info["acts"],
            "activity_allowed_types": info["activity_allowed_types"],
            "activity_leading_type_candidates": info[
                "activity_leading_type_candidates"
            ],
            "activity_leading_type_groups": info["activity_leading_type_groups"],
            "activity_selected_types": selected,
            "activity_leading_type_selections": leading,
            "non_emitting_types": [],
        }
        self.post_file(
            "ocel-config", "ocelInfo", "blob", json.dumps(config_dto).encode()
        )
        # Activity fields: leading type first, then the other selected types.
        self.activity_fields = {
            f"act:{act}": ",".join(
                [leading[act]] + [t for t in types if t != leading[act]]
            )
            for act, types in selected.items()
            if leading.get(act)
        }
        self.model_fields = {
            "otypes": ",".join(info["otypes"]),
            "executionModelDepth": str(OCPS_DEPTH),
            "executionModelEvaluationDepth": str(OCPS_DEPTH),
            "nonEmittingTypes": "",
            **self.activity_fields,
        }

    @property
    def session_dir(self) -> Path:
        return OCPS_BACKEND_DIR / "runtime_resources" / str(self.session_key)


def export_for_ocps(ocel: ObjectCentricEventLog, target: Path) -> Path:
    """OCEL 2.0 XML for the upload (OCPS cannot store .sqlite uploads). Event
    attributes are dropped: OCPS models no resources, and pm4py cannot export
    the list-valued ``process_area_resources``."""
    target.parent.mkdir(parents=True, exist_ok=True)
    json_path = target.with_suffix(".json")
    ocel = with_events(ocel, ocel.events)
    export_ocel_to_json(
        ObjectCentricEventLog(
            ocel.events.drop("_attributes", strict=False),
            ocel.objects,
            ocel.object_attributes,
        ),
        str(json_path),
    )
    target.unlink(missing_ok=True)
    pm4py.write_ocel2_xml(pm4py.read_ocel2_json(str(json_path)), str(target))
    return target


def simulate_ocps(tool, split, runs):
    out = output_dir(tool, split)
    train = split.train()
    train = train.filter_by_process_area(split.area(train, resource_types=[]))
    test, _ = split.filtered_test()
    seed_type = OCPS_SEED_TYPES[split.log]
    n_seed = test.objects.filter(pl.col("_objType") == seed_type).height
    upload = export_for_ocps(train, out / "input" / "train.xml")
    (out / "input" / "clock_origin.json").write_text(
        json.dumps({"clock_origin": int(train.events["_timestampUnix"].min())})
    )
    python = config.EVAL_TOOLS_DIR / "venv_ocps" / "Scripts" / "python.exe"
    with open(out / "backend.log", "a") as log_file:
        server = subprocess.Popen(
            [str(python), str(RUNNERS_DIR / "ocps_server.py"), str(OCPS_PORT)],
            cwd=OCPS_BACKEND_DIR,
            env={**os.environ, "PYTHONPATH": str(OCPS_BACKEND_DIR)},
            stdout=log_file,
            stderr=subprocess.STDOUT,
        )
        try:
            client = OcpsClient()
            client.wait_until_up()
            start = time.perf_counter()
            client.upload_and_configure(upload)
            client.post_form("initialize-object-generator", client.model_fields)
            client.post_form(
                "discover-ocpn",
                {"sessionKey": client.session_key, **client.activity_fields},
            )
            discovery_s = time.perf_counter() - start
            for run in runs:
                name = f"run_{run}"
                start = time.perf_counter()
                client.post_form(
                    "generate-objects",
                    {
                        **client.model_fields,
                        "seedType": seed_type,
                        "numberOfObjects": str(n_seed),
                    },
                )
                client.request("name-objects", {"name": name})
                generation_s = time.perf_counter() - start
                query = {"useOriginalMarking": "false", "objectModelName": name}
                client.request("initialize-simulation", query)
                client.request("simulate", {**query, "steps": str(OCPS_MAX_STEPS)})
                simulation_s = time.perf_counter() - start
                source = client.session_dir / "simulated_logs" / name
                shutil.copyfile(
                    source / "simulated_ocel.jsonocel", out / f"{name}.jsonocel"
                )
                yield {
                    "run": run,
                    "seed": "",
                    "discovery_s": round(discovery_s, 3),
                    "simulation_s": round(simulation_s, 3),
                    "object_generation_s": round(generation_s, 3),
                }
        finally:
            server.terminate()
            server.wait()
    shutil.rmtree(client.session_dir, ignore_errors=True)


def runs_ocps(split):
    """OCPS runs, moved by whole weeks into the test window (weekday and time
    of day unchanged) and filtered to the scenario."""
    if not split.object_centric:
        return
    out = output_dir("ocps", split)
    origin_file = out / "input" / "clock_origin.json"
    if not origin_file.exists():
        return
    origin = json.loads(origin_file.read_text())["clock_origin"]
    shift = (split.meta["t_split"] - origin) // WEEK_S * WEEK_S
    for export in sorted(out.glob("run_*.jsonocel")):
        target = export.with_suffix(".ocel2.json")
        if not target.exists():
            pm4py.write_ocel2_json(pm4py.read_ocel_json(str(export)), str(target))
        raw = import_ocel(str(target))
        raw = ObjectCentricEventLog(
            raw.events.with_columns(pl.col("_timestampUnix") + shift),
            raw.objects,
            raw.object_attributes,
        )
        filtered = raw.filter_by_process_area(split.area(raw, resource_types=[]))
        yield export.name.split(".")[0], filtered, {}
