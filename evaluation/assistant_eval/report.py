"""Summaries of an evaluation run: per-model and per-category pass rates, pass^k, cost, latency, failures."""

from __future__ import annotations

import csv
import json
import random
import statistics
from collections import Counter, defaultdict
from pathlib import Path
from typing import Any, Dict, List


def bootstrap_ci(outcomes: List[bool], n: int = 2000, seed: int = 7) -> tuple:
    """95% percentile bootstrap interval of a pass rate (tasks are few, so no normal approximation)."""
    if not outcomes:
        return (None, None)
    rng = random.Random(seed)
    k = len(outcomes)
    rates = sorted(sum(rng.choice(outcomes) for _ in range(k)) / k for _ in range(n))
    return (rates[int(0.025 * n)], rates[int(0.975 * n) - 1])


def summarize(results: List[Dict[str, Any]]) -> Dict[str, Any]:
    ran = [r for r in results if not r.get("skipped")]
    by_model: Dict[str, List[Dict[str, Any]]] = defaultdict(list)
    for r in ran:
        by_model[r.get("config") or r["model"]].append(r)

    models = {}
    for model, rs in sorted(by_model.items()):
        per_task: Dict[str, List[bool]] = defaultdict(list)
        per_cat: Dict[str, List[bool]] = defaultdict(list)
        fails: Counter = Counter()
        latencies, costs, grounded = [], [], []
        for r in rs:
            per_task[r["task"]].append(r["passed"])
            per_cat[r["category"]].append(r["passed"])
            costs.append(r["cost_usd"])
            latencies.extend(t["latency_s"] for t in r["turns"])
            grounded.extend(t["score"]["grounded_ratio"] for t in r["turns"] if t["score"]["grounded_ratio"] is not None)
            if r.get("crash"):
                fails[f"{r['task']}: crash {r['crash'][:80]}"] += 1
            for t in r["turns"]:
                if not t["transcript_valid"]:
                    fails[f"{r['task']}: invalid transcript"] += 1
                for c in t["score"]["checks"]:
                    if c["passed"] is False and c.get("gating", True):
                        fails[f"{r['task']}: {c['check']}"] += 1
        judged = [(c["passed"]) for r in rs for t in r["turns"] for c in t["score"]["checks"]
                  if c["check"] == "Judge" and not c.get("skipped")]
        lo, hi = bootstrap_ci([r["passed"] for r in rs])
        models[model] = {
            "runs": len(rs),
            "pass_rate": sum(r["passed"] for r in rs) / len(rs),
            "pass_rate_ci95": [lo, hi],
            "judge_correct_rate": (sum(judged) / len(judged)) if judged else None,
            "pass_all_repeats": sum(all(v) for v in per_task.values()) / len(per_task),
            "by_category": {c: sum(v) / len(v) for c, v in sorted(per_cat.items())},
            "by_task": {t: f"{sum(v)}/{len(v)}" for t, v in sorted(per_task.items())},
            "cost_usd_total": round(sum(costs), 4),
            "cost_usd_per_task": round(statistics.mean(costs), 4) if costs else 0,
            "latency_s_median": round(statistics.median(latencies), 1) if latencies else None,
            "latency_s_p90": round(sorted(latencies)[int(0.9 * (len(latencies) - 1))], 1) if latencies else None,
            "grounded_ratio_mean": round(statistics.mean(grounded), 3) if grounded else None,
            "top_failures": fails.most_common(15),
        }
    return {"runs": len(results), "skipped": len(results) - len(ran), "models": models}


def write_report(results: List[Dict[str, Any]], out_dir: Path, truth_note: str = "") -> Path:
    summary = summarize(results)
    (out_dir / "summary.json").write_text(json.dumps(summary, indent=2), encoding="utf-8")
    lines = ["# Assistant evaluation", ""]
    if truth_note:
        lines += [f"_{truth_note}_", ""]
    lines += ["| Configuration | Runs | Pass (95% CI) | Pass all repeats | Judge: correct | Cost total | Cost/task | Latency median / p90 (s) | Numbers grounded |",
              "|---|---|---|---|---|---|---|---|---|"]
    for model, m in summary["models"].items():
        grounded = "" if m["grounded_ratio_mean"] is None else f"{m['grounded_ratio_mean']:.0%}"
        lo, hi = m["pass_rate_ci95"]
        ci = f" ({lo:.0%}–{hi:.0%})" if lo is not None else ""
        judge = "" if m["judge_correct_rate"] is None else f"{m['judge_correct_rate']:.0%}"
        lines.append(
            f"| {model} | {m['runs']} | {m['pass_rate']:.0%}{ci} | {m['pass_all_repeats']:.0%} | {judge} | ${m['cost_usd_total']:.2f} | "
            f"${m['cost_usd_per_task']:.3f} | {m['latency_s_median']} / {m['latency_s_p90']} | {grounded} |"
        )
    if summary["skipped"]:
        lines += ["", f"{summary['skipped']} job(s) skipped: budget reached."]
    for model, m in summary["models"].items():
        lines += ["", f"## {model}", "", "| Category | Pass |", "|---|---|"]
        lines += [f"| {c} | {v:.0%} |" for c, v in m["by_category"].items()]
        lines += ["", "| Task | Passed |", "|---|---|"] + [f"| {t} | {v} |" for t, v in m["by_task"].items()]
        if m["top_failures"]:
            lines += ["", "Most frequent failing checks:", ""] + [f"- {f} ×{n}" for f, n in m["top_failures"]]
    path = out_dir / "summary.md"
    path.write_text("\n".join(lines) + "\n", encoding="utf-8")
    write_csv(results, out_dir / "results.csv")
    return path


def write_csv(results: List[Dict[str, Any]], path: Path) -> None:
    """One row per run, for analysis in pandas/R/LaTeX (the JSONL has the full transcripts)."""
    cols = ["task", "category", "model", "prompt", "harness", "repeat", "passed", "judge", "cost_usd", "latency_s",
            "model_calls", "tools", "failed_checks", "skipped"]
    with path.open("w", newline="", encoding="utf-8") as fh:
        w = csv.DictWriter(fh, fieldnames=cols)
        w.writeheader()
        for r in results:
            turns = r.get("turns") or []
            checks = [c for t in turns for c in t["score"]["checks"]]
            judge = [c["passed"] for c in checks if c["check"] == "Judge" and not c.get("skipped")]
            w.writerow({
                "task": r["task"], "category": r["category"], "model": r["model"], "prompt": r.get("prompt", "production"),
                "harness": r.get("harness", "mcp"), "repeat": r["repeat"], "passed": int(bool(r["passed"])),
                "judge": "" if not judge else int(all(judge)), "cost_usd": r.get("cost_usd", 0), "latency_s": r.get("latency_s", ""),
                "model_calls": sum(t.get("model_calls", 0) for t in turns),
                "tools": ";".join(x["name"] for t in turns for x in t.get("tools", [])),
                "failed_checks": ";".join(c["check"] for c in checks if c["passed"] is False and c.get("gating", True)),
                "skipped": r.get("skipped", ""),
            })
