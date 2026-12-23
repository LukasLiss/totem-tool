"""The TOTeM annotations explain the model's histograms, so they must add up to them."""

import json
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).parent.parent.parent / "src"))

from totem_lib.ocel.importer_db import import_ocel_db
from totem_lib.totem.annotations_db import (
    LIFESPAN_BINS,
    _count_bins,
    _median,
    compute_totem_annotations_db,
)
from totem_lib.totem.serialization import totem_to_dict
from totem_lib.totem.totem_db import totemDiscovery_db

TEST_DATA = Path(__file__).parent.parent.parent / "test_data" / "small"


@pytest.fixture(
    scope="module",
    params=["order-management.json", "container_logistics.json", "ocel2-p2p.json"],
)
def annotated(request):
    db = import_ocel_db(str(TEST_DATA / request.param))
    totem = totemDiscovery_db(db)
    before = totem_to_dict(totem)
    annotations = compute_totem_annotations_db(db, totem.type_relations)
    assert totem_to_dict(totem) == before
    leftovers = db.conn.execute(
        "SELECT table_name FROM duckdb_tables() WHERE table_name LIKE '_totem_annotation%'"
    ).fetchall()
    db.close()
    assert leftovers == []
    return totem, annotations


def _relations(annotations):
    return {(entry["from"], entry["to"]): entry for entry in annotations["relations"]}


def test_covers_both_directions_and_is_json(annotated):
    totem, annotations = annotated
    expected = {
        pair
        for a, b in map(sorted, totem.type_relations)
        for pair in ((a, b), (b, a))
    }
    assert set(_relations(annotations)) == expected
    json.dumps(annotations, allow_nan=False)


def test_event_cardinalities_add_up_to_the_histogram(annotated):
    totem, annotations = annotated
    for pair, entry in _relations(annotations).items():
        histogram = totem.h_event_cardinalities[pair]
        activities = entry["event_cardinality"]["activities"]
        assert sum(a["total"] for a in activities) == histogram["total"]
        assert sum(a["zero"] for a in activities) == histogram["0"]
        assert sum(a["one"] for a in activities) == histogram["1"]
        assert {a["activity"] for a in activities} == totem.object_type_to_event_types[
            pair[0]
        ]


def test_log_cardinalities_add_up_to_the_histogram(annotated):
    totem, annotations = annotated
    for pair, entry in _relations(annotations).items():
        histogram = totem.h_log_cardinalities[pair]
        distribution = entry["log_cardinality"]
        counts = {(b["min"], b["max"]): b["count"] for b in distribution["bins"]}
        assert distribution["total"] == sum(counts.values()) == histogram["total"]
        assert counts[(0, 0)] == histogram["0"]
        assert counts[(1, 1)] == histogram["1"]


def test_lifespans_cover_the_compared_pairs(annotated):
    totem, annotations = annotated
    for pair, entry in _relations(annotations).items():
        temporal = entry["temporal"]
        pairs = totem.h_temporal_relations[pair]["total"]
        assert temporal["pairs"] == pairs
        for side in ("source", "target"):
            alive = temporal[side]["alive"]
            assert len(alive) == LIFESPAN_BINS
            assert max(alive) <= pairs
        # One of the two objects of each pair starts at time zero.
        assert temporal["source"]["alive"][0] + temporal["target"]["alive"][0] >= pairs


def test_lifespan_heatmap_of_a_contained_object(tmp_path):
    """An item living in the middle of its order shows up in the middle only."""
    def event(event_id, activity, time, *objects):
        return {
            "id": event_id,
            "type": activity,
            "time": time,
            "attributes": [],
            "relationships": [{"objectId": o, "qualifier": ""} for o in objects],
        }

    names = {"create", "pick", "pack", "close"}
    log = {
        "objectTypes": [{"name": n, "attributes": []} for n in ("order", "item")],
        "eventTypes": [{"name": n, "attributes": []} for n in sorted(names)],
        "objects": [
            {"id": "o1", "type": "order", "attributes": [], "relationships": []},
            {"id": "i1", "type": "item", "attributes": [], "relationships": []},
        ],
        "events": [
            event("e1", "create", "2026-01-01T00:00:00Z", "o1"),
            event("e2", "pick", "2026-01-02T00:00:00Z", "o1", "i1"),
            event("e3", "pack", "2026-01-03T00:00:00Z", "o1", "i1"),
            event("e4", "close", "2026-01-04T00:00:00Z", "o1"),
        ],
    }
    path = tmp_path / "log.json"
    path.write_text(json.dumps(log))
    db = import_ocel_db(str(path))
    annotations = compute_totem_annotations_db(
        db, totemDiscovery_db(db).type_relations
    )
    db.close()

    day = 86400
    temporal = _relations(annotations)[("item", "order")]["temporal"]
    assert temporal["horizon"] == 3 * day
    assert temporal["source"]["mean_start"] == day
    assert temporal["source"]["mean_end"] == 2 * day
    third = LIFESPAN_BINS // 3
    assert temporal["source"]["alive"] == [0] * third + [1] * (third + 1) + [0] * (third - 1)
    assert temporal["target"]["alive"] == [1] * LIFESPAN_BINS
    assert annotations["object_types"]["order"]["mean_lifespan"] == 3 * day


def test_long_tails_use_doubling_ranges():
    bins = _count_bins({0: 1, 1: 2, 3: 4, 20: 1})
    assert [(b["min"], b["max"], b["count"]) for b in bins] == [
        (0, 0, 1), (1, 1, 2), (2, 3, 4), (4, 7, 0), (8, 15, 0), (16, 31, 1),
    ]
    assert len(_count_bins({12: 1})) == 13


def test_median():
    assert _median({0: 1, 1: 1, 5: 1}, 3) == 1
    assert _median({2: 4}, 4) == 2
