"""The discovery parameters reach the discovery steps they belong to.

``DiscoveryParameters`` bundles every discovery threshold so that the backend
(and the frontend dialog behind it) can set them. These tests check that the
values are not just stored but used by the factories.
"""

import pytest

from totem_lib.simulation.simulation import (
    DiscoveryParameters,
    OCProcessAreaSimulationModel,
)
from totem_lib.simulation.utils.state_space import StateConfig

from .test_advanced_simulation_entrypoint import _process_area, _raw_order_log


def test_defaults_match_the_discovery_functions():
    params = DiscoveryParameters()
    default_state = StateConfig()
    assert params.constraint_support_threshold == 0.8
    assert params.calendar_cluster_threshold == 0.5
    assert params.state_suffix_length == default_state.suffix_length
    assert params.state_group_cap == default_state.group_cap
    assert params.state_min_support == default_state.min_support


def test_from_dict_fills_missing_and_none_with_defaults_and_casts():
    params = DiscoveryParameters.from_dict(
        {"constraint_support_threshold": "0.7", "state_group_cap": None}
    )
    assert params.constraint_support_threshold == 0.7
    assert params.state_group_cap == DiscoveryParameters().state_group_cap
    assert DiscoveryParameters.from_dict(None).to_dict() == DiscoveryParameters().to_dict()


def test_unknown_parameter_is_rejected():
    with pytest.raises(ValueError):
        DiscoveryParameters(not_a_parameter=1)


def test_advanced_factory_uses_the_state_space_parameters():
    params = DiscoveryParameters(
        state_suffix_length=2, state_group_cap=1, state_min_support=7
    )
    model = OCProcessAreaSimulationModel.for_advanced_simulation(
        _raw_order_log(), _process_area(), discovery_params=params
    )
    config = model.playout_strategy.state_space_model.config
    assert (config.suffix_length, config.group_cap, config.min_support) == (2, 1, 7)


def test_calendar_thresholds_reach_the_calendar_discovery():
    """With an unreachable event threshold no Worker is reliably observed, so the
    type falls back to one pooled pattern without members."""
    default = OCProcessAreaSimulationModel.for_advanced_simulation(
        _raw_order_log(n_cases=90), _process_area()
    )
    assert any(p["member_ids"] for p in default.shift_patterns["Worker"])

    strict = OCProcessAreaSimulationModel.for_advanced_simulation(
        _raw_order_log(n_cases=90),
        _process_area(),
        discovery_params=DiscoveryParameters(calendar_min_resource_events=10**9),
    )
    patterns = strict.shift_patterns["Worker"]
    assert len(patterns) == 1 and patterns[0]["member_ids"] == []


def test_constraint_support_threshold_reaches_the_constraint_discovery():
    """A support threshold above 1 can never be met, so no constraint is mined."""
    model = OCProcessAreaSimulationModel.for_simple_simulation(
        _raw_order_log(n_cases=90),
        _process_area(),
        discovery_params=DiscoveryParameters(constraint_support_threshold=1.01),
    )
    assert all(not c for c in model.resource_constraints.values())
    assert not model.fallback_constraints


def test_pair_execution_floors_reach_the_constraint_discovery():
    """m_ex is set separately per arrival unit and for the fallback."""
    log, area = _raw_order_log(n_cases=90), _process_area()
    default = OCProcessAreaSimulationModel.for_simple_simulation(log, area)
    assert default.fallback_constraints
    assert any(default.resource_constraints.values())

    no_fallback = OCProcessAreaSimulationModel.for_simple_simulation(
        log,
        area,
        discovery_params=DiscoveryParameters(
            constraint_fallback_min_pair_executions=10**9
        ),
    )
    assert not no_fallback.fallback_constraints
    # Keys are Variant objects, new per build, so compare the mined sets.
    assert list(no_fallback.resource_constraints.values()) == list(
        default.resource_constraints.values()
    )

    no_per_unit = OCProcessAreaSimulationModel.for_simple_simulation(
        log,
        area,
        discovery_params=DiscoveryParameters(constraint_min_pair_executions=10**9),
    )
    assert all(not c for c in no_per_unit.resource_constraints.values())
    assert no_per_unit.fallback_constraints == default.fallback_constraints
