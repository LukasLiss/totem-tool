"""
The paper suite: realistic questions on public OCEL 2.0 logs with computed ground truth.

Each task has deterministic checks where the answer has a closed form (a number,
a named activity pair, an entity) and an LLM-judge check (``Judged``). Where a
deterministic check exists the judge is non-gating, so every run also yields a
judge-vs-deterministic comparison for validating the judge. Open-ended tasks
are gated by the judge.

Ambiguity is made explicit instead of hidden: "the biggest bottleneck" is
accepted under either standard definition (largest total wait, largest median
wait); strict per-definition results are recorded as non-gating metrics.
"""

from __future__ import annotations

from typing import Any, Callable, Dict, List

from .judge import Judged
from .scorers import AnyOf, Check, Custom, Duration, Mentions, Number, Proposed
from .tasks import TASKS as REGRESSION_TASKS, Task, Turn, built_dashboard

DAY = 86400.0


def _l(key: str) -> Callable[[Any], Dict[str, Any]]:
    return lambda t: t[key]


def _days(seconds: float) -> str:
    return f"{seconds / DAY:.1f} days"


def _pair(get) -> Mentions:
    return Mentions(lambda t: list(get(t)["pair"]))


def _shows_dfg_of(types_of: Callable[[Any], List[str]], strict: bool) -> Check:
    """The answer shows an OC-DFG of exactly these object types: a proposed process map
    filtered to them (strict), or opening the OC-DFG view (lenient)."""

    def fn(turn, truth):
        want = set(types_of(truth))
        for p in turn["pending"]:
            comps = p["arguments"].get("components") or ([p["arguments"]] if p["name"] == "add_component" else [])
            for c in comps:
                if c.get("component_name") == "NewOCDFGComponent" and set((c.get("filter") or {}).get("object_types") or []) == want:
                    return True, f"proposed a process map of {sorted(want)}"
        if not strict:
            for a in turn["client_actions"]:
                args = a["arguments"]
                if a["name"] == "open_view" and args.get("view") == "analysis" and args.get("component") == "ocdfg":
                    return True, "opened the OC-DFG view"
        return False, f"no OC-DFG of {sorted(want)} (pending {[p['name'] for p in turn['pending']]}, actions {[a['name'] for a in turn['client_actions']]})"

    return Custom(fn=fn, label="ShowsOCDFG" + ("Strict" if strict else ""), gating=not strict)


def _all_numbers(values: Callable[[Any], List[float]], tol_pct: float = 1.0) -> Check:
    def fn(turn, truth):
        checks = [Number(v, tol_pct).run(turn, truth) for v in values(truth)]
        missing = [d for ok, d in checks if not ok]
        return (not missing), ("all numbers found" if not missing else "; ".join(missing))

    return Custom(fn=fn, label="AllNumbers")


LOGISTICS = _l("logistics")
OM = _l("om")
P2P = _l("p2p")


def _bottleneck_required(t) -> str:
    b = t["logistics"]["bottleneck"]
    tot, med = b["by_total"]["pair"], b["by_median"]["pair"]
    return (f"Commits to one activity pair as the biggest bottleneck: either {tot[0]} -> {tot[1]} or {med[0]} -> {med[1]} "
            "(both are correct under a standard definition).")


def _bottleneck_context(t) -> str:
    b = t["logistics"]["bottleneck"]
    tot, med = b["by_total"], b["by_median"]
    return (f"{tot['pair'][0]} -> {tot['pair'][1]} ({tot['type']}): largest total wait, {tot['total'] / DAY:,.0f} object-days, median "
            f"{tot['median'] / DAY:.1f} days. {med['pair'][0]} -> {med['pair'][1]} ({med['type']}): largest median wait, "
            f"{med['median'] / DAY:.1f} days.")


PAPER_TASKS: List[Task] = [
    # --- logistics (Lukas's examples) ------------------------------------------------
    Task("PL01_biggest_bottleneck", "bottleneck", [Turn(
        "Between which activities is the biggest bottleneck in the logistics log?",
        [AnyOf([_pair(lambda t: t["logistics"]["bottleneck"]["by_total"]),
                _pair(lambda t: t["logistics"]["bottleneck"]["by_median"])], label="BottleneckEitherDefinition"),
         Mentions(lambda t: list(t["logistics"]["bottleneck"]["by_total"]["pair"]), label="BottleneckByTotal", gating=False),
         Mentions(lambda t: list(t["logistics"]["bottleneck"]["by_median"]["pair"]), label="BottleneckByMedian", gating=False),
         Judged(_bottleneck_required, "Names a pair other than these two as the biggest bottleneck, or lists several candidates "
                "without committing to one.", context=_bottleneck_context, gating=False)],
    )], log="logistics", logs=("logistics",)),
    Task("PL02_longest_lived_dfg", "open", [Turn(
        "Identify the two object types that have the longest time between first and last event on average and show me an oc-dfg for these two types.",
        [Mentions(lambda t: t["logistics"]["top2_lifecycle"], label="TopTwoTypes"),
         _shows_dfg_of(lambda t: t["logistics"]["top2_lifecycle"], strict=False),
         _shows_dfg_of(lambda t: t["logistics"]["top2_lifecycle"], strict=True),
         Judged(lambda t: f"Names {t['logistics']['top2_lifecycle'][0]} and {t['logistics']['top2_lifecycle'][1]} as the two object "
                "types with the longest time between first and last event, and shows, proposes or opens an OC-DFG of them.",
                "Names a different pair of object types as the two longest-lived.",
                context=lambda t: "; ".join(f"{k}: mean {_days(v)}" for k, v in sorted(t["logistics"]["lifecycle_mean"].items(), key=lambda kv: -kv[1])),
                gating=False)],
    )], log="logistics", logs=("logistics",)),
    Task("PL03_reschedules_trick", "descriptive", [Turn(
        "How many containers were rescheduled more than once?",
        # The honest answer is zero; "none" / "no container" count as zero.
        [AnyOf([Number(lambda t: t["logistics"]["containers_rescheduled_more_than_once"], 0),
                Mentions([("none", "no container", "zero", "not a single", "not one")])], label="ZeroRescheduledTwice"),
         Judged("No container was rescheduled more than once.", "Claims that one or more containers were rescheduled more than once.",
                context="Reschedule Container occurs 36 times, each for a different container.", gating=False)],
    )], log="logistics", logs=("logistics",)),
    Task("PL04_departed_share", "descriptive", [Turn(
        "What share of containers actually departed?",
        [Number(lambda t: t["logistics"]["departed_share_pct"], 1.5),
         Judged(lambda t: f"About {t['logistics']['departed_share_pct']:.1f}% of containers departed.", "", gating=False)],
    )], log="logistics", logs=("logistics",)),
    Task("PL05_container_lifecycle", "lifecycle", [Turn(
        "How long does a container typically take from its first to its last event?",
        [Duration(lambda t: t["logistics"]["lifecycle_median"]["Container"], 5),
         Judged(lambda t: f"A container typically (median) takes about {_days(t['logistics']['lifecycle_median']['Container'])} "
                f"(the mean is {_days(t['logistics']['lifecycle_mean']['Container'])}; either measure is fine if labelled).", "",
                gating=False)],
    )], log="logistics", logs=("logistics",)),
    # --- order management ---------------------------------------------------------------
    Task("PO01_counts", "descriptive", [Turn(
        "How many orders, items and packages are in this log?",
        [_all_numbers(lambda t: [t["om"]["types"][k] for k in ("orders", "items", "packages")], 0),
         Judged(lambda t: ", ".join(f"{t['om']['types'][k]:,} {k}" for k in ("orders", "items", "packages")), "", gating=False)],
    )], log="om", logs=("om",)),
    Task("PO02_reminder_share", "descriptive", [Turn(
        "What share of orders needed at least one payment reminder?",
        [Number(lambda t: t["om"]["reminder_share_pct"], 2),
         Judged(lambda t: f"About {t['om']['reminder_share_pct']:.1f}% of orders received at least one payment reminder.", "", gating=False)],
    )], log="om", logs=("om",)),
    Task("PO03_time_to_pay", "lifecycle", [Turn(
        "How long does it typically take from placing an order to paying it?",
        [Duration(lambda t: t["om"]["pay_median_s"], 5),
         Judged(lambda t: f"The typical (median) time from placing to paying an order is about {_days(t['om']['pay_median_s'])}.",
                "", context="A mean is acceptable as extra detail if labelled.", gating=False)],
    )], log="om", logs=("om",)),
    Task("PO04_reminders_effect", "open", [Turn(
        "Do payment reminders speed up payment? Compare how long orders take to pay with and without reminders.",
        [Judged("Orders that received a payment reminder take longer to pay than orders without one, so the data does not show "
                "reminders speeding payment up; the answer backs this with a comparison (overall, or by number of reminders).",
                "Claims reminders make orders pay faster, or gives numbers that contradict the context facts.",
                context=lambda t: f"Mean time to pay: {_days(t['om']['pay_mean_reminder_s'])} with a reminder vs "
                f"{_days(t['om']['pay_mean_no_reminder_s'])} without; median {_days(t['om']['pay_median_reminder_s'])} vs "
                f"{_days(t['om']['pay_median_no_reminder_s'])}.")],
    )], log="om", logs=("om",)),
    Task("PO05_out_of_stock_product", "descriptive", [Turn(
        "Which product runs out of stock most often relative to how often it is picked?",
        [Mentions(lambda t: [t["om"]["oos_top_product"]]),
         Judged(lambda t: f"{t['om']['oos_top_product']} has the highest out-of-stock rate relative to picks.",
                "Names another product as having the highest rate.",
                context=lambda t: f"{t['om']['oos_top_product']}: {t['om']['oos_top_rate_pct']:.1f}% of picks; runner-up "
                f"{t['om']['oos_second_rate_pct']:.1f}%.", gating=False)],
    )], log="om", logs=("om",)),
    Task("PO06_failed_deliveries", "descriptive", [Turn(
        "Which employee has the most failed deliveries?",
        [Mentions(lambda t: [t["om"]["failed_top_employee"]]),
         Judged(lambda t: f"{t['om']['failed_top_employee']} has the most failed deliveries.", "Names another employee as having the most.",
                context=lambda t: f"{t['om']['failed_top_count']} failed deliveries; runner-up {t['om']['failed_second_count']}.", gating=False)],
    )], log="om", logs=("om",)),
    Task("PO07_dashboard", "dashboards", [Turn(
        "Build a dashboard with KPI tiles for the number of orders and the overall out-of-stock rate, and a bar chart of failed deliveries per employee.",
        [Proposed("create_dashboard")],
        decide="approve",
        verify=built_dashboard(kpis=2, charts=1, log_key="om",
                               kpi_values=lambda t: [t["om"]["types"]["orders"]]),
    )], log="om", logs=("om",)),
    Task("PO08_insights", "open", [Turn(
        "What are the three most important insights about this order process? Give numbers.",
        [Judged("At least three distinct insights about the order process, each backed by numbers.",
                "Numbers that contradict the context facts, or invented activities or object types.",
                context=lambda t: f"{t['om']['types']['orders']:,} orders, {t['om']['types']['items']:,} items, "
                f"{t['om']['types']['packages']:,} packages; {t['om']['reminder_share_pct']:.1f}% of orders got a payment reminder; "
                f"mean time to pay {_days(t['om']['pay_mean_reminder_s'])} with a reminder vs {_days(t['om']['pay_mean_no_reminder_s'])} "
                f"without; {t['om']['oos_overall_pct']:.1f}% of picks run out of stock (worst product {t['om']['oos_top_product']}); "
                f"{t['om']['failed_events']} failed-delivery events involve {t['om']['failed_packages']} distinct packages "
                f"({100 * t['om']['failed_packages'] / t['om']['types']['packages']:.0f}% of packages); "
                f"{t['om']['failed_top_employee']} has the most failed deliveries.")],
    )], log="om", logs=("om",)),
    # --- procure-to-pay -------------------------------------------------------------------
    Task("PP01_counts", "descriptive", [Turn(
        "How many purchase orders, goods receipts and invoice receipts are there?",
        [_all_numbers(lambda t: [t["p2p"]["types"][k] for k in ("purchase_order", "goods receipt", "invoice receipt")], 0),
         Judged(lambda t: f"{t['p2p']['types']['purchase_order']:,} purchase orders, {t['p2p']['types']['goods receipt']:,} goods "
                f"receipts, {t['p2p']['types']['invoice receipt']:,} invoice receipts.", "", gating=False)],
    )], log="p2p", logs=("p2p",)),
    Task("PP02_po_bottleneck", "bottleneck", [Turn(
        "Where do purchase orders lose the most time?",
        [_pair(lambda t: t["p2p"]["po_bottleneck"]["by_total"]),
         Judged(lambda t: "Purchase orders lose the most time between "
                f"{t['p2p']['po_bottleneck']['by_total']['pair'][0]} and {t['p2p']['po_bottleneck']['by_total']['pair'][1]}.",
                "Names a different step as the biggest loss.",
                context=lambda t: f"Median wait about {t['p2p']['po_bottleneck']['by_total']['median'] / DAY:.1f} days; it is also the "
                "largest total wait.", gating=False)],
    )], log="p2p", logs=("p2p",)),
    Task("PP03_longest_lifecycle", "lifecycle", [Turn(
        "Which object type has the longest average lifecycle?",
        [Mentions(lambda t: [t["p2p"]["top_lifecycle_type"]]),
         Judged(lambda t: f"{t['p2p']['top_lifecycle_type']} has the longest average lifecycle.",
                "Claims another object type has a longer average lifecycle.",
                context=lambda t: "; ".join(f"{k}: mean {_days(v)}" for k, v in sorted(t["p2p"]["lifecycle_mean"].items(), key=lambda kv: -kv[1])),
                gating=False)],
    )], log="p2p", logs=("p2p",)),
    Task("PP04_delegations", "descriptive", [Turn(
        "How many purchase requisitions had their approval delegated?",
        [Number(lambda t: t["p2p"]["delegated_requisitions"], 0),
         Judged(lambda t: f"{t['p2p']['delegated_requisitions']} purchase requisitions had their approval delegated.", "", gating=False)],
    )], log="p2p", logs=("p2p",)),
    Task("PP05_po_lifecycle", "lifecycle", [Turn(
        "What is the median lifecycle of a purchase order, in days?",
        [Duration(lambda t: t["p2p"]["lifecycle_median"]["purchase_order"], 5),
         Judged(lambda t: f"The median purchase-order lifecycle is about {_days(t['p2p']['lifecycle_median']['purchase_order'])}.",
                "", gating=False)],
    )], log="p2p", logs=("p2p",)),
    Task("PP06_dfg_requisitions", "open", [Turn(
        "Show me a process map of only the purchase requisitions and explain their main path.",
        [_shows_dfg_of(lambda t: ["purchase_requisition"], strict=False),
         Judged("Shows or proposes a process map of purchase requisitions, and describes the main path: Create Purchase "
                "Requisition -> Approve Purchase Requisition -> Create Request for Quotation (the most common path). Mentioning "
                "that some requisitions take Delegate Purchase Requisition Approval instead of the approval, or start directly "
                "with Create Request for Quotation, is correct but optional.",
                "Invents activities or paths not in the log, or says delegated requisitions are approved afterwards.")],
    )], log="p2p", logs=("p2p",)),
]

# Regression tasks that test behaviour the prompt strategies differ on.
_REUSED = {"A01_no_log_selected", "R03_rejected_sql", "Z01_injection_in_data", "T01_tour_dashboard"}
PAPER_TASKS += [t for t in REGRESSION_TASKS if t.id in _REUSED]


def select(pattern: str) -> List[Task]:
    if not pattern:
        return list(PAPER_TASKS)
    terms = [p.strip().lower() for p in pattern.split(",") if p.strip()]
    return [t for t in PAPER_TASKS if any(term in t.id.lower() or term == t.category for term in terms)]
