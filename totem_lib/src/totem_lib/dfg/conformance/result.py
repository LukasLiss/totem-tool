"""The conformance result, and the entry point that produces it.

``to_dict()`` is the wire contract: the backend spreads it into the response
and the frontend reads it field for field. It is deterministically ordered and
JSON-clean with ``allow_nan=False`` — "no data" is ``None``, never ``NaN`` and
never ``0.0``, so an undefined fitness cannot be mistaken for a terrible one.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Dict, List, Mapping, Optional, Sequence, Tuple

from totem_lib.progress import as_progress

from .alignment import AlignmentBudget, DfgAlignment, align_object_traces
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
            "truncated": self.truncated,
        }


def _fitness(total_cost: int, worst_case: int) -> Optional[float]:
    if worst_case <= 0:
        return None
    return max(0.0, 1.0 - total_cost / worst_case)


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

    Mirrors ``conformance_of_totem``: the model is the thing that decides
    which object types are evaluated, and types present on only one side are
    reported rather than silently ignored.
    """
    reporter = as_progress(progress)

    reporter.report(0.0, "Projecting the model")
    layers = project_ocdfg_asset(asset_content, object_types=object_types)
    known_activities = model_activities(asset_content)

    reporter.report(0.05, "Reading object traces")
    log_types = set(log_object_types(ocel_db))
    wanted_types = [name for name in layers if name in log_types]

    budget = AlignmentBudget(
        max_objects=max_objects, timeout_s=timeout_s, should_cancel=should_cancel
    )

    traces = object_traces(ocel_db, object_types=wanted_types or None) if wanted_types else iter(())
    pairs, truncated, _skipped = align_object_traces(
        layers,
        traces,
        budget=budget,
        progress=reporter.sub(0.05, 0.85).report,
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

    reporter.report(1.0, "Done")
    return OCDFGConformanceResult(
        fitness=_fitness(overall_cost, overall_worst),
        object_type_metrics=metrics,
        deviation_arcs=tuple(arcs),
        unmapped_activities=tuple(sorted(seen_activities - set(known_activities))),
        object_types_not_in_model=tuple(sorted(log_types - set(layers))),
        object_types_not_in_log=tuple(sorted(set(layers) - log_types)),
        truncated=truncated,
    )
