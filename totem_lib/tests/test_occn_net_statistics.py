import json

import duckdb
import pytest

from evaluation.occn_net_statistics import (
    collect, latex_table, net_statistics, optional_type_activities)


def _marker(activity, object_type, key=1, low=1, high=1):
    return {"related_activity": activity, "object_type": object_type,
            "min_count": low, "max_count": high, "marker_key": key}


def _net():
    return {
        "activities": ["START_items", "START_orders", "place order", "confirm order",
                       "pick item", "item out of stock", "END_items", "END_orders"],
        "dependency_graph": {"edges": [{"source": "a", "target": "b", "object_type": "items"}] * 4},
        "input_marker_groups": {
            "place order": [{"support_count": 5, "markers": [
                _marker("START_items", "items", high=None),
                _marker("START_orders", "orders")]}],
            # items only, although confirm order also handles orders: partial
            "confirm order": [
                {"support_count": 3, "markers": [_marker("place order", "items", low=2, high=7),
                                                 _marker("place order", "orders")]},
                {"support_count": 1, "markers": [_marker("place order", "items")]}],
            "END_items": [{"support_count": 1, "markers": [_marker("pick item", "items")]}],
        },
        "output_marker_groups": {
            # items distributed between pick item and item out of stock (same key 2)
            "place order": [{"support_count": 5, "markers": [
                _marker("confirm order", "items", key=1, high=None),
                _marker("confirm order", "orders"),
                _marker("pick item", "items", key=2, high=8),
                _marker("item out of stock", "items", key=2)]}],
            "START_items": [{"support_count": 1, "markers": [_marker("place order", "items")]}],
        },
    }


def test_counts_every_statistic():
    assert net_statistics(_net()) == {
        "nodes": 8,
        "arcs": 4,
        "marker_groups": 6,
        # (2,7) and (1,8); (1,1) and (1,inf) are standard
        "markers": 11,
        "non_standard_markers": 2,
        "non_standard_markers_pct": pytest.approx(100 * 2 / 11),
        "shared_key_groups": 1,
        "shared_key_groups_pct": pytest.approx(100 / 6),
        # START_/END_ nodes are not activities
        "activities": 4,
        "partial_type_activities": 1,
        "partial_type_activities_pct": 25.0,
    }


def test_artificial_nodes_never_count_as_partial():
    net = _net()
    net["input_marker_groups"]["confirm order"].pop()
    assert net_statistics(net)["partial_type_activities"] == 0


def test_collect_reads_the_artifacts_of_a_run(tmp_path):
    for log in ("order-management", "github-pm4py"):
        folder = tmp_path / "artifacts" / log
        folder.mkdir(parents=True)
        (folder / "discover_occn_db.json").write_text(json.dumps({"occn": _net()}))
    rows = collect(tmp_path)
    # ordered by events: GitHub is the smaller log
    assert [r["log_name"] for r in rows] == ["github-pm4py", "order-management"]
    assert rows[0]["log"] == "GitHub" and rows[0]["shared_key_groups"] == 1


def test_latex_rows_show_counts_with_percentages():
    table = latex_table([{"log": "Demo", **net_statistics(_net()), "marker_groups": 1234,
                          "optional_type_activities": 1, "optional_type_activities_pct": 25.0}])
    assert r"Demo & 8 & 4 & 1{,}234 & 2 (18.2\%) & 1 (16.7\%) & 1 (25.0\%) \\ \hline" in table


def test_optional_types_are_those_only_some_events_involve():
    conn = duckdb.connect()
    conn.execute("CREATE TABLE events AS SELECT * FROM (VALUES "
                 "('e1','send'),('e2','send'),('e3','pack'),('e4','pack')) t(event_id, activity)")
    conn.execute("CREATE TABLE objects AS SELECT * FROM (VALUES "
                 "('i1','item'),('i2','item'),('b1','box')) t(obj_id, obj_type)")
    # every event has items (e3 two of them); only one send has a box
    conn.execute("CREATE TABLE event_object AS SELECT * FROM (VALUES ('e1','i1'),('e1','b1'),"
                 "('e2','i2'),('e3','i1'),('e3','i2'),('e4','i1')) t(event_id, obj_id)")
    assert optional_type_activities(conn) == {"send"}
