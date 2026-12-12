import pytest

from totem_lib.decision_mining import (
    NotADecisionPointError,
    decision_point_rows,
    find_decision_points,
)


def _choice_net():
    """order: start -> place order -> p1 -> (pick item | cancel) -> end."""
    return {
        "format": "ocpn", "version": 1, "name": "test",
        "objectTypes": [{"name": "order"}],
        "places": [
            {"id": "start", "objectType": "order", "initial": True},
            {"id": "p1", "objectType": "order"},
            {"id": "end", "objectType": "order", "final": True},
        ],
        "transitions": [
            {"id": "t_place", "label": "place order"},
            {"id": "t_pick", "label": "pick item"},
            {"id": "t_cancel", "label": "cancel"},
        ],
        "arcs": [
            {"id": "a1", "source": "start", "target": "t_place"},
            {"id": "a2", "source": "t_place", "target": "p1"},
            {"id": "a3", "source": "p1", "target": "t_pick"},
            {"id": "a4", "source": "p1", "target": "t_cancel"},
            {"id": "a5", "source": "t_pick", "target": "end"},
            {"id": "a6", "source": "t_cancel", "target": "end"},
        ],
    }


def test_finds_the_choice_place():
    assert find_decision_points(_choice_net()) == ["p1"]


def test_one_row_per_decision():
    traces = {
        "o1": [("place order", 100), ("pick item", 250)],
        "o2": [("place order", 300), ("cancel", 320)],
    }
    result = decision_point_rows(_choice_net(), "p1", traces)

    assert result.branches == ["cancel", "pick item"]
    assert [(r.object_id, r.arrived, r.decided, r.branch) for r in result.rows] == [
        ("o1", 100, 250, "pick item"),
        ("o2", 300, 320, "cancel"),
    ]
    assert result.skipped_missing_tokens == 0
    assert [r.known_events for r in result.rows] == [1, 1]


def test_object_that_skips_the_arrival_has_no_row():
    result = decision_point_rows(_choice_net(), "p1", {"o1": [("pick item", 50)]})
    assert result.rows == []
    assert result.skipped_missing_tokens == 1


def test_rejects_a_place_that_is_not_a_decision_point():
    with pytest.raises(NotADecisionPointError):
        decision_point_rows(_choice_net(), "start", {})

def test_object_without_a_decision_yet_is_pending():
    result = decision_point_rows(_choice_net(), "p1", {"o1": [("place order", 100)]})
    assert result.rows == []
    assert [(p.object_id, p.arrived) for p in result.pending] == [("o1", 100)]