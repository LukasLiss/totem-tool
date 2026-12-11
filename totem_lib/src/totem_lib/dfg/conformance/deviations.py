"""Recombining per-object alignments into arcs drawn on the OC-DFG.

Paper §4.4. Deviations are positioned by **anchoring on synchronous moves**:
those are the only moves with a place in the model. Silent moves are ignored,
and the two pseudo nodes act as the anchors at either end.

Log moves become **dotted** arcs:

================================================  ==========================
Where the log move sits                           Arc drawn
================================================  ==========================
before the first synchronous move                 ``start_ot ⇢ a``
between synchronous moves on ``a`` and ``b``      ``a ⇢ b``
  ...and its activity equals ``a``                dotted self-loop on ``a``
  ...and its activity equals ``b``                dotted self-loop on ``b``
after the last synchronous move                   ``a ⇢ end_ot``
no synchronous moves at all                       ``start_ot ⇢ end_ot``
================================================  ==========================

The two self-loop cases are checked in that order — the paper checks ``a``
first, and when ``a == b`` the choice is visible in the picture.

Model moves become **double-line** arcs bypassing the nodes the log skipped.
The paper gives no rule for a chain of them, so all model moves between the
same pair of anchors collapse into one arc that lists every skipped node;
drawing one arc per skipped node would multiply a single deviation into
several.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Dict, Iterable, List, Optional, Sequence, Tuple

from .alignment import LOG_MOVE, MODEL_MOVE, SYNC_MOVE, DfgAlignment, Move
from .traces import ObjectTrace

LOG_MOVE_ARC = "logMove"
MODEL_MOVE_ARC = "modelMove"


@dataclass
class DeviationArc:
    """One deviation arc, aggregated over every object that produced it.

    ``objects`` is how many distinct objects deviated this way and is what the
    arc label shows; ``events`` is how many log-move events it covers (always
    0 for a model move, which is a *missing* event) and appears in the tooltip.
    The paper is inconsistent here — Fig. 5(g) labels event counts while the
    case study labels object counts — so both are carried and the UI chooses.
    """

    object_type: str
    source: str
    target: str
    kind: str
    objects: int = 0
    events: int = 0
    skipped_nodes: Tuple[str, ...] = ()
    activities: Tuple[str, ...] = ()
    _activity_set: set = field(default_factory=set, repr=False, compare=False)

    @property
    def key(self) -> Tuple[str, str, str, str, Tuple[str, ...]]:
        return (self.object_type, self.source, self.target, self.kind, self.skipped_nodes)

    def to_dict(self) -> dict:
        payload = {
            "object_type": self.object_type,
            "source": self.source,
            "target": self.target,
            "kind": self.kind,
            "objects": self.objects,
            "events": self.events,
        }
        if self.kind == MODEL_MOVE_ARC:
            payload["skipped_nodes"] = list(self.skipped_nodes)
        else:
            payload["activities"] = list(self.activities)
        return payload


@dataclass
class _Segment:
    """The moves sitting between two consecutive anchors."""

    source: str
    logs: List[Move] = field(default_factory=list)
    models: List[Move] = field(default_factory=list)


def deviation_arcs_for_alignment(
    alignment: DfgAlignment,
    start_node: str,
    end_node: str,
) -> List[DeviationArc]:
    """The arcs one object's alignment contributes, without aggregation."""
    if not alignment.found:
        return []

    segments: List[Tuple[_Segment, str]] = []
    current = _Segment(source=start_node)

    for move in alignment.moves:
        if move.kind == SYNC_MOVE:
            segments.append((current, move.model_node))
            current = _Segment(source=move.model_node)
        elif move.kind == LOG_MOVE:
            current.logs.append(move)
        elif move.kind == MODEL_MOVE and not move.silent:
            current.models.append(move)
        # Silent moves carry no position and are ignored, as the paper says.

    segments.append((current, end_node))

    arcs: List[DeviationArc] = []
    for segment, target in segments:
        arcs.extend(_arcs_for_segment(segment, target, alignment.object_type))
    return arcs


def _arcs_for_segment(segment: _Segment, target: str, object_type: str) -> List[DeviationArc]:
    source = segment.source
    arcs: List[DeviationArc] = []

    for move in segment.logs:
        activity = move.log_activity
        # The paper's two special cases, checked in its order: the preceding
        # activity first, then the following one.
        if activity is not None and activity == source:
            arc_source = arc_target = source
        elif activity is not None and activity == target:
            arc_source = arc_target = target
        else:
            arc_source, arc_target = source, target
        arcs.append(
            DeviationArc(
                object_type=object_type,
                source=arc_source,
                target=arc_target,
                kind=LOG_MOVE_ARC,
                objects=1,
                events=1,
                activities=(activity,) if activity else (),
            )
        )

    if segment.models:
        skipped = tuple(
            move.model_node for move in segment.models if move.model_node is not None
        )
        arcs.append(
            DeviationArc(
                object_type=object_type,
                source=source,
                target=target,
                kind=MODEL_MOVE_ARC,
                objects=1,
                events=0,
                skipped_nodes=skipped,
            )
        )

    return arcs


def aggregate_deviations(
    pairs: Iterable[Tuple[ObjectTrace, DfgAlignment]],
    layers,
) -> List[DeviationArc]:
    """Merge every object's arcs into one arc per ``(type, source, target, kind)``.

    ``objects`` counts an object once however many times it produced the same
    arc; ``events`` sums every log-move event.
    """
    merged: Dict[Tuple, DeviationArc] = {}

    for trace, alignment in pairs:
        layer = layers.get(trace.object_type)
        if layer is None or not alignment.found:
            continue
        seen_for_object = set()
        for arc in deviation_arcs_for_alignment(alignment, layer.start_node, layer.end_node):
            existing = merged.get(arc.key)
            if existing is None:
                existing = DeviationArc(
                    object_type=arc.object_type,
                    source=arc.source,
                    target=arc.target,
                    kind=arc.kind,
                    objects=0,
                    events=0,
                    skipped_nodes=arc.skipped_nodes,
                )
                merged[arc.key] = existing
            if arc.key not in seen_for_object:
                existing.objects += 1
                seen_for_object.add(arc.key)
            existing.events += arc.events
            for activity in arc.activities:
                existing._activity_set.add(activity)

    for arc in merged.values():
        arc.activities = tuple(sorted(arc._activity_set))

    return sorted(
        merged.values(),
        key=lambda arc: (arc.object_type, arc.source, arc.target, arc.kind, arc.skipped_nodes),
    )
