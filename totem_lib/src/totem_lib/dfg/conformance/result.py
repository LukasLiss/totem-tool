"""The conformance result, and the entry points that produce it.

Reading the log and searching are deliberately separate. The backend holds a
per-file lock while it reads DuckDB and must not hold it for the length of the
search, so it calls :func:`load_conformance_input` inside the lock and
:func:`conformance_from_input` outside it. :func:`conformance_of_ocdfg`
composes the two for tests and for callers that do not care.

``to_dict()`` is the wire contract: the backend spreads it into the response
and the frontend reads it field for field. It is deterministically ordered and
JSON-clean with ``allow_nan=False`` -- "no data" is ``None``, never ``NaN`` and
never ``0.0``, so an undefined fitness cannot be mistaken for a terrible one.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Dict, FrozenSet, Mapping, Optional, Sequence, Tuple

from totem_lib.progress import as_progress

from .alignment import AlignmentBudget, align_object_traces, min_model_length
from .deviations import DeviationArc, aggregate_deviations
from .projection import ProjectedDfg, model_activities, project_ocdfg_asset
from .traces import ObjectTrace, log_object_types, object_traces


@dataclass(frozen=True)
class ObjectTypeConformance:
    """Per-object-type figures, count-weighted over that type's objects."""

    object_type: str
    objects: int
    fitting_objects: int
    deviating_objects: int
    unalignable_objects: int
    total_cost: int
    fitness: Optional[float]

    def to_dict(self) -> dict:
        return {
            "objects": self.objects,
            "fitting_objects": self.fitting_objects,
            "deviating_objects": self.deviating_objects,
            "unalignable_objects": self.unalignable_objects,
            "total_cost": self.total_cost,
            "fitness": self.fitness,
        }


@dataclass(frozen=True)
class OCDFGConformanceResult:
    """Everything needed to draw deviations on an OC-DFG and score it."""

    fitness: Optional[float]
    object_type_metrics: Tuple[ObjectTypeConformance, ...]
    deviation_arcs: Tuple[DeviationArc, ...]
    unmapped_activities: Tuple[str, ...]
    object_types_not_in_model: Tuple[str, ...]
    object_types_not_in_log: Tuple[str, ...]
    #: Model layers with edges but no path from their start to their end node.
    #: Nothing can replay on them, so every object comes back unalignable and
    #: no deviation is drawn -- a result that is otherwise indistinguishable
    #: from "nothing to report".
    object_types_without_path: Tuple[str, ...]
    truncated: bool

    def to_dict(self) -> dict:
        return {
            "fitness": self.fitness,
            "fitness_by_object_type": {
                metrics.object_type: metrics.fitness
                for metrics in self.object_type_metrics
            },
            "object_type_metrics": {
                metrics.object_type: metrics.to_dict()
                for metrics in self.object_type_metrics
            },
            "object_counts": {
                metrics.object_type: metrics.objects
                for metrics in self.object_type_metrics
            },
            "deviation_arcs": [arc.to_dict() for arc in self.deviation_arcs],
            "unmapped_activities": list(self.unmapped_activities),
            "object_types_not_in_model": list(self.object_types_not_in_model),
            "object_types_not_in_log": list(self.object_types_not_in_log),
            "object_types_without_path": list(self.object_types_without_path),
            "truncated": self.truncated,
        }


@dataclass(frozen=True)
class ConformanceInput:
    """Everything read out of the log and the model, before any searching."""

    layers: Mapping[str, ProjectedDfg]
    known_activities: FrozenSet[str]
    log_types: Tuple[str, ...]
    traces: Tuple[ObjectTrace, ...]


def load_conformance_input(
    asset_content: Mapping,
    ocel_db,
    *,
    object_types: Optional[Sequence[str]] = None,
    progress=None,
) -> ConformanceInput:
    """Project the model and read the traces. Touches DuckDB; does not search."""
    reporter = as_progress(progress)

    reporter.report(0.0, "Projecting the model")
    layers = project_ocdfg_asset(asset_content, object_types=object_types)

    reporter.report(0.2, "Reading object traces")
    log_types = log_object_types(ocel_db)
    wanted = [name for name in layers if name in set(log_types)]
    traces = tuple(object_traces(ocel_db, object_types=wanted)) if wanted else ()

    return ConformanceInput(
        layers=layers,
        known_activities=model_activities(asset_content),
        log_types=tuple(log_types),
        traces=traces,
    )


def _fitness(total_cost: int, worst_case: int) -> Optional[float]:
    if worst_case <= 0:
        return None
    return max(0.0, 1.0 - total_cost / worst_case)


def conformance_from_input(
    data: ConformanceInput,
    *,
    max_objects: int = 100_000,
    timeout_s: Optional[float] = None,
    should_cancel=None,
    progress=None,
) -> OCDFGConformanceResult:
    """Align every trace and recombine the deviations. Touches no database."""
    reporter = as_progress(progress)
    layers = data.layers

    budget = AlignmentBudget(
        max_objects=max_objects, timeout_s=timeout_s, should_cancel=should_cancel
    )
    pairs, truncated, _skipped = align_object_traces(
        layers,
        data.traces,
        budget=budget,
        progress=reporter.sub(0.0, 0.85).report,
    )

    reporter.report(0.9, "Collecting deviations")
    arcs = aggregate_deviations(pairs, layers)

    by_type: Dict[str, Dict[str, int]] = {
        name: {
            "objects": 0,
            "fitting": 0,
            "deviating": 0,
            "unalignable": 0,
            "cost": 0,
            "worst_case": 0,
        }
        for name in layers
    }
    seen_activities = set()

    for trace, alignment in pairs:
        bucket = by_type[trace.object_type]
        bucket["objects"] += 1
        seen_activities.update(trace.activities)
        if not alignment.found:
            bucket["unalignable"] += 1
            continue
        bucket["cost"] += alignment.cost
        worst_case = alignment.worst_case_cost
        if worst_case is not None:
            bucket["worst_case"] += worst_case
        if alignment.fitting:
            bucket["fitting"] += 1
        else:
            bucket["deviating"] += 1

    metrics = tuple(
        ObjectTypeConformance(
            object_type=name,
            objects=bucket["objects"],
            fitting_objects=bucket["fitting"],
            deviating_objects=bucket["deviating"],
            unalignable_objects=bucket["unalignable"],
            total_cost=bucket["cost"],
            fitness=_fitness(bucket["cost"], bucket["worst_case"]),
        )
        for name, bucket in sorted(by_type.items())
    )

    overall_cost = sum(bucket["cost"] for bucket in by_type.values())
    overall_worst = sum(bucket["worst_case"] for bucket in by_type.values())
    log_types = set(data.log_types)
    without_path = tuple(
        sorted(
            name
            for name, layer in layers.items()
            if not layer.is_empty() and min_model_length(layer) is None
        )
    )

    reporter.report(1.0, "Done")
    return OCDFGConformanceResult(
        fitness=_fitness(overall_cost, overall_worst),
        object_type_metrics=metrics,
        deviation_arcs=tuple(arcs),
        unmapped_activities=tuple(sorted(seen_activities - set(data.known_activities))),
        object_types_not_in_model=tuple(sorted(log_types - set(layers))),
        object_types_not_in_log=tuple(sorted(set(layers) - log_types)),
        object_types_without_path=without_path,
        truncated=truncated,
    )


def conformance_of_ocdfg(
    asset_content: Mapping,
    ocel_db,
    *,
    object_types: Optional[Sequence[str]] = None,
    max_objects: int = 100_000,
    timeout_s: Optional[float] = None,
    should_cancel=None,
    progress=None,
) -> OCDFGConformanceResult:
    """Check an object-centric event log against a stored OC-DFG model.

    Mirrors ``conformance_of_totem``: the model decides which object types are
    evaluated, and types present on only one side are reported rather than
    silently ignored.
    """
    reporter = as_progress(progress)
    data = load_conformance_input(
        asset_content,
        ocel_db,
        object_types=object_types,
        progress=reporter.sub(0.0, 0.1),
    )
    return conformance_from_input(
        data,
        max_objects=max_objects,
        timeout_s=timeout_s,
        should_cancel=should_cancel,
        progress=reporter.sub(0.1, 1.0),
    )
