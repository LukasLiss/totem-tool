"""Projecting a stored OC-DFG model onto its object types.

An OC-DFG is a layered arrangement of directly-follows graphs, one per object
type, sharing their activity nodes. Conformance checking decomposes it back
into those layers: each object type is checked on its own and the deviations
are recombined on the picture afterwards.

This module is the first half of that decomposition (Park, Adams & van der
Aalst, *Conformance Checking and Performance Analysis Using Object-Centric
Directly-Follows Graphs*, §4.1). For an object type ``ot`` the projected DFG
holds

- the activities touching an edge of type ``ot``,
- the pseudo nodes ``__start__:ot`` and ``__end__:ot``, and
- the edges ``{(s, t) | (ot, s, t) in edges}``.

The input is the canonical ``schema: "ocdfg"`` asset (see
docs/MODEL_EDITORS.md), which is purely structural: it carries no frequencies.
A conformance check against it is therefore "does this arc exist for this
object type", never "is this arc frequent enough".
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Dict, FrozenSet, Mapping, Sequence, Tuple

# The pseudo-node spelling of the stored asset format. This module is the one
# place that defines it; ``backend/api/asset_formats.py`` imports these rather
# than spelling them a second time.
OCDFG_START_PREFIX = "__start__:"
OCDFG_END_PREFIX = "__end__:"


class OCDFGModelError(ValueError):
    """A stored OC-DFG model cannot be used for conformance checking."""


def start_node(object_type: str) -> str:
    """The start pseudo node of ``object_type``."""
    return f"{OCDFG_START_PREFIX}{object_type}"


def end_node(object_type: str) -> str:
    """The end pseudo node of ``object_type``."""
    return f"{OCDFG_END_PREFIX}{object_type}"


def split_pseudo_node(node: str):
    """``(role, object_type)`` for a pseudo node, ``(None, None)`` otherwise."""
    if node.startswith(OCDFG_START_PREFIX):
        return "start", node[len(OCDFG_START_PREFIX):]
    if node.startswith(OCDFG_END_PREFIX):
        return "end", node[len(OCDFG_END_PREFIX):]
    return None, None


@dataclass(frozen=True)
class ProjectedDfg:
    """One object type's layer of an OC-DFG, as a directly-follows graph.

    ``edges`` are the directly-follows pairs; ``successors`` is the same
    relation indexed for the alignment search, with every target sorted so
    that model moves are enumerated in a stable order (optimal alignments are
    not unique, and the drawn picture depends on which one is chosen).
    """

    object_type: str
    activities: Tuple[str, ...]
    edges: FrozenSet[Tuple[str, str]]
    start_node: str
    end_node: str
    successors: Mapping[str, Tuple[str, ...]] = field(default_factory=dict, compare=False)

    def __post_init__(self):
        if not self.successors:
            index: Dict[str, list] = {}
            for source, target in self.edges:
                index.setdefault(source, []).append(target)
            frozen = {node: tuple(sorted(targets)) for node, targets in index.items()}
            object.__setattr__(self, "successors", frozen)

    @property
    def nodes(self) -> Tuple[str, ...]:
        """Every node of the layer: activities plus the two pseudo nodes."""
        return (self.start_node,) + self.activities + (self.end_node,)

    def has_edge(self, source: str, target: str) -> bool:
        return (source, target) in self.edges

    def successors_of(self, node: str) -> Tuple[str, ...]:
        return self.successors.get(node, ())

    def is_empty(self) -> bool:
        """True when the layer has no edges at all, so nothing can be replayed."""
        return not self.edges


def _text(value) -> str:
    return value.strip() if isinstance(value, str) and value.strip() else ""


def project_ocdfg_asset(
    asset_content: Mapping,
    object_types: Sequence[str] = None,
) -> Dict[str, ProjectedDfg]:
    """Split a stored OC-DFG asset into one :class:`ProjectedDfg` per object type.

    ``object_types`` restricts the result to those types (unknown names are
    ignored); ``None`` projects every type the model declares. A type the
    model declares but no edge mentions still gets an entry, with no edges —
    the caller reports it rather than silently dropping it.

    Raises :class:`OCDFGModelError` if the asset is not a usable OC-DFG. The
    backend validates the asset first (``validate_ocdfg_asset_dict``), but the
    library is used directly by tests and must not trust its input either.
    """
    if not isinstance(asset_content, Mapping):
        raise OCDFGModelError("OC-DFG model must be a JSON object.")
    if asset_content.get("schema") != "ocdfg":
        raise OCDFGModelError('OC-DFG model must declare "schema": "ocdfg".')
    if asset_content.get("version") != 1:
        raise OCDFGModelError("Unsupported OC-DFG schema version.")

    declared_types = asset_content.get("object_types")
    if not isinstance(declared_types, list):
        raise OCDFGModelError('"object_types" must be a list.')
    type_names = []
    for entry in declared_types:
        name = _text(entry)
        if not name:
            raise OCDFGModelError("Every object type needs a non-empty name.")
        if name not in type_names:
            type_names.append(name)

    declared_activities = asset_content.get("activities")
    if not isinstance(declared_activities, list):
        raise OCDFGModelError('"activities" must be a list.')
    known_activities = {name for name in (_text(a) for a in declared_activities) if name}

    raw_edges = asset_content.get("edges", [])
    if not isinstance(raw_edges, list):
        raise OCDFGModelError('"edges" must be a list.')

    wanted = set(type_names) if object_types is None else {
        name for name in object_types if name in set(type_names)
    }

    edges_by_type: Dict[str, set] = {name: set() for name in type_names if name in wanted}
    activities_by_type: Dict[str, set] = {name: set() for name in type_names if name in wanted}

    for index, edge in enumerate(raw_edges):
        if not isinstance(edge, Mapping):
            raise OCDFGModelError(f"Edge #{index + 1} must be an object.")
        object_type = _text(edge.get("object_type"))
        if object_type not in edges_by_type:
            # Either an unknown type (the backend validator rejects those) or
            # one the caller filtered out. Both are simply not our layer.
            continue
        source = _text(edge.get("source"))
        target = _text(edge.get("target"))
        if not source or not target:
            raise OCDFGModelError(f"Edge #{index + 1} needs a source and a target.")

        for endpoint in (source, target):
            role, endpoint_type = split_pseudo_node(endpoint)
            if role is None:
                if endpoint not in known_activities:
                    raise OCDFGModelError(
                        f'Edge #{index + 1} references unknown activity "{endpoint}".'
                    )
                activities_by_type[object_type].add(endpoint)
            elif endpoint_type != object_type:
                raise OCDFGModelError(
                    f'Edge #{index + 1} of object type "{object_type}" references '
                    f'the {role} node of "{endpoint_type}".'
                )
        edges_by_type[object_type].add((source, target))

    return {
        object_type: ProjectedDfg(
            object_type=object_type,
            activities=tuple(sorted(activities_by_type[object_type])),
            edges=frozenset(edges_by_type[object_type]),
            start_node=start_node(object_type),
            end_node=end_node(object_type),
        )
        for object_type in sorted(edges_by_type)
    }


def model_activities(asset_content: Mapping) -> FrozenSet[str]:
    """Every activity the model declares, regardless of object type."""
    declared = asset_content.get("activities") if isinstance(asset_content, Mapping) else None
    if not isinstance(declared, list):
        return frozenset()
    return frozenset(name for name in (_text(a) for a in declared) if name)
