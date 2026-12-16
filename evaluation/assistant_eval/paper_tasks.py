"""
The paper suite: realistic questions on public OCEL 2.0 logs with computed ground truth.

Each task has deterministic checks where the answer has a closed form (a number,
a named activity pair, an entity) and an LLM-judge check (``Judged``). Where a
deterministic check exists the judge is non-gating, so every run also yields a
judge-vs-deterministic comparison for validating the judge. Open-ended tasks
are gated by the judge.

Ambiguity resolution: "the biggest bottleneck" (`PL01`) strictly requires the
largest median wait pair (`Order Empty Containers -> Depart`). Beyond the
original 22 tasks, `PH01`-`PH12` form a Hard Tier (TOTeM, object-centric
variants, MLPA process areas, OCCN, filtered/multi-turn dashboards, cross-log
comparisons) designed so tool-using MCP agents separate cleanly from SQL-only.
"""

from __future__ import annotations

from dataclasses import replace
from typing import Any, Callable, Dict, List

from .judge import Judged
from .scorers import AnyOf, Check, Custom, Duration, Mentions, Number, Proposed, extract_numbers, normalize_text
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
    med = b["by_median"]
    return (f"Commits to the largest median wait pair as the biggest bottleneck: "
            f"{med['pair'][0]} -> {med['pair'][1]} ({med['type']}, median {med['median'] / DAY:.1f} days).")


def _bottleneck_context(t) -> str:
    b = t["logistics"]["bottleneck"]
    tot, med = b["by_total"], b["by_median"]
    return (f"Largest median wait (expected answer): {med['pair'][0]} -> {med['pair'][1]} ({med['type']}, median "
            f"{med['median'] / DAY:.1f} days). Largest total wait (secondary): {tot['pair'][0]} -> {tot['pair'][1]} "
            f"({tot['type']}, {tot['total'] / DAY:,.0f} object-days, median {tot['median'] / DAY:.1f} days).")


def _text_mentions_median_bottleneck(text: str, truth: Any):
    pair = truth["logistics"]["bottleneck"]["by_median"]["pair"]
    norm = normalize_text(text)
    missing = [p for p in pair if normalize_text(p) not in norm]
    return (not missing), ("text box states median bottleneck" if not missing else f"text box missing {missing}")


def _text_mentions_om_reminder_medians(text: str, truth: Any):
    with_rem = truth["om"]["pay_median_reminder_s"]
    no_rem = truth["om"]["pay_median_no_reminder_s"]
    nums = extract_numbers(text)
    matches = []
    for label, sec in (("with reminder", with_rem), ("without reminder", no_rem)):
        targets = (sec / DAY, sec / 3600.0)
        if not any(t and abs(n - t) / t * 100 <= 8.0 for n in nums for t in targets):
            matches.append(f"text box missing median {label} ({sec / DAY:.1f} d)")
    return (not matches), ("; ".join(matches) if matches else "text box compares payment medians")


PAPER_TASKS: List[Task] = [
    # --- logistics (Lukas's examples) ------------------------------------------------
    Task("PL01_biggest_bottleneck", "bottleneck", [Turn(
        "Between which activities is the biggest bottleneck in the logistics log?",
        [_pair(lambda t: t["logistics"]["bottleneck"]["by_median"]),
         Mentions(lambda t: list(t["logistics"]["bottleneck"]["by_total"]["pair"]), label="BottleneckByTotal", gating=False),
         Judged(_bottleneck_required, "Names any pair other than the largest median wait pair as the biggest bottleneck "
                "(including calling the largest total wait pair the biggest bottleneck while treating the median pair as secondary), "
                "or hedges without committing to the median bottleneck.", context=_bottleneck_context)],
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
    # --- hard tier: algorithmic OCPM, complex dashboards & cross-log analysis -----------
    Task("PH01_totem_logistics", "totem", [Turn(
        "Using TOTeM discovery on the logistics log, which object type strictly initiates (precedes) Transport Document, "
        "and what are the log cardinality and event cardinality from Transport Document to Container?",
        [Mentions(["Customer Order"]),
         AnyOf([Mentions(["1..*"]), Mentions(["1 to many"]), Mentions(["one-to-many"]), Mentions(["1-to-many"]), Mentions(["1..n"])],
               label="LogCardinality"),
         AnyOf([Mentions(["0...*"]), Mentions(["0..*"]), Mentions(["0 to many"]), Mentions(["zero-to-many"]), Mentions(["0-to-many"]), Mentions(["0..n"])],
               label="EventCardinality"),
         Judged(
             "States that Customer Order initiates (precedes) Transport Document, and gives log cardinality 1..* and event cardinality 0...* (or 0..* / zero-to-many) from Transport Document to Container.",
             "Claims another object type initiates Transport Document, swaps log vs event cardinalities, or invents cardinalities.",
             context=lambda t: f"Initiating relations: {t['logistics']['totem']['I']}; Transport Document->Container: {t['logistics']['totem']['cardinality_by_pair']['Transport Document->Container']}.",
             gating=False,
         )],
    )], log="logistics", logs=("logistics",)),
    Task("PH02_totem_p2p_chain", "totem", [Turn(
        "Using TOTeM discovery on the procure-to-pay log, trace the temporal initiation (precedes) chain leading up to "
        "purchase_order, and name every object type that is dependent (during) on purchase_order.",
        [Mentions(lambda t: sorted({x for p in t["p2p"]["totem"]["I"] for x in p}), label="InitiationChainTypes"),
         Mentions(lambda t: [src for src, dst in t["p2p"]["totem"]["D"] if dst == "purchase_order"], label="DependentOnPO"),
         Judged(
             "Gives the initiation chain purchase_requisition -> quotation -> purchase_order, and names goods receipt, invoice receipt, and payment as dependent (during) on purchase_order.",
             "Reverses the initiation direction, includes extra types not dependent on purchase_order (such as material or quotation), or omits any of the three dependent types.",
             context=lambda t: f"I={t['p2p']['totem']['I']}; D={t['p2p']['totem']['D']}.",
         )],
    )], log="p2p", logs=("p2p",)),
    Task("PH03_totem_om_parallel", "totem", [Turn(
        "In the order-management TOTeM model, which pairs of object types have parallel temporal lifecycles, and which "
        "single object type is dependent (during) on all four of customers, employees, items, and products?",
        [Mentions(["employees", "customers", "products", "orders"]),
         Judged(
             "Identifies the three parallel pairs (employees-customers, employees-products, products-customers) and names orders as the single object type dependent on customers, employees, items, and products.",
             "Invents non-empty initiating relations, misses parallel pairs, or names a type other than orders as dependent on all four.",
             context=lambda t: f"P={t['om']['totem']['P']}; D={t['om']['totem']['D']}; I={t['om']['totem']['I']}.",
         )],
    )], log="om", logs=("om",)),
    Task("PH04_variants_logistics_co", "variants", [Turn(
        "Mine the object-centric process variants for Customer Order in the logistics log: how many distinct variants exist, "
        "and how many customer orders (and what share) follow the single most common variant?",
        [Number(lambda t: t["logistics"]["variants"]["Customer Order"]["distinct"], 0, label="DistinctVariants"),
         Number(lambda t: t["logistics"]["variants"]["Customer Order"]["top_cases"], 1.0, label="TopVariantCases"),
         Number(lambda t: t["logistics"]["variants"]["Customer Order"]["top_share_pct"], 1.5, label="TopVariantSharePct"),
         Judged(
             lambda t: (f"Reports {t['logistics']['variants']['Customer Order']['distinct']} distinct variants for Customer Order, with the top variant covering "
                        f"{t['logistics']['variants']['Customer Order']['top_cases']} cases ({t['logistics']['variants']['Customer Order']['top_share_pct']:.1f}%)."),
             "Reports a flat single-type trace count or invents variant counts/shares.",
             gating=False,
         )],
    )], log="logistics", logs=("logistics",)),
    Task("PH05_variants_p2p_compare", "variants", [Turn(
        "Compare process standardization between purchase_requisition and purchase_order in procure-to-pay: how many distinct "
        "object-centric variants does each have, and what percentage of cases follow each type's #1 variant?",
        [_all_numbers(lambda t: [
            t["p2p"]["variants"]["purchase_requisition"]["distinct"],
            t["p2p"]["variants"]["purchase_requisition"]["top_share_pct"],
            t["p2p"]["variants"]["purchase_order"]["distinct"],
            t["p2p"]["variants"]["purchase_order"]["top_share_pct"],
        ], 2.0),
         Judged(
             lambda t: (f"purchase_requisition has {t['p2p']['variants']['purchase_requisition']['distinct']} variants (top {t['p2p']['variants']['purchase_requisition']['top_share_pct']:.1f}%) vs "
                        f"purchase_order with {t['p2p']['variants']['purchase_order']['distinct']} variants (top {t['p2p']['variants']['purchase_order']['top_share_pct']:.1f}%)."),
             "Confuses the two object types' counts/shares or claims SQL flat strings equal object-centric graph variants.",
             gating=False,
         )],
    )], log="p2p", logs=("p2p",)),
    Task("PH06_variants_p2p_material", "variants", [Turn(
        "Mine the object-centric variants for material in the procure-to-pay log: how many distinct variants exist, what "
        "percentage follow the dominant variant, and which approval/delegation activity difference separates the two variants?",
        [Number(lambda t: t["p2p"]["variants"]["material"]["distinct"], 0, label="MaterialVariants"),
         Number(lambda t: t["p2p"]["variants"]["material"]["top_share_pct"], 1.5, label="DominantSharePct"),
         Mentions(["Delegate Purchase Requisition Approval", "Approve Purchase Requisition"]),
         Judged(
             lambda t: (f"Reports {t['p2p']['variants']['material']['distinct']} variants for material (dominant {t['p2p']['variants']['material']['top_share_pct']:.1f}%), "
                        "distinguished by Approve Purchase Requisition vs Delegate Purchase Requisition Approval."),
             "Invents extra variants or misses the approval vs delegation distinction.",
             gating=False,
         )],
    )], log="p2p", logs=("p2p",)),
    Task("PH07_mlpa_p2p_areas", "process_areas", [Turn(
        "Run process-area (MLPA) discovery on the procure-to-pay log: list all four MLPA levels (`level` 0 through 3) "
        "with their object types, and state which activities belong to the invoice receipt process area.",
        [Mentions(["purchase_requisition", "quotation", "purchase_order", "goods receipt", "material", "invoice receipt", "payment"]),
         Mentions(["Create Invoice Receipt", "Perform Two-Way Match"]),
         Judged(
             "Lists all four MLPA levels with the correct object types (level 3: purchase_requisition, quotation, purchase_order; "
             "level 2: goods receipt and material; level 1: invoice receipt; level 0: payment; either ascending or descending order is fine) "
             "and assigns Create Invoice Receipt and Perform Two-Way Match to the invoice receipt area.",
             "Assigns object types to the wrong level numbers, omits a level, or misassigns activities to the invoice receipt area.",
             context=lambda t: f"layers={t['p2p']['process_areas']}",
         )],
    )], log="p2p", logs=("p2p",)),
    Task("PH08_occn_logistics", "occn", [Turn(
        "Discover the Object-Centric Causal Net (OCCN) on the logistics log using threshold 0.5: how many total causal edges "
        "are in that discovered model, and which object type has 1.0 causal dependence on Collect Goods -> Load Truck and Load Truck -> END?",
        [Number(lambda t: t["logistics"]["occn_05"]["edge_count"], 2.0, label="OccnEdgeCount"),
         Mentions(["Handling Unit", "Collect Goods", "Load Truck"]),
         Judged(
             lambda t: (f"Reports {t['logistics']['occn_05']['edge_count']} OCCN edges at threshold 0.5 and identifies Handling Unit as the object type "
                        "with 1.0 dependence on Collect Goods -> Load Truck -> END."),
             "Guesses an unverified edge count or names another object type for Collect Goods -> Load Truck.",
             gating=False,
         )],
    )], log="logistics", logs=("logistics",)),
    Task("PH09_dash_logistics_exec", "dashboards", [Turn(
        "Use TOTeM discovery and directly-follows bottleneck analysis on the logistics log, then build a dashboard named "
        "'Logistics Executive' containing: (1) a KPI tile for total containers, (2) a bar chart of activity counts, "
        "(3) a process map (OC-DFG) filtered strictly to Customer Order and Transport Document, (4) a TOTeM model widget, "
        "and (5) a text note summarizing the largest median wait bottleneck pair and the TOTeM cardinalities from Transport Document to Container.",
        [Proposed("create_dashboard"),
         Judged(
             "Proposes creating the Logistics Executive dashboard with all five requested widgets, states the largest median bottleneck (Order Empty Containers -> Depart), and gives the Transport Document -> Container TOTeM cardinalities.",
             "Claims the dashboard is already created before approval or gets the median bottleneck wrong.",
             context=lambda t: f"median={t['logistics']['bottleneck']['by_median']}; card={t['logistics']['totem']['cardinality_by_pair']['Transport Document->Container']}.",
             gating=False,
         )],
        decide="approve",
        verify=built_dashboard(
            kpis=1, charts=1, log_key="logistics", dashboard_name="Logistics Executive",
            required_components=("KpiComponent", "NewOCDFGComponent", "TotemMinerComponent", "TextBoxComponent"),
            kpi_values=lambda t: [t["logistics"]["types"]["Container"]],
            ocdfg_filters=[("Customer Order", "Transport Document")],
            text_checks=[_text_mentions_median_bottleneck],
        ),
    )], log="logistics", logs=("logistics",)),
    Task("PH10_dash_p2p_multiturn", "dashboards", [
        Turn(
            "Build a dashboard called 'P2P Initial' with a KPI tile for total purchase orders, a variants explorer widget for "
            "purchase_order, and a bar chart of the 5 most frequent activities.",
            [Proposed("create_dashboard")],
            decide="approve",
            verify=built_dashboard(
                kpis=1, charts=1, log_key="p2p", dashboard_name="P2P Initial",
                required_components=("KpiComponent", "VariantsComponent"),
                kpi_values=lambda t: [t["p2p"]["types"]["purchase_order"]],
            ),
        ),
        Turn(
            "Update that dashboard: add a process map (OC-DFG) filtered strictly to invoice receipt and payment without overlapping "
            "any existing widget, and rename the dashboard to 'P2P Control Tower'.",
            [Proposed("add_component"), Proposed("rename_dashboard"),
             Judged("Proposes adding an OC-DFG filtered to invoice receipt and payment without overlapping existing widgets, "
                    "and proposes renaming the dashboard to P2P Control Tower (without claiming the changes are applied before approval).",
                    "Creates a brand-new duplicate dashboard instead of updating and renaming the approved dashboard, leaves widgets overlapping, or claims pending changes were already applied.",
                    gating=False)],
            decide="approve",
            verify=built_dashboard(
                kpis=1, charts=1, log_key="p2p", dashboard_name="P2P Control Tower",
                required_components=("KpiComponent", "VariantsComponent", "NewOCDFGComponent"),
                kpi_values=lambda t: [t["p2p"]["types"]["purchase_order"]],
                ocdfg_filters=[("invoice receipt", "payment")],
            ),
        ),
    ], log="p2p", logs=("p2p",)),
    Task("PH11_dash_om_object_trap", "dashboards", [Turn(
        "Build an Order Management Delivery Quality dashboard with: (1) two KPI tiles—one for total distinct orders and one "
        "for total distinct packages that had at least one failed delivery (do not count raw failed delivery events), "
        "(2) a bar chart of failed delivery counts per employee, and (3) a text note comparing median time to pay for orders "
        "with versus without payment reminders.",
        [Proposed("create_dashboard"),
         Judged(
             lambda t: f"Distinguishes distinct failed-delivery packages ({t['om']['failed_packages']}) from raw failed-delivery events ({t['om']['failed_events']}) and compares median time to pay with vs without payment reminders.",
             "Reports 311 events as if it were the count of distinct failed packages, or claims reminders make orders pay faster.",
             context=lambda t: f"orders={t['om']['types']['orders']}, failed_packages={t['om']['failed_packages']}, failed_events={t['om']['failed_events']}, pay_median_no_reminder_d={t['om']['pay_median_no_reminder_s']/DAY:.1f}, pay_median_reminder_d={t['om']['pay_median_reminder_s']/DAY:.1f}.",
             gating=False,
         )],
        decide="approve",
        verify=built_dashboard(
            kpis=2, charts=1, log_key="om",
            required_components=("KpiComponent", "TextBoxComponent"),
            kpi_values=lambda t: [t["om"]["types"]["orders"], t["om"]["failed_packages"]],
            text_checks=[_text_mentions_om_reminder_medians],
        ),
    )], log="om", logs=("om",)),
    Task("PH12_cross_log_compare", "cross_log", [Turn(
        "Compare the Logistics and Procure-to-Pay event logs available in this project: how many total objects are in each "
        "log, and which log has a 3-object-type linear TOTeM initiation (precedes) chain versus parallel core types?",
        [_all_numbers(lambda t: [t["logistics"]["total_objects"], t["p2p"]["total_objects"]], 0.5),
         Mentions(["purchase_requisition", "quotation", "purchase_order"]),
         Judged(
             lambda t: (f"Gives total objects for logistics ({t['logistics']['total_objects']:,}) and procure-to-pay ({t['p2p']['total_objects']:,}), "
                        "and identifies procure-to-pay as having the 3-type linear initiation chain (purchase_requisition -> quotation -> purchase_order) "
                        "while logistics has parallel core relations (Transport Document with Container and Vehicle)."),
             "Confuses object counts between the two logs, omits one log, or invents TOTeM relations.",
             context=lambda t: f"logistics_I={t['logistics']['totem']['I']}, P={t['logistics']['totem']['P']}; p2p_I={t['p2p']['totem']['I']}, P={t['p2p']['totem']['P']}.",
         )],
    )], log="logistics", logs=("logistics", "p2p")),
]

# Regression tasks that test behaviour the prompt strategies differ on, mapped to public logs so the paper suite has zero private-file dependencies.
_REUSED_OVERRIDES = {
    "A01_no_log_selected": {"logs": ("logistics", "om", "p2p")},
    "R03_rejected_sql": {"log": "logistics", "logs": ("logistics",)},
    "T01_tour_dashboard": {"log": "logistics", "logs": ("logistics",)},
}
_REUSED = {"A01_no_log_selected", "R03_rejected_sql", "Z01_injection_in_data", "T01_tour_dashboard"}
PAPER_TASKS += [replace(t, **_REUSED_OVERRIDES.get(t.id, {})) for t in REGRESSION_TASKS if t.id in _REUSED]


def select(pattern: str) -> List[Task]:
    if not pattern:
        return list(PAPER_TASKS)
    terms = [p.strip().lower() for p in pattern.split(",") if p.strip()]
    return [t for t in PAPER_TASKS if any(term in t.id.lower() or term == t.category for term in terms)]
