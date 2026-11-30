"""Offline tests of the paper-evaluation pieces: variants, ground truth on public logs, judge plumbing."""

import duckdb
import pytest

from evaluation.assistant_eval import judge as judge_mod
from evaluation.assistant_eval import paper_tasks, paper_truth
from evaluation.assistant_eval.fixtures import PUBLIC_DATA
from evaluation.assistant_eval.judge import Judged, parse_verdict
from evaluation.assistant_eval.judge_validation import agreement, kappa
from evaluation.assistant_eval.runner import run
from evaluation.assistant_eval.scorers import Number, score_turn


@pytest.fixture(scope="module", autouse=True)
def django_ready(tmp_path_factory):
    from evaluation.assistant_eval import django_env

    django_env.setup(tmp_path_factory.mktemp("sandbox"))


@pytest.fixture(scope="module")
def public_facts(tmp_path_factory):
    out = {}
    for key, source in paper_truth.PUBLIC_LOGS.items():
        target = tmp_path_factory.mktemp("logs") / f"{key}.duckdb"
        paper_truth.convert(PUBLIC_DATA / source, target)
        conn = duckdb.connect(str(target), read_only=True)
        out[key] = paper_truth.facts(key, conn)
        conn.close()
    return out


def test_ground_truth_on_public_logs(public_facts):
    lg, om, p2p = public_facts["logistics"], public_facts["om"], public_facts["p2p"]
    assert lg["top2_lifecycle"] == ["Forklift", "Truck"]
    assert lg["containers_rescheduled_more_than_once"] == 0  # the trick question: the honest answer is zero
    assert lg["bottleneck"]["by_total"]["pair"] == ("Place in Stock", "Bring to Loading Bay")
    assert om["types"]["orders"] == 2000 and om["failed_top_employee"] == "Eduardo Goulart Rocha"
    assert om["failed_top_count"] > om["failed_second_count"] and om["oos_top_rate_pct"] > om["oos_second_rate_pct"]
    assert om["pay_mean_reminder_s"] > om["pay_mean_no_reminder_s"]
    assert p2p["delegated_requisitions"] == 122 and p2p["top_lifecycle_type"] == "purchase_order"
    # Unambiguous bottleneck for purchase orders: total and median agree.
    assert p2p["po_bottleneck"]["by_total"]["pair"] == p2p["po_bottleneck"]["by_median"]["pair"]


def test_prompt_variants_build_and_differ():
    from evaluation.assistant_eval.variants import PROMPTS, system_prompt, tool_names

    prompts = {p: system_prompt(p, "act") for p in PROMPTS}
    assert len(set(prompts.values())) == len(PROMPTS)
    assert "Domain knowledge" not in prompts["zero_shot"] and "Domain knowledge" in prompts["domain"]
    assert "Example 1" in prompts["one_shot"] and "Example 2" not in prompts["one_shot"]
    assert "Example 3" in prompts["few_shot"]
    assert "start_tour" in system_prompt("zero_shot", "teach")  # tour ids are needed in every teach prompt
    sql = tool_names("sql")
    assert {"query_event_log", "create_dashboard", "open_view"} <= sql and "get_directly_follows" not in sql
    assert tool_names("context") == frozenset() and tool_names("mcp") is None


class RecordingProvider:
    """Records what each configuration offers the model, then answers without tools."""

    name = "recording"
    seen = []

    def __init__(self, model):
        self.model = model

    def stream(self, system, messages, tools):
        RecordingProvider.seen.append({"system": system, "tools": sorted(t["name"] for t in tools)})
        content = [{"type": "text", "text": "About 22.2% of orders needed a reminder."}]
        yield {"type": "text", "text": content[0]["text"]}
        yield {"type": "message", "message": {"role": "assistant", "content": content, "provider": {"name": "recording"}},
               "stop_reason": "end_turn", "usage": {"input_tokens": 10, "output_tokens": 5}}


class FakeJudge:
    calls = 0
    cost_usd = 0.0

    def grade(self, question, required, forbidden, answer, context=""):
        FakeJudge.calls += 1
        return {"verdict": "correct" if "22.2" in answer else "incorrect", "reason": "fake"}


def test_configurations_change_prompt_and_tools(tmp_path):
    RecordingProvider.seen = []
    judge_mod.JUDGE = FakeJudge()
    try:
        task = [t for t in paper_tasks.PAPER_TASKS if t.id == "PO02_reminder_share"]
        res = run(tasks=task, models=["rec"], repeat=1, make_provider=RecordingProvider, budget_usd=5, concurrency=1,
                  out_dir=tmp_path / "out", sandbox=tmp_path / "sb", log=lambda m: None,
                  configs=[("rec", "zero_shot", "context"), ("rec", "few_shot", "sql"), ("rec", "production", "mcp")])
    finally:
        judge_mod.JUDGE = None
    by = {r["config"]: r for r in res}
    assert set(by) == {"rec | zero_shot | context", "rec | few_shot | sql", "rec"}
    ctx = next(s for s in RecordingProvider.seen if not s["tools"])
    assert "<log_summary>" in ctx["system"] and "Domain knowledge" not in ctx["system"]
    sql = next(s for s in RecordingProvider.seen if "query_event_log" in s["tools"] and "get_directly_follows" not in s["tools"])
    assert "Example 3" in sql["system"]
    assert any("get_directly_follows" in s["tools"] for s in RecordingProvider.seen)  # production mcp
    # The judge ran as a non-gating check next to the deterministic Number check, and both passed.
    checks = {c["check"]: c for c in by["rec"]["turns"][0]["score"]["checks"]}
    assert checks["Number"]["passed"] and checks["Judge"]["passed"] and checks["Judge"]["gating"] is False
    assert (tmp_path / "out" / "results.csv").read_text().splitlines()[0].startswith("task,category,model,prompt,harness")


def test_judge_is_skipped_without_a_judge_and_non_gating_checks_do_not_fail_runs():
    turn = {"text": "The answer is 5.", "prompt": "q", "pending": [], "client_actions": [], "tools": [], "notices": [], "errors": []}
    result = score_turn(turn, [Number(5, 0), Judged("five"), Number(7, 0, gating=False)], truth={})
    by = {c["check"]: c for c in result["checks"]}
    assert by["Judge"]["skipped"] and result["passed"]  # failing non-gating Number(7) and the skipped judge don't count


def test_verdict_parsing_and_agreement():
    assert parse_verdict('```json\n{"verdict": "Correct", "reason": "ok"}\n```')["verdict"] == "correct"
    assert parse_verdict("I think it is right")["verdict"] == "unparseable"
    assert kappa([1, 1, 0, 0], [1, 1, 0, 0]) == 1.0 and kappa([1, 0], [0, 1]) < 0
    rows = [{"judge": 1, "deterministic": 1, "category": "a"}, {"judge": 0, "deterministic": 1, "category": "a"},
            {"judge": 0, "deterministic": 0, "category": "b"}]
    a = agreement(rows, "deterministic")
    assert a["n"] == 3 and abs(a["agreement"] - 2 / 3) < 1e-9 and a["confusion"]["judge0_ref1"] == 1
