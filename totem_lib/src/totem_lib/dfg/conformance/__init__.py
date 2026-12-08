"""Conformance checking of an object-centric event log against an OC-DFG.

Method: Gyunam Park, Jan Niklas Adams and Wil M.P. van der Aalst,
*Conformance Checking and Performance Analysis Using Object-Centric
Directly-Follows Graphs*. See docs/OCDFG_CONFORMANCE.md.

Decompose and recombine: split the OC-DFG into one DFG per object type
(:mod:`projection`), split the OCEL into one trace per object
(:mod:`traces`), align each pair (:mod:`alignment`), and recombine the
deviations onto the OC-DFG (:mod:`deviations`).
"""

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
from .traces import ObjectTrace, log_object_types, object_traces, object_type_counts

__all__ = [
    "OCDFG_END_PREFIX",
    "OCDFG_START_PREFIX",
    "OCDFGModelError",
    "ObjectTrace",
    "ProjectedDfg",
    "end_node",
    "log_object_types",
    "model_activities",
    "object_traces",
    "object_type_counts",
    "project_ocdfg_asset",
    "split_pseudo_node",
    "start_node",
]
