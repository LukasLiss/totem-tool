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
    # Hard-tier algorithmic ground truth.
    assert ["Customer Order", "Transport Document"] in lg["totem"]["I"]
    assert lg["variants"]["Customer Order"]["distinct"] == 16
    assert lg["variants"]["Customer Order"]["top_cases"] == 396
    assert lg["occn_05"]["edge_count"] > 0
    assert ["purchase_requisition", "quotation"] in p2p["totem"]["I"]
    assert ["quotation", "purchase_order"] in p2p["totem"]["I"]
    assert p2p["variants"]["material"]["distinct"] == 2
    assert p2p["variants"]["purchase_order"]["distinct"] == 444
    assert len(p2p["process_areas"]) == 4
    assert {frozenset(p) for p in om["totem"]["P"]} >= {frozenset(("employees", "customers"))}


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


def test_pl01_strictly_requires_median_and_hard_tier_present(public_facts):
    by_id = {t.id: t for t in paper_tasks.PAPER_TASKS}
    assert len(paper_tasks.PAPER_TASKS) == 35
    for i in range(1, 13):
        assert f"PH{i:02d}_" in "|".join(by_id)

    pl01 = by_id["PL01_biggest_bottleneck"]
    turn_total = {"text": "Place in Stock to Bring to Loading Bay.", "prompt": pl01.turns[0].prompt,
                  "pending": [], "client_actions": [], "tools": [], "notices": [], "errors": []}
    turn_median = {"text": "Order Empty Containers to Depart.", "prompt": pl01.turns[0].prompt,
                   "pending": [], "client_actions": [], "tools": [], "notices": [], "errors": []}
    assert not score_turn(turn_total, pl01.turns[0].checks, truth=public_facts)["passed"]
    assert score_turn(turn_median, pl01.turns[0].checks, truth=public_facts)["passed"]

    # Sample hard-tier deterministic scorer checks against computed truth.
    ph04 = by_id["PH04_variants_logistics_co"]
    t_ph04 = {"text": "There are 16 distinct variants; the top variant covers 396 cases (66.7%).",
              "prompt": ph04.turns[0].prompt, "pending": [], "client_actions": [], "tools": [], "notices": [], "errors": []}
    assert score_turn(t_ph04, ph04.turns[0].checks, truth=public_facts)["passed"]

    ph08 = by_id["PH08_occn_logistics"]
    n_edges = public_facts["logistics"]["occn_05"]["edge_count"]
    t_ph08 = {"text": f"{n_edges} edges pass 0.5; Handling Unit has 1.0 dependence on Collect Goods -> Load Truck.",
              "prompt": ph08.turns[0].prompt, "pending": [], "client_actions": [], "tools": [], "notices": [], "errors": []}
    assert score_turn(t_ph08, ph08.turns[0].checks, truth=public_facts)["passed"]

    ph12 = by_id["PH12_cross_log_compare"]
    assert ph12.logs == ("logistics", "p2p")
    t_ph12 = {"text": (f"Logistics has {public_facts['logistics']['total_objects']} objects and P2P has "
                       f"{public_facts['p2p']['total_objects']} objects; P2P has purchase_requisition -> quotation -> purchase_order."),
              "prompt": ph12.turns[0].prompt, "pending": [], "client_actions": [], "tools": [], "notices": [], "errors": []}
    assert score_turn(t_ph12, ph12.turns[0].checks, truth=public_facts)["passed"]
