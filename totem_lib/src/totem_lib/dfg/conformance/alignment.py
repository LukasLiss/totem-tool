"""Optimal alignments between an object's trace and its object type's DFG.

The paper translates a DFG into a workflow net whose **places are the nodes**
and whose **transitions are the edges**: for an edge ``(s, t)`` there are arcs
``s -> (s,t) -> t``, the transition is labelled ``t``, and the transition into
``end`` is silent. The net is therefore a *state machine* — exactly one token,
and its position is "which DFG node am I in".

That makes an optimal alignment a shortest path, not a Petri-net search. A
state is ``(i, node)``: ``i`` events of the trace consumed, the token on
``node``. Edge costs are only 0 or 1, so **0-1 BFS** over a deque finds the
optimum in linear time, and no alignment library is needed.

======================  ==========================================  ====
Move                    Transition                                  Cost
======================  ==========================================  ====
Synchronous             ``(i,n) -> (i+1, trace[i])`` if the edge     0
                        ``(n, trace[i])`` exists
Log move                ``(i,n) -> (i+1, n)``                        1
Model move              ``(i,n) -> (i, t)`` for an edge ``(n,t)``    1
Silent (tau) model move ``(i,n) -> (i, end)``                        0
======================  ==========================================  ====

Start ``(0, start_ot)``, goal ``(len(trace), end_ot)``. The silent move into
``end`` is free and may fire at any point; since ``end`` has no outgoing edges,
firing it early simply means the remaining events become trailing log moves,
which is what the paper draws.

Optimal alignments are **not unique** and the picture depends on which one is
chosen, so the tie-break is fixed: relaxations are applied in the order
synchronous, log, model (successors sorted), and only a strictly cheaper path
replaces an existing one. The first optimal path discovered therefore wins,
and the same log and model always produce the same drawing.
"""

from __future__ import annotations

import time
from collections import deque
from dataclasses import dataclass
from typing import Callable, Dict, Iterable, List, Mapping, Optional, Sequence, Tuple

from .projection import ProjectedDfg
from .traces import ObjectTrace

SYNC_MOVE = "sync"
LOG_MOVE = "log"
MODEL_MOVE = "model"

OPTIMAL = "optimal"
NO_ALIGNMENT = "no_alignment"


class AlignmentCancelled(RuntimeError):
    """The alignment search was cancelled or ran out of its time budget."""


@dataclass(frozen=True)
class Move:
    """One step of an alignment.

    ``log_index``/``log_activity`` are set for synchronous and log moves;
    ``model_node`` for synchronous and model moves. A model move into the end
    node is ``silent`` — it is the net's tau transition and costs nothing.
    """

    kind: str
    log_index: Optional[int] = None
    log_activity: Optional[str] = None
    model_node: Optional[str] = None
    silent: bool = False

    @property
    def cost(self) -> int:
        if self.kind == SYNC_MOVE or self.silent:
            return 0
        return 1


@dataclass(frozen=True)
class DfgAlignment:
    """An optimal alignment of one trace against one object type's DFG."""

    object_type: str
    status: str
    cost: int
    moves: Tuple[Move, ...]
    trace_length: int
    model_min_length: Optional[int]

    @property
    def found(self) -> bool:
        return self.status == OPTIMAL

    @property
    def fitting(self) -> bool:
        return self.status == OPTIMAL and self.cost == 0

    @property
    def worst_case_cost(self) -> Optional[int]:
        """Cost of aligning by discarding the trace and walking the model alone.

        The standard normaliser for alignment-based fitness. ``None`` when the
        model has no path from start to end, in which case fitness is undefined
        rather than zero.
        """
        if self.model_min_length is None:
            return None
        return self.trace_length + self.model_min_length

    def move_counts(self) -> Dict[str, int]:
        counts = {SYNC_MOVE: 0, LOG_MOVE: 0, MODEL_MOVE: 0, "silent": 0}
        for move in self.moves:
            counts[move.kind] += 1
            if move.silent:
                counts["silent"] += 1
        return counts


def min_model_length(dfg: ProjectedDfg) -> Optional[int]:
    """Fewest activities on any path from the start node to the end node.

    ``None`` when the end node is unreachable, which means no trace at all can
    be replayed on this layer.
    """
    if dfg.is_empty():
        return None
    seen = {dfg.start_node}
    frontier = deque([(dfg.start_node, 0)])
    while frontier:
        node, depth = frontier.popleft()
        if node == dfg.end_node:
            return depth
        for target in dfg.successors_of(node):
            if target in seen:
                continue
            seen.add(target)
            # The end node is a pseudo node and does not count as an activity.
            frontier.append((target, depth if target == dfg.end_node else depth + 1))
    return None


def align_trace(
    dfg: ProjectedDfg,
    trace: Sequence[str],
    *,
    model_min_length: Optional[int] = ...,
) -> DfgAlignment:
    """Compute one optimal alignment of ``trace`` against ``dfg`` (0-1 BFS)."""
    if model_min_length is ...:
        model_min_length = min_model_length(dfg)

    length = len(trace)
    start = (0, dfg.start_node)
    goal = (length, dfg.end_node)
    end_node = dfg.end_node

    distance: Dict[Tuple[int, str], int] = {start: 0}
    came_from: Dict[Tuple[int, str], Tuple[Tuple[int, str], Move]] = {}
    settled = set()
    queue = deque([start])

    while queue:
        state = queue.popleft()
        if state in settled:
            continue
        settled.add(state)
        if state == goal:
            return DfgAlignment(
                object_type=dfg.object_type,
                status=OPTIMAL,
                cost=distance[state],
                moves=_reconstruct(came_from, state),
                trace_length=length,
                model_min_length=model_min_length,
            )

        index, node = state
        base = distance[state]

        def relax(next_state, step_cost, move):
            new_cost = base + step_cost
            if new_cost < distance.get(next_state, 1 << 60):
                distance[next_state] = new_cost
                came_from[next_state] = (state, move)
                if step_cost == 0:
                    queue.appendleft(next_state)
                else:
                    queue.append(next_state)

        # 1. Synchronous move — free, and preferred on ties.
        if index < length:
            activity = trace[index]
            if dfg.has_edge(node, activity):
                relax(
                    (index + 1, activity),
                    0,
                    Move(SYNC_MOVE, index, activity, activity),
                )

        # 2. Log move — the event happened but the model does not allow it here.
        if index < length:
            relax(
                (index + 1, node),
                1,
                Move(LOG_MOVE, index, trace[index], None),
            )

        # 3. Model moves, in sorted successor order.
        for target in dfg.successors_of(node):
            silent = target == end_node
            relax(
                (index, target),
                0 if silent else 1,
                Move(MODEL_MOVE, None, None, target, silent),
            )

    return DfgAlignment(
        object_type=dfg.object_type,
        status=NO_ALIGNMENT,
        cost=0,
        moves=(),
        trace_length=length,
        model_min_length=model_min_length,
    )


def _reconstruct(came_from, state) -> Tuple[Move, ...]:
    moves: List[Move] = []
    while state in came_from:
        state, move = came_from[state]
        moves.append(move)
    moves.reverse()
    return tuple(moves)


@dataclass
class AlignmentBudget:
    """Bounds on a whole run, so one pathological log cannot hang a request."""

    max_objects: int = 100_000
    timeout_s: Optional[float] = None
    should_cancel: Optional[Callable[[], bool]] = None

    def __post_init__(self):
        self._deadline = (
            time.monotonic() + self.timeout_s if self.timeout_s else None
        )

    def exhausted(self) -> bool:
        if self._deadline is not None and time.monotonic() > self._deadline:
            return True
        return False

    def check_cancelled(self) -> None:
        if self.should_cancel is not None and self.should_cancel():
            raise AlignmentCancelled("Alignment cancelled")


def align_object_traces(
    layers: Mapping[str, ProjectedDfg],
    traces: Iterable[ObjectTrace],
    *,
    budget: Optional[AlignmentBudget] = None,
    progress=None,
) -> Tuple[List[Tuple[ObjectTrace, DfgAlignment]], bool, Dict[str, int]]:
    """Align every trace against its object type's layer.

    Returns ``(pairs, truncated, skipped_by_type)``. Results are cached per
    ``(object_type, activity variant)``: on a real log thousands of objects
    collapse to a few hundred distinct searches, which is the difference
    between seconds and minutes.

    Traces whose object type the model does not know are skipped and reported
    in ``skipped_by_type`` rather than failing the run.
    """
    budget = budget or AlignmentBudget()
    cache: Dict[Tuple[str, Tuple[str, ...]], DfgAlignment] = {}
    min_lengths = {name: min_model_length(layer) for name, layer in layers.items()}

    pairs: List[Tuple[ObjectTrace, DfgAlignment]] = []
    skipped: Dict[str, int] = {}
    truncated = False
    processed = 0

    for trace in traces:
        layer = layers.get(trace.object_type)
        if layer is None:
            skipped[trace.object_type] = skipped.get(trace.object_type, 0) + 1
            continue

        if processed >= budget.max_objects or budget.exhausted():
            truncated = True
            break
        if processed % 256 == 0:
            budget.check_cancelled()
            if progress is not None:
                progress(None, f"Aligning objects ({processed:,} done)")

        key = (trace.object_type, trace.activities)
        alignment = cache.get(key)
        if alignment is None:
            alignment = align_trace(
                layer,
                trace.activities,
                model_min_length=min_lengths[trace.object_type],
            )
            cache[key] = alignment
        pairs.append((trace, alignment))
        processed += 1

    return pairs, truncated, skipped
