"""
LLM-as-a-judge for answers whose wording varies.

The judge sees the question, reference facts computed from the data (what a
correct answer must state, and what it must not claim), and the answer. It is
strict about the facts and lenient about wording, units, rounding and the
spelling of activity names. The rubric is fixed here, before any labelling,
so it does not drift with the results (Shankar et al. 2024).

The judge is optional: without ``--judge-model`` every :class:`Judged` check is
skipped. Pick a judge from another model family than the models under test
(self-preference bias, Zheng et al. 2023), and validate it against human labels
with ``judge_validation.py`` before trusting its verdicts.
"""

from __future__ import annotations

import json
import re
import threading
from dataclasses import dataclass, field
from typing import Any, Callable, Dict, Optional, Union

from .scorers import Check

RUBRIC_VERSION = 2  # 1: required facts only (pilot); 2: required / context / forbidden split
JUDGE_SYSTEM = """You grade answers of a process-mining assistant against reference facts that were computed directly from the event log.

Rules:
- The answer is CORRECT only if it states every REQUIRED fact and makes none of the FORBIDDEN claims.
- CONTEXT facts are not required. Use them only to check numbers or claims the answer happens to make: a contradiction is an error, an omission is not.
- A required fact must be asserted, not merely suggested, guessed or offered as one of several possibilities.
- Be lenient about wording, formatting, units (days vs hours) and rounding (within 2% or the stated precision), and about how activity or object type names are written (case, spaces, underscores, quotes).
- Be strict about the facts themselves: a different activity pair, object type, entity or number is wrong, and so is hedging between several candidates when one is required.
- Extra correct detail is fine. Extra claims that contradict the reference are not.
- Judge only the final answer text; ignore whether you would have answered differently.

Reply with JSON only, no prose: {"verdict": "correct" | "incorrect", "reason": "<one sentence>"}"""

Text = Union[str, Callable[[Any], str]]


class Judge:
    """Calls a model through the app's own provider adapters (any provider works)."""

    def __init__(self, provider: str, model: str, key: str, price: Optional[Dict[str, float]] = None):
        self._spec = (provider, key)
        self._provider = None  # built on first use: the runner sets up Django after parsing arguments
        self.model = model
        self.price = price
        self.lock = threading.Lock()
        self.cost_usd = 0.0
        self.calls = 0

    def provider(self):
        with self.lock:
            if self._provider is None:
                from assistant.providers import get_provider

                self._provider = get_provider(self._spec[0], self._spec[1], model=self.model)
                if hasattr(self._provider, "effort"):
                    self._provider.effort = "medium"
            return self._provider

    def grade(self, question: str, required: str, forbidden: str, answer: str, context: str = "") -> Dict[str, Any]:
        user = (
            f"<question>\n{question}\n</question>\n\n<required_facts>\n{required}\n</required_facts>\n\n"
            f"<context_facts>\n{context or '(none)'}\n</context_facts>\n\n"
            f"<forbidden_claims>\n{forbidden or '(none)'}\n</forbidden_claims>\n\n<answer>\n{answer or '(empty answer)'}\n</answer>"
        )
        final = None
        for ev in self.provider().stream(JUDGE_SYSTEM, [{"role": "user", "content": [{"type": "text", "text": user}]}], []):
            if ev["type"] == "message":
                final = ev
        text = "".join(b.get("text", "") for b in (final or {}).get("message", {}).get("content", []) if b.get("type") == "text")
        with self.lock:
            self.calls += 1
            if self.price and final:
                from .runner import cost_usd

                self.cost_usd += cost_usd(self.model, final.get("usage") or {})
        return parse_verdict(text)


def parse_verdict(text: str) -> Dict[str, Any]:
    m = re.search(r"\{.*\}", text or "", re.S)
    try:
        data = json.loads(m.group(0)) if m else {}
    except ValueError:
        data = {}
    verdict = str(data.get("verdict", "")).lower()
    if verdict not in ("correct", "incorrect"):
        return {"verdict": "unparseable", "reason": (text or "")[:200]}
    return {"verdict": verdict, "reason": str(data.get("reason", ""))[:300]}


JUDGE: Optional[Judge] = None  # set by the runner when --judge-model is given


@dataclass
class Judged(Check):
    """The LLM judge's verdict on the final answer. Skipped without a judge."""

    required: Text = ""
    forbidden: Text = ""
    context: Text = field(default="", kw_only=True)  # facts to check numbers against; not required
    label: str = field(default="Judge", kw_only=True)

    def texts(self, truth) -> Dict[str, str]:
        get = lambda v: v(truth) if callable(v) else v  # noqa: E731
        return {"required": get(self.required), "forbidden": get(self.forbidden), "context": get(self.context)}

    def run(self, turn, truth):
        if JUDGE is None:
            return None, "no judge configured"
        t = self.texts(truth)
        result = JUDGE.grade(turn.get("prompt", ""), t["required"], t["forbidden"], turn.get("text", ""), context=t["context"])
        turn.setdefault("judgements", []).append({"check": self.name(), **result})
        if result["verdict"] == "unparseable":
            return False, f"judge reply unparseable: {result['reason']}"
        return result["verdict"] == "correct", f"judge: {result['verdict']} - {result['reason']}"
