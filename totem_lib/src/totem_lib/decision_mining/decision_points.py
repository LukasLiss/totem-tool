"""Decision points of an OCPN and the rows to learn the decisions from.

A decision point is a place that is in the preset of more than one transition.
Every time a token of an object enters that place and is later consumed, that
is one decision: one row with the arrival time, the decision time and the
transition that consumed the token (the branch).
"""

from __future__ import annotations

from collections import Counter, deque
from dataclasses import dataclass, field
from datetime import datetime, timezone
from typing import Dict, List, Mapping, Optional, Sequence, Tuple

from ..ocpn.flattened_replay import (
    DEFAULT_MAX_SILENT_SEARCH_STATES,
    _SilentSearch,
    _is_silent,
    _project,
    _satisfies,
    _validate_model,
    check_unique_labels,
)
from ..progress import as_progress


class NotADecisionPointError(ValueError):
    """The place does not exist or has fewer than two output transitions."""


def _iso(unix_seconds: int) -> str:
    return datetime.fromtimestamp(unix_seconds, tz=timezone.utc).isoformat()


@dataclass
class DecisionRow:
    object_id: str
    arrived: int  # unix seconds: the token enters the decision point
    decided: int  # unix seconds: a transition consumes it
    branch: str   # label of that transition
    # How many of the object's events had happened when the token arrived.
    known_events: int = 0

    def to_dict(self) -> dict:
        return {
            "object_id": self.object_id,
            "arrived": _iso(self.arrived),
            "decided": _iso(self.decided),
            "branch": self.branch,
        }

@dataclass
class PendingRow:
    """A token that reached the decision point but was never consumed:
    no decision has been seen (yet)."""

    object_id: str
    arrived: int  # unix seconds
    known_events: int = 0

    def to_dict(self) -> dict:
        return {"object_id": self.object_id, "arrived": _iso(self.arrived)}

@dataclass
class DecisionPointRows:
    place_id: str
    object_type: str
    branches: List[str]
    rows: List[DecisionRow] = field(default_factory=list)
    pending: List[PendingRow] = field(default_factory=list)
    num_objects: int = 0
    # A token was consumed that was never there (the object doesn't fit the
    # net here): there is no arrival time, so no row.
    skipped_missing_tokens: int = 0
    unmapped_activities: Dict[str, int] = field(default_factory=dict)

    def to_dict(self) -> dict:
        return {
            "place_id": self.place_id,
            "object_type": self.object_type,
            "branches": self.branches,
            "rows": [row.to_dict() for row in self.rows],
            "pending": [row.to_dict() for row in self.pending],
            "num_objects": self.num_objects,
            "skipped_missing_tokens": self.skipped_missing_tokens,
            "unmapped_activities": self.unmapped_activities,
        }


def find_decision_points(model: Mapping) -> List[str]:
    """Ids of the places that feed more than one transition."""
    transition_ids = {str(t["id"]) for t in model.get("transitions") or []}
    targets: Dict[str, set] = {}
    for arc in model.get("arcs") or []:
        source, target = str(arc.get("source")), str(arc.get("target"))
        if target in transition_ids:
            targets.setdefault(source, set()).add(target)
    return [
        str(p["id"])
        for p in model.get("places") or []
        if len(targets.get(str(p["id"]), ())) > 1
    ]


def _decision_point_type(model: Mapping, place_id: str) -> str:
    """Object type of the decision point; raises if it isn't one."""
    if place_id not in find_decision_points(model):
        raise NotADecisionPointError(f'"{place_id}" is not a decision point of this model.')
    return next(p["objectType"] for p in model["places"] if str(p["id"]) == place_id)


def _branch_name(transition: Mapping) -> str:
    return f"silent ({transition['id']})" if _is_silent(transition) else str(transition["label"])

def branch_transitions(model: Mapping, place_id: str) -> Dict[str, str]:
    """Branch name -> id of the transition after ``place_id`` that takes it."""
    transitions = {str(t["id"]): t for t in model.get("transitions") or []}
    return {
        _branch_name(transitions[str(arc["target"])]): str(arc["target"])
        for arc in model.get("arcs") or []
        if str(arc.get("source")) == place_id and str(arc.get("target")) in transitions
    }

def _replay_object(net, search, place_id, branch_names, object_id, events):
    """Replays one object; returns (rows, pending, missing tokens, unmapped activities)."""
    marking: Counter = Counter()
    waiting: deque = deque()  # (arrival time, known events) of the tokens in place_id, oldest first
    rows: List[DecisionRow] = []
    missing = 0
    unmapped: Counter = Counter()

    def produce(places: Mapping[str, int], t: int, known: int) -> None:
        for p, n in places.items():
            marking[p] += n
            if p == place_id:
                waiting.extend([(t, known)] * n)

    def consume(places: Mapping[str, int], t: int, branch: Optional[str]) -> None:
        nonlocal missing
        for p, n in places.items():
            marking[p] = max(0, marking[p] - n)  # a lacking token is added and consumed at once
            if p != place_id:
                continue
            for _ in range(n):
                if not waiting:
                    missing += 1
                    continue
                arrived, known = waiting.popleft()
                if branch is not None:
                    rows.append(DecisionRow(object_id, arrived, t, branch, known))

    def fire(tid: str, t: int, known: int) -> None:
        consume(net.pre[tid], t, branch_names[tid])
        produce(net.post[tid], t, known)

    def enable(required: Mapping[str, int], t: int, known: int) -> None:
        if not _satisfies(marking, required):
            for tid in search.find(marking, required) or ():
                fire(tid, t, known)  # silent transitions fire at the time of the event that needs them

    if not events:
        return rows, [], missing, unmapped
    produce(Counter(net.initial), events[0][1], 0)  # before the first event nothing is known
    for index, (activity, t) in enumerate(events):
        tid = net.transition_by_label.get(activity)
        if tid is None:
            unmapped[activity] += 1
            continue
        enable(net.pre[tid], t, index)  # silent firings come BEFORE this event: `index` events known
        fire(tid, t, index + 1)         # this event has happened: `index + 1` events known
    # Tokens still waiting after the last event: the object arrived but no
    # decision was seen. No silent transitions are fired to "finish" the
    # object, because that would invent a decision.
    pending = [PendingRow(object_id, arrived, known) for arrived, known in waiting]
    return rows, pending, missing, unmapped


def decision_point_rows(
    model: Mapping,
    place_id: str,
    traces: Mapping[str, Sequence[Tuple[str, int]]],
    *,
    max_silent_search_states: int = DEFAULT_MAX_SILENT_SEARCH_STATES,
    progress=None,
) -> DecisionPointRows:
    """Every decision made at ``place_id``.

    Args:
        model: OCPN in the repository's JSON format.
        place_id: id of a decision point of ``model``.
        traces: object id -> [(activity, unix seconds), ...] in time order,
            for the objects of the decision point's object type.

    Raises:
        NotADecisionPointError, InvalidOCPNError, DuplicateTransitionLabelError
    """
    _validate_model(model)
    check_unique_labels(model)
    object_type = _decision_point_type(model, place_id)
    report = as_progress(progress).report

    net = _project(model, object_type)
    search = _SilentSearch(net, max_silent_search_states)
    transitions = {str(t["id"]): t for t in model["transitions"]}
    branch_names = {tid: _branch_name(transitions[tid]) for tid in net.pre}
    branches = sorted({branch_names[tid] for tid, places in net.pre.items() if place_id in places})

    result = DecisionPointRows(place_id=place_id, object_type=object_type, branches=branches)
    unmapped: Counter = Counter()
    for index, (object_id, events) in enumerate(traces.items()):
        if index % 1000 == 0:
            report(index / max(1, len(traces)), f"Replaying {object_type} objects")
        rows, pending, missing, object_unmapped = _replay_object(
            net, search, place_id, branch_names, object_id, events
        )
        result.rows.extend(rows)
        result.pending.extend(pending)
        result.skipped_missing_tokens += missing
        unmapped.update(object_unmapped)
        result.num_objects += 1

    result.rows.sort(key=lambda row: (row.arrived, row.object_id))
    result.pending.sort(key=lambda row: (row.arrived, row.object_id))
    result.unmapped_activities = dict(unmapped)
    report(1.0, "Decision rows ready")
    return result


_TIMED_TRACES_SQL = """
SELECT eo.obj_id,
       list(e.activity       ORDER BY e.timestamp_unix, e.event_id) AS activities,
       list(e.timestamp_unix ORDER BY e.timestamp_unix, e.event_id) AS times
FROM event_object eo
JOIN events e  ON e.event_id = eo.event_id
JOIN objects o ON o.obj_id  = eo.obj_id
WHERE o.obj_type = ?
GROUP BY eo.obj_id
"""


def decision_point_rows_db(model: Mapping, ocel_db, place_id: str, **kwargs) -> DecisionPointRows:
    """:func:`decision_point_rows` on an :class:`OcelDuckDB` log."""
    _validate_model(model)
    object_type = _decision_point_type(model, place_id)
    as_progress(kwargs.get("progress")).report(None, f"Reading the {object_type} objects")
    result = ocel_db.conn.execute(_TIMED_TRACES_SQL, [object_type]).fetchall()
    traces = {obj_id: list(zip(activities, times)) for obj_id, activities, times in result}
    return decision_point_rows(model, place_id, traces, **kwargs)