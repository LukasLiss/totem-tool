"""Qualitative evaluation: what-if scenarios against the unmodified model.

Run from ``totem_lib/`` with ``backend/.venv`` active::

    python evaluation/simulation_quality/qualitative_evaluation.py

The baseline model is mined once per play-out strategy from the training log of
``LOG``/``AREA``. Every scenario copies it, changes one component, plays it out
``len(SEEDS)`` times with the baseline's seeds and is compared with the baseline
runs of the same strategy. A second set of baseline runs with other seeds gives
the noise between unmodified runs.

The area was chosen in a pilot screening (pool of each type halved, arrivals
doubled): its cycle times respond to resource changes and every execution
completes in the baseline.

Arrivals are generated over the test window; the run continues for the longest
training execution so that executions can finish. Simulated logs are stored in
``results/qualitative/<LOG>_<AREA>/runs/<strategy>/<scenario>/`` and reused;
delete a scenario's folder to simulate it again. The tables are printed and
written to ``results/qualitative/<LOG>_<AREA>/{runs,distances,verdicts}.csv``.

Verdict per expectation: the difference of the means must exceed two standard
errors (``+``/``-``), stay below them (``0``), or every scenario run must be
exactly zero (``=0``).
"""

import copy
import csv
import math
import statistics
import sys
from collections import defaultdict
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from simulation_quality import config  # noqa: E402
from simulation_quality.common import (  # noqa: E402
    Split,
    execution_ids,
    execution_spans,
    load_ocel,
    save_ocel,
)
from simulation_quality.simulators import discover, play_out  # noqa: E402
from totem_lib.simulation.evaluation import (  # noqa: E402
    active_hour_share_distance,
    circadian_event_distribution_distance,
    cycle_time_distribution_distance,
    interarrival_time_distribution_distance,
    resource_distribution_distance,
)
from totem_lib.simulation.utils.event_resources import (  # noqa: E402
    event_resource_ids,
)
from totem_lib.simulation.utils.resource_calendar import WEEKDAYS  # noqa: E402

# --- Settings -----------------------------------------------------------------

LOG = "procurechange"
AREA = "receiving"
STRATEGIES = ("simple", "advanced")
SEEDS = [config.BASE_SEED + run for run in range(config.N_RUNS)]
NOISE_SEEDS = [1000 + seed for seed in SEEDS]

# S1, S3, S5 change the quality inspectors.
SIGMA = "QUALITY"
# 16 in the baseline; 8/12/24/32 = 50/75/150/200 %, 9-11 locate the tipping point.
POOL_SIZES = (8, 9, 10, 11, 12, 24, 32)
ARRIVAL_FACTOR = 1.5
SATURDAY_HOURS = range(8, 16)
CAPACITY_SHARE_FACTORS = (0.5, 0.25)
# S4: the inspector who starts an inspection also completes it; the baseline
# mined "disjoint" for these pairs.
CONSTRAINT_TYPE = "QUALITY"
CONSTRAINT_KIND = "same_resource"
CONSTRAINT_ACTIVITY = "Quality Inspection Started"
CONSTRAINT_OTHERS = ("Quality Inspection Passed", "Quality Inspection Failed")

OUT_DIR = config.RESULTS_DIR / "qualitative" / f"{LOG}_{AREA}"

# --- Helpers ------------------------------------------------------------------


def resource_type_map(pool):
    return {
        f"{rtype}_{i + 1}": rtype for rtype, count in pool.items() for i in range(count)
    }


def zero_slots(model):
    """Per resource type the (weekday, hour) slots no calendar of it covers."""
    slots = {}
    for rtype in set(model.type_calendars) | set(model.shift_patterns):
        matrices = [p["probability"] for p in model.shift_patterns.get(rtype, [])]
        if rtype in model.type_calendars:
            matrices.append(model.type_calendars[rtype])
        slots[rtype] = {
            (day, hour)
            for day in WEEKDAYS
            for hour in range(24)
            if all((m.get(day) or [1.0] * 24)[hour] <= 0 for m in matrices)
        }
    return slots


def simulate(strategy, name, model, pool, seeds=SEEDS):
    logs = []
    meta = {**split.meta, "resource_pool": pool}
    for seed in seeds:
        path = OUT_DIR / "runs" / strategy / name / f"seed_{seed}"
        if Path(f"{path}.events.parquet").exists():
            logs.append(load_ocel(path))
            continue
        sim, _, _, _ = play_out(model, meta, seed, EXTRA_S, arrival_end=T_END)
        save_ocel(sim, path)
        logs.append(sim)
    print(f"  {strategy}/{name}: {len(logs)} runs")
    return logs


def constraint_violated(first, others):
    if CONSTRAINT_KIND == "disjoint":
        return bool(set(first) & set(others))
    return not set(others) <= set(first)


def describe(log, model, pool):
    """Descriptive figures of one simulated log."""
    type_of = resource_type_map(pool)
    ids = execution_ids(log)
    spans = execution_spans(log, ids)
    cycle_h = [(last - first) / 3600 for first, last in spans.values()]
    arrivals = sorted(first for first, _ in spans.values())
    row = {
        "executions": len(spans),
        "events": log.events.height,
        "ct_mean_h": statistics.fmean(cycle_h),
        "ct_p90_h": float(np.percentile(cycle_h, 90)),
        "iat_mean_h": statistics.fmean(np.diff(arrivals)) / 3600,
    }
    quarter = (T_END - T_START) / 4
    for q in range(4):
        lo, hi = T_START + q * quarter, T_START + (q + 1) * quarter
        chosen = [(b - a) / 3600 for a, b in spans.values() if lo <= a < hi]
        row[f"ct_mean_h_q{q + 1}"] = statistics.fmean(chosen) if chosen else math.nan
    row["ct_growth_h"] = row["ct_mean_h_q4"] - row["ct_mean_h_q1"]

    closed = zero_slots(model)
    resources = event_resource_ids(log)
    participations = defaultdict(int)
    hours = defaultdict(set)
    sigma_events = sigma_saturday = calendar_violations = 0
    by_execution = defaultdict(lambda: ([], []))
    events = log.events.select(["_eventId", "_timestampUnix", "_activity"])
    for (event_id, ts, activity), cc in zip(events.iter_rows(), ids, strict=True):
        moment = np.datetime64(int(ts), "s").astype(object)
        slot = (WEEKDAYS[moment.weekday()], moment.hour)
        rids = resources[event_id]
        if any(type_of.get(r) == SIGMA for r in rids):
            sigma_events += 1
            sigma_saturday += slot[0] == "Saturday"
        for rid in rids:
            rtype = type_of.get(rid)
            participations[rid] += 1
            hours[rid].add(ts // 3600)
            calendar_violations += slot in closed.get(rtype, ())
            if rtype == CONSTRAINT_TYPE and cc is not None:
                if activity == CONSTRAINT_ACTIVITY:
                    by_execution[cc][0].append(rid)
                elif activity in CONSTRAINT_OTHERS:
                    by_execution[cc][1].append(rid)

    total_hours = (T_SIM_END - T_START) / 3600
    for rtype, count in pool.items():
        rids = [r for r, t in type_of.items() if t == rtype]
        row[f"events_per_resource|{rtype}"] = (
            sum(participations[r] for r in rids) / count
        )
        row[f"ahs_mean|{rtype}"] = sum(len(hours[r]) for r in rids) / (
            count * total_hours
        )
    used = {r for r in participations if r in type_of}
    row["unknown_resources"] = len(set(participations) - used)
    row["calendar_violations"] = calendar_violations
    row["saturday_share_sigma"] = sigma_saturday / sigma_events if sigma_events else 0
    compared = [(a, b) for a, b in by_execution.values() if a and b]
    row["constraint_violation_share"] = (
        sum(constraint_violated(a, b) for a, b in compared) / len(compared)
        if compared
        else math.nan
    )
    return row


def distances(reference, reference_pool, logs, pool):
    """Distances of each run to the reference run with the same index."""
    rows = []
    ref_types, types = resource_type_map(reference_pool), resource_type_map(pool)
    for actual, simulated in zip(reference, logs, strict=True):
        per_resource = resource_distribution_distance(
            actual,
            simulated,
            actual_obj_type_map=ref_types,
            simulated_obj_type_map=types,
        )
        shares = active_hour_share_distance(
            actual,
            simulated,
            T_START,
            T_SIM_END,
            actual_obj_type_map=ref_types,
            simulated_obj_type_map=types,
        )
        rows.append(
            {
                "ctd_h": cycle_time_distribution_distance(actual, simulated),
                "iatd_h": interarrival_time_distribution_distance(actual, simulated),
                "ced_h": circadian_event_distribution_distance(actual, simulated),
                "events_per_resource_wd|sigma": per_resource.get(SIGMA, {}).get(
                    "events_per_resource_1wd"
                ),
                "ahs_wd|sigma": shares.get(SIGMA, {}).get("share_1wd"),
            }
        )
    return rows


def mean_sd(values):
    values = [v for v in values if v is not None and not math.isnan(v)]
    if not values:
        return math.nan, math.nan
    return statistics.fmean(values), statistics.stdev(values) if len(values) > 1 else 0


def verdict(base_values, scenario_values, expected):
    if expected == "=0":
        return "yes" if all(v == 0 for v in scenario_values) else "NO"
    mb, sb = mean_sd(base_values)
    ms, ss = mean_sd(scenario_values)
    se = math.sqrt((sb**2 + ss**2) / len(SEEDS))
    clear = abs(ms - mb) > 2 * se
    if expected == "0":
        return "yes" if not clear else "NO"
    direction = ms > mb if expected == "+" else ms < mb
    return "yes" if clear and direction else "NO"


def evaluate(strategy, name, logs, model, pool, expectations):
    """Prints and collects figures, distances and verdicts of one scenario."""
    expectations = {
        **expectations,
        "calendar_violations": "=0",
        "unknown_resources": "=0",
    }
    base_logs, base_figures, noise_distances = BASELINE[strategy]
    figures = [describe(log, model, pool) for log in logs]
    for seed, row in zip(SEEDS, figures, strict=True):
        RUN_ROWS.append({"strategy": strategy, "scenario": name, "seed": seed, **row})
    dists = distances(base_logs, BASE_POOL, logs, pool)
    for seed, row in zip(SEEDS, dists, strict=True):
        DISTANCE_ROWS.append(
            {"strategy": strategy, "scenario": name, "seed": seed, **row}
        )

    print(f"\n  [{strategy}]")
    print(f"  {'metric':<32}{'baseline':>20}{'scenario':>20}{'change':>9}  expected")
    for metric in figures[0]:
        base_values = [row[metric] for row in base_figures]
        values = [row[metric] for row in figures]
        mb, sb = mean_sd(base_values)
        ms, ss = mean_sd(values)
        change = f"{(ms - mb) / abs(mb):+.0%}" if mb else ""
        expected = expectations.get(metric, "")
        result = verdict(base_values, values, expected) if expected else ""
        print(
            f"  {metric:<32}{mb:>12.3f} ±{sb:>6.3f}{ms:>12.3f} ±{ss:>6.3f}"
            f"{change:>9}  {expected:<3} {result}"
        )
        if expected:
            VERDICT_ROWS.append(
                {
                    "strategy": strategy,
                    "scenario": name,
                    "metric": metric,
                    "expected": expected,
                    "baseline_mean": mb,
                    "baseline_sd": sb,
                    "scenario_mean": ms,
                    "scenario_sd": ss,
                    "met": result,
                }
            )
    print(f"\n  {'distance to baseline':<32}{'noise':>20}{'scenario':>20}")
    for metric in dists[0]:
        mn, sn = mean_sd([row[metric] for row in noise_distances])
        ms, ss = mean_sd([row[metric] for row in dists])
        print(f"  {metric:<32}{mn:>12.3f} ±{sn:>6.3f}{ms:>12.3f} ±{ss:>6.3f}")


def write_csv(path, rows):
    path.parent.mkdir(parents=True, exist_ok=True)
    with open(path, "w", newline="", encoding="utf-8") as f:
        writer = csv.DictWriter(
            f, fieldnames=list(dict.fromkeys(k for r in rows for k in r))
        )
        writer.writeheader()
        writer.writerows(rows)


def header(title):
    print(f"\n{'-' * 60}\n{title}\n{'-' * 60}")


RUN_ROWS, DISTANCE_ROWS, VERDICT_ROWS = [], [], []

# ---------------------------------------------------------------------------
# Baseline model
# ---------------------------------------------------------------------------

header(f"Baseline: {LOG}/{AREA}")
split = Split(LOG, AREA, object_centric=True)
train = split.train()
BASE_POOL = dict(split.meta["resource_pool"])
T_END = split.meta["t_end"]
T_START = split.meta["t_split"] - split.meta["t_split"] % 3600
MODELS = {}
for strategy in STRATEGIES:
    MODELS[strategy], discovery_s = discover(strategy, train, split.area(train))
    print(f"  {strategy} discovered in {discovery_s:.1f} s")
EXTRA_S = max(
    (
        last - first
        for first, last in execution_spans(MODELS[STRATEGIES[0]].filtered_ocel).values()
    ),
    default=0,
)
T_SIM_END = T_END + EXTRA_S
print(f"  pool {BASE_POOL}")
print(f"  capacity shares {MODELS[STRATEGIES[0]].pa_capacity_shares}")
print(
    f"  arrivals over {(T_END - T_START) / 86400:.0f} days, "
    f"run-on {EXTRA_S / 86400:.0f} days"
)

BASELINE = {}
for strategy in STRATEGIES:
    model = MODELS[strategy]
    base_logs = simulate(strategy, "baseline", model, BASE_POOL)
    noise_logs = simulate(strategy, "baseline_noise", model, BASE_POOL, NOISE_SEEDS)
    base_figures = [describe(log, model, BASE_POOL) for log in base_logs]
    noise_distances = distances(base_logs, BASE_POOL, noise_logs, BASE_POOL)
    BASELINE[strategy] = (base_logs, base_figures, noise_distances)
    for seed, row in zip(SEEDS, base_figures, strict=True):
        RUN_ROWS.append(
            {"strategy": strategy, "scenario": "baseline", "seed": seed, **row}
        )
    for seed, row in zip(NOISE_SEEDS, noise_distances, strict=True):
        DISTANCE_ROWS.append(
            {"strategy": strategy, "scenario": "baseline_noise", "seed": seed, **row}
        )

# ---------------------------------------------------------------------------
# Scenario 1: resource pool of SIGMA scaled
# ---------------------------------------------------------------------------

for size in POOL_SIZES:
    pool = {**BASE_POOL, SIGMA: size}
    header(
        f"Scenario 1: pool of {SIGMA} {size} resources "
        f"({size / BASE_POOL[SIGMA]:.0%})"
    )
    direction = "+" if size < BASE_POOL[SIGMA] else "-"
    for strategy in STRATEGIES:
        model = MODELS[strategy]
        logs = simulate(strategy, f"s1_pool_{size}", model, pool)
        evaluate(
            strategy,
            f"s1_pool_{size}",
            logs,
            model,
            pool,
            {
                "ct_mean_h": direction,
                "ct_p90_h": direction,
                f"events_per_resource|{SIGMA}": direction,
                f"ahs_mean|{SIGMA}": direction,
            },
        )

# ---------------------------------------------------------------------------
# Scenario 2: arrival rate of all variants increased
# ---------------------------------------------------------------------------

header(f"Scenario 2: arrival rate x{ARRIVAL_FACTOR}")
for strategy in STRATEGIES:
    model = copy.deepcopy(MODELS[strategy])
    playout = model.playout_strategy
    arrivals = (
        getattr(playout, "arrival_distribution", None)
        or playout.variant_arrival_distribution
    )
    for profile in arrivals.values():
        for rates in profile["avg_arrivals_per_hour"].values():
            for hour in rates:
                rates[hour] *= ARRIVAL_FACTOR
    logs = simulate(strategy, "s2_arrivals", model, BASE_POOL)
    evaluate(
        strategy,
        "s2_arrivals",
        logs,
        model,
        BASE_POOL,
        {
            "executions": "+",
            "events": "+",
            "iat_mean_h": "-",
            f"ahs_mean|{SIGMA}": "+",
            "ct_mean_h": "+",
            "ct_growth_h": "+",
        },
    )

# ---------------------------------------------------------------------------
# Scenario 3: Saturday shift for SIGMA
# ---------------------------------------------------------------------------

header(
    f"Scenario 3: Saturday shift {SATURDAY_HOURS[0]}-{SATURDAY_HOURS[-1] + 1} h "
    f"for {SIGMA}"
)
for strategy in STRATEGIES:
    model = copy.deepcopy(MODELS[strategy])
    calendars = [p["probability"] for p in model.shift_patterns.get(SIGMA, [])]
    if SIGMA in model.type_calendars:
        calendars.append(model.type_calendars[SIGMA])
    for calendar in calendars:
        for hour in SATURDAY_HOURS:
            calendar["Saturday"][hour] = 1.0
    logs = simulate(strategy, "s3_saturday", model, BASE_POOL)
    evaluate(
        strategy,
        "s3_saturday",
        logs,
        model,
        BASE_POOL,
        {"saturday_share_sigma": "+", "ct_mean_h": "-"},
    )

# ---------------------------------------------------------------------------
# Scenario 4: constraint changed for CONSTRAINT_TYPE
# ---------------------------------------------------------------------------

header(f"Scenario 4: {CONSTRAINT_ACTIVITY} {CONSTRAINT_KIND} with {CONSTRAINT_OTHERS}")
for strategy in STRATEGIES:
    model = copy.deepcopy(MODELS[strategy])
    for constraints in [
        *model.resource_constraints.values(),
        model.fallback_constraints,
    ]:
        for other in CONSTRAINT_OTHERS:
            for a, b in ((CONSTRAINT_ACTIVITY, other), (other, CONSTRAINT_ACTIVITY)):
                constraints.setdefault(a, {}).setdefault(b, {})[
                    CONSTRAINT_TYPE
                ] = CONSTRAINT_KIND
    logs = simulate(strategy, "s4_constraint", model, BASE_POOL)
    evaluate(
        strategy,
        "s4_constraint",
        logs,
        model,
        BASE_POOL,
        {"constraint_violation_share": "=0", "ct_mean_h": "+"},
    )

# ---------------------------------------------------------------------------
# Scenario 5: capacity share of SIGMA reduced (external load)
# ---------------------------------------------------------------------------

for factor in CAPACITY_SHARE_FACTORS:
    share = MODELS[STRATEGIES[0]].pa_capacity_shares.get(SIGMA, 1.0) * factor
    header(f"Scenario 5: capacity share of {SIGMA} {share:.2f}")
    for strategy in STRATEGIES:
        model = copy.deepcopy(MODELS[strategy])
        model.pa_capacity_shares = {
            **model.pa_capacity_shares,
            SIGMA: model.pa_capacity_shares.get(SIGMA, 1.0) * factor,
        }
        logs = simulate(strategy, f"s5_share_{factor}", model, BASE_POOL)
        evaluate(
            strategy,
            f"s5_share_{factor}",
            logs,
            model,
            BASE_POOL,
            {"ct_mean_h": "+", "ct_p90_h": "+"},
        )

# ---------------------------------------------------------------------------
# Output
# ---------------------------------------------------------------------------

header("Expectations met (simple / advanced)")
met = {(r["strategy"], r["scenario"], r["metric"]): r["met"] for r in VERDICT_ROWS}
for scenario, metric in dict.fromkeys(
    (r["scenario"], r["metric"]) for r in VERDICT_ROWS
):
    results = " / ".join(met.get((s, scenario, metric), "-") for s in STRATEGIES)
    print(f"  {scenario:<20}{metric:<32}{results}")

write_csv(OUT_DIR / "runs.csv", RUN_ROWS)
write_csv(OUT_DIR / "distances.csv", DISTANCE_ROWS)
write_csv(OUT_DIR / "verdicts.csv", VERDICT_ROWS)
print(f"\nWritten to {OUT_DIR}")
