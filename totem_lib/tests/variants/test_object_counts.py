"""Variants tell apart how many objects of a type an execution has, not only which types."""

import json

import pytest

from totem_lib.ocel.importer import import_ocel
from totem_lib.ocel.importer_db import import_ocel_db
from totem_lib.variants import find_variants
from totem_lib.variants.ocvariants import find_variants as find_variants_polars
from totem_lib.variants.ocvariants import find_variants_naive

ISOS = ["db_signature", "trace", "signature", "wl", "wl+vf2", "exact"]


@pytest.fixture
def log_path(tmp_path):
    """
    Orders o1, o2 with one item, o3 with three items, all place -> ship.
    o4 and o5 only differ in the vouchers of their first event; vouchers occur in
    a single event, so they never show up on an edge.
    """
    items = {"o1": 1, "o2": 1, "o3": 3, "o4": 1, "o5": 1}
    vouchers = {"o4": 1, "o5": 2}
    objects, events = [], []
    for day, (order, n) in enumerate(items.items(), start=1):
        on_both = [order] + [f"{order}_i{k}" for k in range(n)]
        only_first = [f"{order}_v{k}" for k in range(vouchers.get(order, 0))]
        objects += [{"id": order, "type": "order", "attributes": []}]
        objects += [{"id": i, "type": "item", "attributes": []} for i in on_both[1:]]
        objects += [{"id": v, "type": "voucher", "attributes": []} for v in only_first]
        for hour, (activity, ids) in enumerate(
                [("place", on_both + only_first), ("ship", on_both)]):
            events.append({
                "id": f"{order}_{activity}", "type": activity,
                "time": f"2026-01-{day:02d}T{hour + 8:02d}:00:00Z", "attributes": [],
                "relationships": [{"objectId": i, "qualifier": ""} for i in ids],
            })
    path = tmp_path / "log.json"
    path.write_text(json.dumps({
        "objectTypes": [{"name": t, "attributes": []} for t in ("order", "item", "voucher")],
        "eventTypes": [{"name": a, "attributes": []} for a in ("place", "ship")],
        "objects": objects, "events": events,
    }))
    return str(path)


def _groups(variants):
    """The orders of every variant, read from the event ids."""
    return sorted(sorted({e.split("_")[0] for run in v.executions for e in run}) for v in variants)


EXPECTED = [["o1", "o2"], ["o3"], ["o4"], ["o5"]]


@pytest.mark.parametrize("iso", ISOS)
@pytest.mark.parametrize("extraction", ["connected", "leading_1hop"])
def test_every_strategy_tells_object_counts_apart(log_path, iso, extraction):
    db = import_ocel_db(log_path)
    leading = "order" if extraction == "leading_1hop" else None
    variants = find_variants(db, extraction=extraction, leading_type=leading, iso=iso,
                             verbose=False)
    db.close()
    assert _groups(variants) == EXPECTED


@pytest.mark.parametrize("miner", [find_variants_naive, find_variants_polars])
def test_the_polars_miners_agree(log_path, miner):
    assert _groups(miner(import_ocel(log_path), "order")) == EXPECTED


@pytest.mark.parametrize("iso", ["db_signature", "signature", "wl", "wl+vf2", "exact"])
def test_resource_counts_do_not_split_resource_aware_variants(log_path, iso):
    db = import_ocel_db(log_path)
    variants = find_variants(db, extraction="resource_aware",
                             business_object_types=["order", "item"], iso=iso, verbose=False)
    db.close()
    assert _groups(variants) == [["o1", "o2", "o4", "o5"], ["o3"]]


def test_the_displayed_edge_label_has_no_counts(log_path):
    db = import_ocel_db(log_path)
    variants = find_variants(db, extraction="connected", verbose=False)
    db.close()
    assert {d["type"] for v in variants for _, _, d in v.graph.edges(data=True)} == {"item|order"}
