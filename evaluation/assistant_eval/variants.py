"""
The agent components the paper varies, besides the model.

**Prompt strategies** (system prompt), from least to most engineered:

* ``zero_shot``  - role, the approval rule and the UI-element catalog; nothing else.
* ``domain``     - zero-shot plus domain knowledge: OCPM concepts, the event-log
  data model, how the standard measures are defined, and the product reference.
* ``one_shot``   - domain plus one worked example (a tool-using answer).
* ``few_shot``   - domain plus three worked examples.
* ``production`` - the prompt the app ships (``assistant.prompts``): domain
  knowledge plus the rules added while testing (grounding, exact names, median as
  the default delay measure, approval honesty, dashboard guidance, ...).

The worked examples use a fictional hospital log so they cannot leak an answer
of a benchmark task.

**Harnesses** (what the model can do):

* ``mcp``     - the app's tool layer: analysis tools, read-only SQL, approval-gated
  dashboard changes and browser actions (the production setup).
* ``sql``     - text-to-SQL: only ``list_event_logs``, ``get_log_overview`` and
  ``query_event_log`` for analysis (the change and browser tools are kept, so
  action tasks stay possible).
* ``context`` - no tools at all; a text summary of the selected log (counts,
  object types, activities, time range, columns) is put into the system prompt,
  as when a user pastes a log summary into a chat assistant.

Code execution and computer use are not implemented: see ``PAPER_EVAL.md``.
"""

from __future__ import annotations

import json
from typing import Any, Callable, Dict, FrozenSet, Optional

PROMPTS = ("zero_shot", "domain", "one_shot", "few_shot", "production")
HARNESSES = ("mcp", "sql", "context")

_ZERO_SHOT = """You are the assistant built into TOTeM, an object-centric process mining tool. Help the user with their event logs and with using the tool.
In act mode, changes to dashboards are proposals that the user approves or declines; you are told the outcome afterwards."""

_DOMAIN = """# Domain knowledge
Object-centric process mining (OCPM) analyses event logs in which one event can involve several objects of different types (an order, its items, a package, a vehicle), instead of forcing every event into a single case.

Event-log data model (DuckDB tables, read with query_event_log):
- events(event_id, activity, timestamp_unix, ...attributes)        one row per event; timestamps are Unix seconds, UTC
- objects(obj_id, obj_type, ...attributes)                          one row per object; attributes are often stored as text
- event_object(event_id, obj_id, qualifier)                         which objects an event involves (and in what role)
- object_attribute_history, object_relations                        attribute changes over time, object-to-object links

Standard measures:
- Directly-follows relation of an object type: for each object, sort its events by time; consecutive activities a -> b form a pair. The waiting time of a pair is the time between the two events.
- A bottleneck is a directly-follows pair with a long waiting time; the typical (median) wait is the usual measure, the total wait across objects shows the overall impact.
- Lifecycle (throughput time) of an object: time from its first to its last event. Compare object types by the mean or median lifecycle.
- A variant is a distinct way the process runs for one object (with its related objects); variant frequency shows how standardised the process is.
- An OC-DFG (object-centric directly-follows graph) shows the directly-follows relations of the selected object types as a process map.
- TOTeM models describe temporal and cardinality relations between object types; an OCCN (object-centric causal net) is a discovered process model."""

_EXAMPLES = [
    """## Example 1
User (hospital log selected): Where do patients wait the longest?
Assistant calls get_log_overview -> object types Patient, LabSample, Doctor; activities include Register, Triage, Blood Test, Consultation, Discharge.
Assistant calls get_directly_follows(object_type="Patient") -> pairs with frequency and waiting times; the longest median waits: Triage -> Consultation median 3.2 h (4,120 patients); Blood Test -> Consultation median 1.1 h; Register -> Triage median 0.3 h.
Assistant: Patients wait longest between **Triage** and **Consultation**: a median of 3.2 hours, for 4,120 patients. The next longest wait, Blood Test -> Consultation, is far shorter (1.1 h).""",
    """## Example 2
User: Which two object types live longest, and show me a process map of them.
Assistant calls query_event_log(sql="SELECT o.obj_type, avg(t.span)/86400 AS days FROM (SELECT eo.obj_id, max(e.timestamp_unix)-min(e.timestamp_unix) AS span FROM event_object eo JOIN events e USING (event_id) GROUP BY 1) t JOIN objects o USING (obj_id) GROUP BY 1 ORDER BY days DESC") -> Doctor 212.4, Ward 198.0, Patient 5.6, LabSample 0.4.
Assistant calls create_dashboard(name="Doctors and wards", components=[{component_name: "NewOCDFGComponent", x: 0, y: 0, w: 12, h: 8, filter: {object_types: ["Doctor", "Ward"]}}]).
Assistant: **Doctor** (212.4 days on average) and **Ward** (198.0 days) have the longest lifecycles. I proposed a dashboard with a process map of just these two types; it appears once you approve it.""",
    """## Example 3
User: Build a dashboard with the number of patients and lab tests per day.
Assistant calls query_event_log(sql="SELECT count(*) AS value FROM objects WHERE obj_type = 'Patient'") -> 4,812.
Assistant calls query_event_log(sql="SELECT strftime(to_timestamp(timestamp_unix), '%Y-%m-%d') AS day, count(*) AS tests FROM events WHERE activity = 'Blood Test' GROUP BY 1 ORDER BY 1") -> 90 rows.
Assistant calls create_dashboard(name="Patients and tests", components=[{component_name: "KpiComponent", x: 0, y: 0, w: 3, h: 2, props: {title: "Patients", query: "SELECT count(*) AS value FROM objects WHERE obj_type = 'Patient'"}}, {component_name: "BarChartComponent", x: 0, y: 2, w: 12, h: 6, props: {title: "Blood tests per day", query: "...", label_column: "day", value_column: "tests"}}]).
Assistant: I proposed a dashboard "Patients and tests" with a KPI tile (4,812 patients) and a bar chart of blood tests per day. Nothing is created until you approve it.""",
]


def _tour_catalog(mode: str) -> str:
    if mode != "teach":
        return ""
    from assistant.prompts import TOUR_TARGETS

    return "# UI elements for start_tour (tour_id: what it is)\n" + "\n".join(f"- {k}: {v}" for k, v in TOUR_TARGETS.items())


def _reference() -> str:
    from assistant.prompts import _knowledge

    text = _knowledge()
    return "# Product reference\n" + text if text else ""


def system_prompt(variant: str, mode: str) -> str:
    """The system prompt of a prompt strategy for a chat mode."""
    if variant == "production":
        from assistant.prompts import build_system_prompt

        return build_system_prompt(mode)
    if variant not in PROMPTS:
        raise ValueError(f"unknown prompt variant {variant!r}; choose from {', '.join(PROMPTS)}")
    parts = [_ZERO_SHOT]
    if variant != "zero_shot":
        parts.append(_DOMAIN)
        parts.append(_reference())
    if variant == "one_shot":
        parts.append("# Worked example\n" + _EXAMPLES[0])
    elif variant == "few_shot":
        parts.append("# Worked examples\n" + "\n\n".join(_EXAMPLES))
    parts.append(_tour_catalog(mode))
    return "\n\n".join(p.strip() for p in parts if p.strip())


# Analysis tools a text-to-SQL agent keeps; change and browser tools stay in every harness but context.
_SQL_TOOLS = frozenset({"list_event_logs", "get_log_overview", "query_event_log"})


def tool_names(harness: str) -> Optional[FrozenSet[str]]:
    """Tools offered in a harness (None = all of the mode's tools)."""
    from mcp_server.server import TOOLS, ToolKind

    if harness == "mcp":
        return None
    if harness == "sql":
        return _SQL_TOOLS | frozenset(t.name for t in TOOLS if t.kind is not ToolKind.READ)
    if harness == "context":
        return frozenset()
    raise ValueError(f"unknown harness {harness!r}; choose from {', '.join(HARNESSES)}")


def log_summary(user: Any, file_id: Optional[int]) -> str:
    """What the context harness pastes into the prompt: the selected log's overview."""
    if file_id is None:
        return "No event log is selected."
    from mcp_server.server import ToolContext, call_tool

    overview = call_tool("get_log_overview", {}, ToolContext(user=user, active_file_id=file_id))
    return json.dumps(overview, default=str)[:12000]


def overrides_for(prompt: str, harness: str, mode: str, user: Any, file_id: Optional[int]):
    """The TurnOverrides that put one (prompt, harness) configuration into effect."""
    from assistant.harness import TurnOverrides

    system = system_prompt(prompt, mode)
    if harness == "context":
        system += (
            "\n\n# This configuration has no tools\n"
            "Answer from the summary of the selected event log below. You cannot run queries, change dashboards "
            "or switch views; say so when a request needs that.\n<log_summary>\n" + log_summary(user, file_id) + "\n</log_summary>"
        )
    return TurnOverrides(system_prompt=system, tool_names=tool_names(harness))


Factory = Callable[[str, str, str, Any, Optional[int]], Any]
DESCRIPTIONS: Dict[str, str] = {
    "zero_shot": "role and approval rule only",
    "domain": "plus OCPM domain knowledge and product reference",
    "one_shot": "domain plus one worked example",
    "few_shot": "domain plus three worked examples",
    "production": "the shipped prompt (domain plus rules learned in testing)",
    "mcp": "MCP tool layer (analysis tools, SQL, approval-gated changes)",
    "sql": "text-to-SQL only (overview + read-only SQL; change tools kept)",
    "context": "no tools; log summary pasted into the prompt",
}
