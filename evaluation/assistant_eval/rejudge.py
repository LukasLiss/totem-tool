"""
Re-score the LLM-judge checks of recorded runs with the current rubric.

The models under test are not called again: only the judge, on the recorded
answers. Use it after changing a rubric (and say so in the paper), or to judge
the same answers with a second judge model for an inter-judge comparison.

    python -m evaluation.assistant_eval.rejudge results/pilot-A-prompts \
        --judge-provider openai --judge-model gpt-6.2-sol --judge-key-env OPENAI_API_KEY --budget-usd 2

Writes ``<run>-rejudged/`` with results.jsonl, summary.md and results.csv.
"""

from __future__ import annotations

import argparse
import json
import os
import tempfile
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("runs", nargs="+", type=Path, help="run folders containing results.jsonl")
    ap.add_argument("--judge-provider", default="anthropic")
    ap.add_argument("--judge-model", required=True)
    ap.add_argument("--judge-key-env", default="ANTHROPIC_API_KEY")
    ap.add_argument("--budget-usd", type=float, required=True)
    ap.add_argument("--concurrency", type=int, default=8)
    args = ap.parse_args(argv)
    key = os.environ.get(args.judge_key_env, "")
    if not key:
        raise SystemExit(f"Set {args.judge_key_env}.")

    from . import django_env, judge
    from .runner import FALLBACK_PRICE, PRICES

    django_env.setup(Path(tempfile.mkdtemp(prefix="assistant-rejudge-")))
    from . import fixtures, ground_truth
    from .paper_tasks import PAPER_TASKS
    from .report import write_report

    truth = ground_truth.compute(fixtures.prepare_media(django_env.media_root()))
    judge.JUDGE = judge.Judge(args.judge_provider, args.judge_model, key, price=PRICES.get(args.judge_model, FALLBACK_PRICE))
    tasks = {t.id: t for t in PAPER_TASKS}

    def rescore(r):
        task = tasks.get(r["task"])
        if task is None or r.get("skipped") or judge.JUDGE.cost_usd >= args.budget_usd:
            return r
        for i, t in enumerate(r["turns"]):
            judged = [c for c in task.turns[i].checks if isinstance(c, judge.Judged)]
            if not judged:
                continue
            t.pop("judgements", None)
            old = {c["check"]: c for c in t["score"]["checks"]}
            for check in judged:
                try:
                    ok, detail = check.run(t, truth)
                except Exception as exc:
                    ok, detail = False, f"check crashed: {type(exc).__name__}: {exc}"
                old[check.name()] = {"check": check.name(), "passed": bool(ok), "detail": detail, "gating": check.gating,
                                     "rubric": judge.RUBRIC_VERSION}
            t["score"]["checks"] = list(old.values())
            t["score"]["passed"] = all(c["passed"] for c in t["score"]["checks"] if c.get("gating", True) and not c.get("skipped"))
        r["passed"] = bool(r["turns"]) and "crash" not in r and all(t["score"]["passed"] and t["transcript_valid"] for t in r["turns"])
        r["judge_model"] = args.judge_model
        return r

    for run in args.runs:
        results = [json.loads(line) for line in (run / "results.jsonl").read_text(encoding="utf-8").splitlines()]
        with ThreadPoolExecutor(max_workers=args.concurrency) as pool:
            rescored = list(pool.map(rescore, results))
        out = run.parent / f"{run.name}-rejudged"
        out.mkdir(exist_ok=True)
        (out / "results.jsonl").write_text("\n".join(json.dumps(r, default=str) for r in rescored) + "\n", encoding="utf-8")
        write_report(rescored, out, truth_note=f"re-judged with {args.judge_model}, rubric v{judge.RUBRIC_VERSION}")
        print(f"{run.name}: {sum(r['passed'] for r in rescored)}/{len(rescored)} passed after re-judging -> {out}")
    print(f"Judge: {judge.JUDGE.calls} calls, ${judge.JUDGE.cost_usd:.2f}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
