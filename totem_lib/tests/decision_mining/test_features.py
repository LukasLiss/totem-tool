from totem_lib.decision_mining import DecisionRow, situation_table
from totem_lib.decision_mining.features import Event

HOUR = 3600


def test_features_only_use_what_was_known_at_the_arrival():
    trace = [
        Event("e1", "create order", 0),
        Event("e2", "place order", 2 * HOUR),
        Event("e3", "pick item", 5 * HOUR),  # the decision: must not be used
    ]
    row = DecisionRow("o1", arrived=2 * HOUR, decided=5 * HOUR, branch="pick item", known_events=2)
    event_objects = {
        "e1": [("o1", "order"), ("i1", "item")],
        "e2": [("o1", "order"), ("i2", "item")],
        "e3": [("o1", "order"), ("i3", "item")],
    }
    history = {"o1": [(0, {"price": "10"}), (4 * HOUR, {"price": "99"})]}
    features = [
        "last_activity", "num_events", "time_since_start", "time_since_last_event",
        "weekday", "hour", "related_count:item", "object_attribute:price",
    ]

    table = situation_table(
        [row], {"o1": trace}, features,
        event_objects=event_objects, attribute_history=history,
    )
    r = table.iloc[0]

    assert r["last_activity"] == "place order"
    assert r["num_events"] == 2
    assert r["time_since_start"] == 2.0
    assert r["time_since_last_event"] == 2.0
    assert r["weekday"] == 3          # 1 Jan 1970 was a Thursday
    assert r["hour"] == 2
    assert r["related_count:item"] == 2   # i1 and i2, not i3 (later)
    assert r["object_attribute:price"] == 10  # not 99 (set later), and now a number
    assert r["branch"] == "pick item"