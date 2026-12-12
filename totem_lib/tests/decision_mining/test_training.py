import pandas as pd
import pytest

from totem_lib.decision_mining import InvalidSplitError, check_split, split_at_cutoff, train_and_evaluate

DAY = 24 * 3600


def _table():
    # cut-off "1970-01-02" = 1 * DAY
    return pd.DataFrame({
        "object_id": ["o1", "o2", "o3", "o4"],
        "arrived": [0, 0.5 * DAY, 2 * DAY, 0.1 * DAY],
        "decided": [0.5 * DAY, 1.5 * DAY, 3 * DAY, 0.2 * DAY],
        "branch": ["a", "a", "b", "b"],
    })


def test_split_uses_the_same_rule_as_the_frontend():
    split = split_at_cutoff(_table(), "1970-01-02")
    assert list(split.train["object_id"]) == ["o1", "o4"]  # decided before day 1
    assert list(split.test["object_id"]) == ["o3"]         # arrived on/after day 1
    assert split.running == 1                              # o2: open at the cut-off


def test_wrong_date_is_rejected():
    with pytest.raises(InvalidSplitError):
        split_at_cutoff(_table(), "not a date")


def test_one_branch_before_the_cut_off_is_rejected():
    table = _table()
    table["branch"] = ["a", "a", "b", "a"]  # train = o1, o4: both "a"
    with pytest.raises(InvalidSplitError):
        check_split(split_at_cutoff(table, "1970-01-02"))

def _learnable_table():
    """50 decisions, one per day. Few events -> "a", many -> "b"."""
    num_events = [i % 5 + 1 for i in range(50)]
    return pd.DataFrame({
        "object_id": [f"o{i}" for i in range(50)],
        "arrived": [i * DAY for i in range(50)],
        "decided": [i * DAY + 3600 for i in range(50)],
        "num_events": num_events,
        "last_activity": ["x" if n <= 2 else "y" for n in num_events],
        "branch": ["a" if n <= 2 else "b" for n in num_events],
    })

@pytest.mark.parametrize("model", ["catboost", "decision_tree"])
def test_model_learns_a_clear_rule(model):
    # cut-off 1970-02-10 = day 40: rows 0-39 train, 40-49 test
    result = train_and_evaluate(
        _learnable_table(), ["num_events", "last_activity"], model, "1970-02-10"
    )
    assert (result.train_rows, result.test_rows, result.running_rows) == (40, 10, 0)
    assert result.accuracy >= 0.9
    assert result.accuracy > result.baseline_accuracy
    assert result.branches == ["a", "b"]
    assert sum(map(sum, result.confusion_matrix)) == 10


def test_only_the_decision_tree_has_rules():
    tree = train_and_evaluate(_learnable_table(), ["num_events"], "decision_tree", "1970-02-10")
    boosted = train_and_evaluate(_learnable_table(), ["num_events"], "catboost", "1970-02-10")

    assert boosted.rules is None
    rule_a = next(r for r in tree.rules if r.branch == "a")
    assert rule_a.conditions == ["num_events ≤ 2.5"]  # "a" when at most 2 events
    assert rule_a.confidence == 1.0

