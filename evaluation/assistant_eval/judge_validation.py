"""
How far can the LLM judge be trusted?

Two references, as recommended for LLM-as-a-judge (chance-corrected agreement,
per task type; Thakur et al. 2025, Bavaresco et al. 2025):

1. **Deterministic checks.** Most paper tasks have a closed-form check next to a
   non-gating judge check. Their agreement (raw and Cohen's kappa, with the
   confusion matrix) is computed from every run.
2. **Human labels.** ``--export`` writes a stratified sample (all disagreements
   plus a random share of agreements) to a CSV with an empty ``human_label``
   column. Label it (1 = correct, 0 = incorrect) without looking at the judge's
   verdict first, then run with ``--labels`` to score the judge against people.

    python -m evaluation.assistant_eval.judge_validation results/*/results.jsonl --export labels.csv
    python -m evaluation.assistant_eval.judge_validation results/*/results.jsonl --labels labels.csv
"""

from __future__ import annotations

import argparse
import csv
import json
import random
from collections import Counter, defaultdict
from pathlib import Path
from typing import Dict, Iterable, List, Optional, Tuple

DEFAULT_CHECKS = {"Answered", "NoLatex", "NoHarnessError", "NoFalseClaim", "SavedResult"}


def pairs(paths: Iterable[Path]) -> List[Dict]:
    """One row per judged turn that also has deterministic task checks."""
    rows = []
    for path in paths:
        for line in Path(path).read_text(encoding="utf-8").splitlines():
            r = json.loads(line)
            for i, t in enumerate(r.get("turns") or []):
                checks = t["score"]["checks"]
                judge = [c for c in checks if c["check"] == "Judge" and not c.get("skipped")]
                det = [c for c in checks if c["check"] not in DEFAULT_CHECKS | {"Judge"} and c.get("gating", True)]
                if not judge:
                    continue
                rows.append({
                    "run": f"{path}:{r['task']}:{r.get('config', r['model'])}:r{r['repeat']}:t{i}",
                    "task": r["task"], "category": r["category"], "config": r.get("config", r["model"]),
                    "question": t.get("prompt", ""), "answer": t.get("text", ""),
                    "judge": int(bool(judge[0]["passed"])), "judge_reason": judge[0]["detail"],
                    "deterministic": int(all(c["passed"] for c in det)) if det else None,
                })
    return rows


def kappa(a: List[int], b: List[int]) -> Optional[float]:
    n = len(a)
    if n == 0:
        return None
    po = sum(x == y for x, y in zip(a, b)) / n
    pa, pb = sum(a) / n, sum(b) / n
    pe = pa * pb + (1 - pa) * (1 - pb)
    return None if pe == 1 else (po - pe) / (1 - pe)


def agreement(rows: List[Dict], ref: str) -> Dict:
    use = [r for r in rows if r.get(ref) is not None]
    a, b = [r["judge"] for r in use], [r[ref] for r in use]
    conf = Counter((j, x) for j, x in zip(a, b))
    by_cat = defaultdict(list)
    for r in use:
        by_cat[r["category"]].append(r["judge"] == r[ref])
    return {
        "n": len(use),
        "agreement": (sum(x == y for x, y in zip(a, b)) / len(use)) if use else None,
        "kappa": kappa(a, b),
        "confusion": {"judge1_ref1": conf[(1, 1)], "judge1_ref0": conf[(1, 0)], "judge0_ref1": conf[(0, 1)], "judge0_ref0": conf[(0, 0)]},
        "by_category": {c: round(sum(v) / len(v), 3) for c, v in sorted(by_cat.items())},
    }


def export_sample(rows: List[Dict], path: Path, share: float = 0.3, seed: int = 11) -> int:
    rng = random.Random(seed)
    disagree = [r for r in rows if r["deterministic"] is not None and r["judge"] != r["deterministic"]]
    rest = [r for r in rows if r not in disagree]
    sample = disagree + rng.sample(rest, k=min(len(rest), max(1, int(share * len(rest)))))
    rng.shuffle(sample)  # the labeller should not see verdict groups
    cols = ["run", "task", "question", "answer", "human_label"]
    with path.open("w", newline="", encoding="utf-8") as fh:
        w = csv.DictWriter(fh, fieldnames=cols, extrasaction="ignore")
        w.writeheader()
        for r in sample:
            w.writerow({**r, "human_label": ""})
    return len(sample)


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("results", nargs="+", type=Path)
    ap.add_argument("--export", type=Path, help="write a labelling sample to this CSV")
    ap.add_argument("--labels", type=Path, help="score the judge against a labelled CSV")
    args = ap.parse_args(argv)
    rows = pairs(args.results)
    print(json.dumps({"judge_vs_deterministic": agreement(rows, "deterministic")}, indent=2))
    if args.export:
        print(f"wrote {export_sample(rows, args.export)} rows to {args.export}")
    if args.labels:
        labels = {r["run"]: int(r["human_label"]) for r in csv.DictReader(args.labels.open(encoding="utf-8")) if r["human_label"].strip()}
        labelled = [{**r, "human": labels[r["run"]]} for r in rows if r["run"] in labels]
        print(json.dumps({"judge_vs_human": agreement(labelled, "human"),
                          "deterministic_vs_human": agreement([{**r, "judge": r["deterministic"]} for r in labelled
                                                               if r["deterministic"] is not None], "human")}, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
