"""Conformance checking of an object-centric event log against an OC-DFG.

Method: Gyunam Park, Jan Niklas Adams and Wil M.P. van der Aalst,
*Conformance Checking and Performance Analysis Using Object-Centric
Directly-Follows Graphs*. See docs/OCDFG_CONFORMANCE.md.

Decompose and recombine: split the OC-DFG into one DFG per object type
(:mod:`projection`), split the OCEL into one trace per object
(:mod:`traces`), align each pair (:mod:`alignment`), and recombine the
deviations onto the OC-DFG (:mod:`deviations`).
"""

from .alignment import (
    LOG_MOVE,
    MODEL_MOVE,
    NO_ALIGNMENT,
    OPTIMAL,
    SYNC_MOVE,
    AlignmentBudget,
    AlignmentCancelled,
    DfgAlignment,
    Move,
    align_object_traces,
    align_trace,
    min_model_length,
)
from .deviations import (
    LOG_MOVE_ARC,
    MODEL_MOVE_ARC,
    DeviationArc,
    aggregate_deviations,
    deviation_arcs_for_alignment,
)
from .projection import (
    OCDFG_END_PREFIX,
    OCDFG_START_PREFIX,
    OCDFGModelError,
    ProjectedDfg,
    end_node,
    model_activities,
    project_ocdfg_asset,
    split_pseudo_node,
    start_node,
)
from .result import (
    ConformanceInput,
    ObjectTypeConformance,
    OCDFGConformanceResult,
    conformance_from_input,
    conformance_of_ocdfg,
    load_conformance_input,
)
from .traces import ObjectTrace, log_object_types, object_traces, object_type_counts

__all__ = [
    "LOG_MOVE",
    "LOG_MOVE_ARC",
    "MODEL_MOVE",
    "MODEL_MOVE_ARC",
    "NO_ALIGNMENT",
    "OCDFGConformanceResult",
    "OCDFGModelError",
    "OCDFG_END_PREFIX",
    "OCDFG_START_PREFIX",
    "OPTIMAL",
    "SYNC_MOVE",
    "AlignmentBudget",
    "AlignmentCancelled",
    "ConformanceInput",
    "DeviationArc",
    "DfgAlignment",
    "Move",
    "ObjectTrace",
    "ObjectTypeConformance",
    "ProjectedDfg",
    "aggregate_deviations",
    "align_object_traces",
    "align_trace",
    "conformance_from_input",
    "conformance_of_ocdfg",
    "load_conformance_input",
    "deviation_arcs_for_alignment",
    "end_node",
    "log_object_types",
    "min_model_length",
    "model_activities",
    "object_traces",
    "object_type_counts",
    "project_ocdfg_asset",
    "split_pseudo_node",
    "start_node",
]
