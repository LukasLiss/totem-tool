import datetime as dt
import random

import pytest

from tests.assets.ocel_helpers import event as _event
from tests.assets.ocel_helpers import make_ocel as _make_ocel
from tests.assets.ocel_helpers import obj as _object
from totem_lib.simulation.utils.resource_calendar import WEEKDAYS
from totem_lib.simulation.utils.resource_cooldown import (
    resource_cooldown_distribution,
    sample_cooldown,
)

UTC = dt.timezone.utc


def _ts(day: int = 1, hour: int = 0) -> int:
    """Unix seconds for 2024-01-`day` `hour`:00 UTC (2024-01-01 is a Monday)."""
    return int(dt.datetime(2024, 1, day, hour, tzinfo=UTC).timestamp())


def _workday_calendar() -> dict:
    """Mon–Fri 08:00–18:00 available (prob 1.0), everything else off."""
    cal = {d: [0.0] * 24 for d in WEEKDAYS}
    for d in ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday"]:
        for h in range(8, 18):
            cal[d][h] = 1.0
    return cal


def test_cooldown_is_the_gap_to_the_resources_next_event():
    """Events are read in timestamp order, whatever their order in the log. A
    resource's gap is attributed to the activity it left; the same timestamp
    yields a zero cooldown and a resource seen only once yields none."""
    ocel = _make_ocel(
        [
            _event("e2", "Unload", 200, ["r1"]),
            _event("e1", "Load", 100, ["r1"]),
            _event("e3", "Load", 500, ["r2"]),
            _event("e4", "Unload", 500, ["r2"]),
        ],
        [_object("r1", "Worker"), _object("r2", "Worker")],
    )
    result = resource_cooldown_distribution(ocel, ["Worker"], ["Load", "Unload"])

    assert "Unload" not in result
    stats = result["Load"]["Worker"]
    assert sorted(stats["samples"]) == [0.0, 100.0]
    assert stats["sample_count"] == 2
    assert stats["min_duration_s"] == 0
    assert stats["max_duration_s"] == 100

    single = _make_ocel([_event("e1", "Load", 0, ["r1"])], [_object("r1", "Worker")])
    assert resource_cooldown_distribution(single, ["Worker"], ["Load"]) == {}


def test_cooldown_intervals_are_closed_by_any_next_event():
    """r1: Load(0) -> Drive(50) -> Load(200) -> Unload(300) -> Load(600). The
    untracked Drive closes the first Load interval but opens none; every tracked
    activity opens one, and the last Load stays open."""
    ocel = _make_ocel(
        [
            _event("e1", "Load", 0, ["r1"]),
            _event("e2", "Drive", 50, ["r1"]),
            _event("e3", "Load", 200, ["r1"]),
            _event("e4", "Unload", 300, ["r1"]),
            _event("e5", "Load", 600, ["r1"]),
        ],
        [_object("r1", "Worker")],
    )
    result = resource_cooldown_distribution(ocel, ["Worker"], ["Load", "Unload"])

    assert sorted(result["Load"]["Worker"]["samples"]) == [50.0, 100.0]
    assert result["Unload"]["Worker"]["samples"] == [300.0]
    assert "Drive" not in result


def test_cooldown_samples_are_pooled_per_resource_type():
    """Forklifts r1 (100 s) and r2 (200 s) share one entry, the Crane r3 in the
    same event gets its own, and the untracked Truck r4 is left out."""
    ocel = _make_ocel(
        [
            _event("e1", "Load", 0, ["r1", "r3", "r4"]),
            _event("e2", "Load", 0, ["r2"]),
            _event("e3", "Unload", 100, ["r1"]),
            _event("e4", "Unload", 120, ["r3", "r4"]),
            _event("e5", "Unload", 200, ["r2"]),
        ],
        [
            _object("r1", "Forklift"),
            _object("r2", "Forklift"),
            _object("r3", "Crane"),
            _object("r4", "Truck"),
        ],
    )
    result = resource_cooldown_distribution(
        ocel, ["Forklift", "Crane"], ["Load", "Unload"]
    )

    assert set(result["Load"]) == {"Forklift", "Crane"}
    assert sorted(result["Load"]["Forklift"]["samples"]) == [100.0, 200.0]
    assert result["Load"]["Forklift"]["sample_count"] == 2
    assert result["Load"]["Crane"]["samples"] == [120.0]


@pytest.mark.parametrize(
    ("with_events", "objects_to_analyze", "activities"),
    [
        pytest.param(False, ["Worker"], ["Load"], id="empty_log"),
        pytest.param(True, [], ["Load", "Unload"], id="no_objects_to_analyze"),
        pytest.param(True, ["Worker"], [], id="no_activities"),
    ],
)
def test_empty_input_returns_empty(with_events, objects_to_analyze, activities):
    """
    Tests that an empty OCEL, an empty list of objects to analyze or an empty
    list of activities results in an empty distribution, without errors.
    Expected: empty dict.
    """
    if with_events:
        ocel = _make_ocel(
            [
                _event("e1", "Load", 0, ["r1"]),
                _event("e2", "Unload", 100, ["r1"]),
            ],
            [_object("r1", "Worker")],
        )
    else:
        ocel = _make_ocel([], [])
    result = resource_cooldown_distribution(ocel, objects_to_analyze, activities)
    assert dict(result) == {}


# --- start-time estimation: idle time before the next task's enabling ---


@pytest.mark.parametrize(
    ("enabled_at", "expected"),
    [
        pytest.param(300, 100.0, id="enabled_after_previous_end"),
        pytest.param(50, 300.0, id="enabled_before_previous_end"),
    ],
)
def test_cooldown_starts_at_next_task_enabling(enabled_at, expected):
    """r1 takes part in Load for case c1 at t=100 and Unload for case c2 at t=400.
    Unload became possible with c2's previous event: the reuse distance only
    counts from max(100, enabling), the rest is explained by the process."""
    ocel = _make_ocel(
        [
            _event("e1", "Load", 100, ["r1", "c1"]),
            _event("e2", "Register", enabled_at, ["c2"]),
            _event("e3", "Unload", 400, ["r1", "c2"]),
        ],
        [_object("r1", "Worker"), _object("c1", "Case"), _object("c2", "Case")],
    )
    result = resource_cooldown_distribution(ocel, ["Worker"], ["Load"])
    assert result["Load"]["Worker"]["samples"] == [expected]


# --- calendar-aware cooldowns: off hours discounted from occupation ---


def test_cooldown_discounts_calendar_offhours():
    """With a workday calendar the weekend absence is discounted from the cooldown.

    Friday 16:00 -> Monday 09:00 spans ~65h wall-clock but only Fri 16-18 (2h)
    plus Mon 08-09 (1h) of working time, so the occupation cooldown is 3h.
    """
    ocel = _make_ocel(
        [
            _event("e1", "Load", _ts(day=5, hour=16), ["r1"]),  # Friday 16:00
            _event("e2", "Unload", _ts(day=8, hour=9), ["r1"]),  # Monday 09:00
        ],
        [_object("r1", "Worker")],
    )
    result = resource_cooldown_distribution(
        ocel, ["Worker"], ["Load", "Unload"], calendars={"Worker": _workday_calendar()}
    )
    assert result["Load"]["Worker"]["min_duration_s"] == 3 * 3600
    assert result["Load"]["Worker"]["max_duration_s"] == 3 * 3600


def test_cooldown_calendar_missing_type_falls_back_to_wallclock():
    """A resource type without a calendar entry keeps the raw wall-clock gap."""
    ocel = _make_ocel(
        [
            _event("e1", "Load", _ts(day=5, hour=16), ["r1"]),
            _event("e2", "Unload", _ts(day=8, hour=9), ["r1"]),
        ],
        [_object("r1", "Worker")],
    )
    result = resource_cooldown_distribution(
        ocel,
        ["Worker"],
        ["Load", "Unload"],
        calendars={"OtherType": _workday_calendar()},
    )
    expected = _ts(day=8, hour=9) - _ts(day=5, hour=16)
    assert result["Load"]["Worker"]["min_duration_s"] == expected
    assert result["Load"]["Worker"]["max_duration_s"] == expected


def test_cooldown_discounts_with_resource_own_calendar_over_type():
    """A gap is discounted against the calendar of the resource that produced
    it; the type calendar is only the fallback.

    Morning worker r1 (08-12): Mon 11:00 -> Tue 09:00 is 1h (11-12) + 1h (08-09)
    = 2h under its own calendar, but 5h*0.5 + 1h*0.5 = 3h under the 0.5 type
    mean — the afternoon it never works charged to it. Afternoon worker r2
    (12-16): Mon 13:00 -> Tue 14:00 is 3h + 2h = 5h under its own calendar,
    3h*0.5 + 6h*0.5 = 4.5h under the type mean.
    """

    def shift(start, end):
        cal = {day: [0.0] * 24 for day in WEEKDAYS}
        for day in ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday"]:
            for h in range(start, end):
                cal[day][h] = 1.0
        return cal

    type_mean = {day: [0.0] * 24 for day in WEEKDAYS}
    for day in ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday"]:
        for h in range(8, 16):
            type_mean[day][h] = 0.5

    ocel = _make_ocel(
        [
            _event("e1", "Load", _ts(day=1, hour=11), ["r1"]),  # Monday 11:00
            _event("e2", "Unload", _ts(day=2, hour=9), ["r1"]),  # Tuesday 09:00
            _event("e3", "Load", _ts(day=1, hour=13), ["r2"]),  # Monday 13:00
            _event("e4", "Unload", _ts(day=2, hour=14), ["r2"]),  # Tuesday 14:00
        ],
        [_object("r1", "Worker"), _object("r2", "Worker")],
    )
    result = resource_cooldown_distribution(
        ocel,
        ["Worker"],
        ["Load"],
        calendars={"Worker": type_mean, "r1": shift(8, 12), "r2": shift(12, 16)},
    )
    assert sorted(result["Load"]["Worker"]["samples"]) == [2 * 3600, 5 * 3600]

    # Only the type mean -> r1 reads 3h, r2 4.5h.
    result = resource_cooldown_distribution(
        ocel, ["Worker"], ["Load"], calendars={"Worker": type_mean}
    )
    assert sorted(result["Load"]["Worker"]["samples"]) == [3 * 3600, 4.5 * 3600]


# --- empirical samples + bootstrap sampling ---


def test_sample_cooldown_bootstraps_the_observed_samples():
    """Draws are a bootstrap of the observed samples: only seen values occur, a
    single sample is drawn every time and an entry without samples yields 0."""
    ocel = _make_ocel(
        [
            _event("e1", "Load", 0, ["r1"]),
            _event("e2", "Load", 0, ["r2"]),
            _event("e3", "Load", 0, ["r3"]),
            _event("e4", "Unload", 100, ["r1"]),
            _event("e5", "Unload", 300, ["r2"]),
            _event("e6", "Unload", 900, ["r3"]),
        ],
        [_object(f"r{i}", "Worker") for i in (1, 2, 3)],
    )
    entry = resource_cooldown_distribution(ocel, ["Worker"], ["Load"])["Load"]["Worker"]
    rng = random.Random(0)
    assert {sample_cooldown(entry, rng) for _ in range(200)} == {100.0, 300.0, 900.0}
    assert all(sample_cooldown({"samples": [100.0]}, rng) == 100.0 for _ in range(20))
    assert sample_cooldown({}) == 0.0
    assert sample_cooldown({"samples": []}) == 0.0
