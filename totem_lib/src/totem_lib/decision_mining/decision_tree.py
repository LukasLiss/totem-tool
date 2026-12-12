"""A shallow decision tree whose leaves can be read as rules.

It is a prediction model of its own: the rules shown on the arcs are exactly
how it predicts. It is kept shallow (MAX_DEPTH) so the rules stay short.
"""

from __future__ import annotations

import math
from dataclasses import dataclass
from typing import Dict, List, Optional, Tuple

import numpy as np
import pandas as pd
from sklearn.tree import DecisionTreeClassifier

MAX_DEPTH = 3           # at most 3 conditions per rule, at most 8 rules
MIN_LEAF_SHARE = 0.02   # a rule covers at least 2% of the training rows...
MIN_LEAF_ROWS = 5       # ...and at least 5 rows


@dataclass
class Rule:
    branch: str             # the branch this rule leads to
    conditions: List[str]   # all must hold; empty = "always"
    rows: int               # training rows that match the rule
    confidence: float       # share of those rows that really took `branch`


# column of the tree's input -> (feature, category value or None for a number)
Origin = Dict[str, Tuple[str, Optional[str]]]


def _one_hot(x: pd.DataFrame, categorical: List[str], values: Optional[Dict[str, list]] = None):
    """Numbers stay; every category value becomes its own 0/1 column.

    ``values`` are the category values seen in training; the test rows use the
    same ones (an unseen value gives all zeros).
    """
    if values is None:
        values = {c: sorted(x[c].unique()) for c in categorical}
    columns: Dict[str, pd.Series] = {}
    origin: Origin = {}
    for c in x.columns:
        if c in values:
            for v in values[c]:
                name = f"{c} = {v}"
                columns[name] = (x[c] == v).astype(float)
                origin[name] = (c, v)
        else:
            columns[c] = x[c].astype(float)
            origin[c] = (c, None)
    return pd.DataFrame(columns, index=x.index), values, origin


def _number(x: float) -> str:
    return f"{round(x, 2):g}"


def _conditions_text(path, origin: Origin, has_missing: set) -> List[str]:
    """Turns the splits on a path into short conditions, one per feature."""
    by_feature: Dict[str, list] = {}
    for column, is_left, threshold, missing_here in path:
        by_feature.setdefault(origin[column][0], []).append((column, is_left, threshold, missing_here))

    texts = []
    for feature, splits in by_feature.items():
        category_splits = [s for s in splits if origin[s[0]][1] is not None]
        if category_splits:
            # 0/1 column: left (<= 0.5) = "not this value", right = "this value"
            equal = [origin[s[0]][1] for s in category_splits if not s[1]]
            if equal:
                texts.append(f"{feature} = {equal[0]}")  # implies all the "≠" ones
            else:
                not_equal = ", ".join(origin[s[0]][1] for s in category_splits)
                texts.append(f"{feature} ≠ {not_equal}")
            continue

        # Number: keep the tightest bounds
        upper = min((s[2] for s in splits if s[1]), default=None)      # feature <= upper
        lower = max((s[2] for s in splits if not s[1]), default=None)  # feature > lower
        if lower is not None and upper is not None:
            text = f"{_number(lower)} < {feature} ≤ {_number(upper)}"
        elif upper is not None:
            text = f"{feature} ≤ {_number(upper)}"
        else:
            text = f"{feature} > {_number(lower)}"
        if feature in has_missing and all(s[3] for s in splits):
            text += " (or missing)"
        texts.append(text)
    return texts


class DecisionTreeModel:
    """fit / predict like CatBoost, plus rules()."""

    def __init__(self, categorical: List[str]):
        self.categorical = categorical

    def fit(self, x: pd.DataFrame, y: pd.Series) -> "DecisionTreeModel":
        encoded, self._values, self._origin = _one_hot(x, self.categorical)
        self._columns = list(encoded.columns)
        self._has_missing = {
            c for c in x.columns if c not in self.categorical and x[c].isna().any()
        }
        self._tree = DecisionTreeClassifier(
            max_depth=MAX_DEPTH,
            min_samples_leaf=max(MIN_LEAF_ROWS, math.ceil(MIN_LEAF_SHARE * len(encoded))),
            random_state=0,
        )
        self._tree.fit(encoded, y)
        return self

    def predict(self, x: pd.DataFrame) -> np.ndarray:
        encoded, _, _ = _one_hot(x, self.categorical, self._values)  # training values only
        return self._tree.predict(encoded[self._columns])

    def rules(self) -> List[Rule]:
        """Every leaf as a rule: the conditions on the way to it, and its branch."""
        t = self._tree.tree_
        classes = [str(c) for c in self._tree.classes_]
        rules: List[Rule] = []

        def walk(node: int, path: list) -> None:
            if t.children_left[node] == -1:  # a leaf: one rule
                share = t.value[node][0] / t.value[node][0].sum()
                best = int(np.argmax(share))
                rules.append(Rule(
                    branch=classes[best],
                    conditions=_conditions_text(path, self._origin, self._has_missing),
                    rows=int(t.n_node_samples[node]),
                    confidence=float(share[best]),
                ))
                return
            column = self._columns[t.feature[node]]
            threshold = float(t.threshold[node])
            missing_left = bool(t.missing_go_to_left[node])
            walk(t.children_left[node], path + [(column, True, threshold, missing_left)])
            walk(t.children_right[node], path + [(column, False, threshold, not missing_left)])

        walk(0, [])
        rules.sort(key=lambda r: (r.branch, -r.rows))
        return rules