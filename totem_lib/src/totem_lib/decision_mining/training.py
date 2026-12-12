"""Train and evaluate a model for one decision point.

1. Split the situation table at the cut-off date (train = past, test = future).
2. Prepare the columns and train the chosen model on the training rows:
   CatBoost (more accurate, no rules) or a small decision tree (rules).
3. Predict the test rows and compare with the real branches.
"""

from __future__ import annotations

from dataclasses import dataclass, asdict
from datetime import datetime, timezone

import pandas as pd

from typing import Dict, List, Sequence, Tuple, Optional 
import numpy as np
from sklearn.metrics import accuracy_score, confusion_matrix,f1_score, precision_recall_fscore_support
from .gradient_boosting import catboost_model
from .decision_tree import DecisionTreeModel, Rule

MODELS = ("catboost", "decision_tree")


class UnknownModelError(ValueError):
    """A model name the backend doesn't know."""

class InvalidSplitError(ValueError):
    """The cut-off date is wrong, or leaves nothing to train or test on."""


def cutoff_unix(day: str) -> int:
    """"YYYY-MM-DD" -> unix seconds at midnight UTC, like the frontend."""
    try:
        date = datetime.strptime(day, "%Y-%m-%d")
    except ValueError:
        raise InvalidSplitError(f'"{day}" is not a date like 2024-03-15.') from None
    return int(date.replace(tzinfo=timezone.utc).timestamp())


@dataclass
class Split:
    train: pd.DataFrame  # decided before the cut-off
    test: pd.DataFrame   # arrived on or after it
    running: int         # rows open at the cut-off, left out


def split_at_cutoff(table: pd.DataFrame, cutoff: str) -> Split:
    """Same rule as splitAtCutoff in the frontend (decisionPointRows.ts)."""
    cut = cutoff_unix(cutoff)
    is_train = table["decided"] < cut
    is_test = table["arrived"] >= cut
    is_running = ~(is_train | is_test)
    return Split(
        train=table[is_train].reset_index(drop=True),
        test=table[is_test].reset_index(drop=True),
        running=int(is_running.sum()),
    )


def check_split(split: Split) -> None:
    """Stops before training when the split can't give a useful model."""
    if split.train.empty:
        raise InvalidSplitError("No decisions before the cut-off: pick a later date.")
    if split.test.empty:
        raise InvalidSplitError("No decisions after the cut-off: pick an earlier date.")
    if split.train["branch"].nunique() < 2:
        only = split.train["branch"].iloc[0]
        raise InvalidSplitError(
            f'Before the cut-off every decision went to "{only}": there is nothing to learn.'
        )


def _prepare(columns: pd.DataFrame) -> Tuple[pd.DataFrame, List[str]]:
    """Text columns become categories ("missing" for no value); numbers stay numbers."""
    columns = columns.copy()
    categorical = [c for c in columns.columns if not pd.api.types.is_numeric_dtype(columns[c])]
    for c in categorical:
        columns[c] = columns[c].fillna("missing").astype(str)
    return columns, categorical


def _build_model(model: str, categorical: List[str]):
    if model == "catboost":
        return catboost_model(categorical)
    if model == "decision_tree":
        return DecisionTreeModel(categorical)
    raise UnknownModelError(f'Unknown model "{model}".')


@dataclass
class TrainingResult:
    model: str                    # "catboost" or "decision_tree"
    features: List[str]
    branches: List[str]           # order of the confusion matrix rows/columns
    train_rows: int
    test_rows: int
    running_rows: int
    accuracy: float
    macro_f1: float
    baseline_branch: str          # most common branch in training
    baseline_accuracy: float      # accuracy of always guessing it
    per_branch: List[Dict]        # branch, precision, recall, f1, support
    confusion_matrix: List[List[int]]  # [actual][predicted]
    rules: Optional[List[Rule]]   # only for the decision tree; None for CatBoost

    def to_dict(self) -> dict:
        return asdict(self)


def train_and_evaluate(
    table: pd.DataFrame, features: Sequence[str], model: str, cutoff: str
) -> TrainingResult:
    """Trains on the rows decided before ``cutoff``, tests on those arriving after it."""
    if model not in MODELS:
        raise UnknownModelError(f'Unknown model "{model}".')
    features = list(features)
    split = split_at_cutoff(table, cutoff)
    check_split(split)

    x_train, categorical = _prepare(split.train[features])
    x_test, _ = _prepare(split.test[features])
    y_train = split.train["branch"].astype(str)
    y_test = split.test["branch"].astype(str)

    classifier = _build_model(model, categorical)
    classifier.fit(x_train, y_train)
    predicted = np.asarray(classifier.predict(x_test)).ravel().astype(str)  # CatBoost returns a column

    branches = sorted(set(y_train) | set(y_test))
    precision, recall, f1, support = precision_recall_fscore_support(
        y_test, predicted, labels=branches, zero_division=0
    )
    baseline = str(y_train.mode()[0])

    return TrainingResult(
        model=model,
        features=features,
        branches=branches,
        train_rows=len(split.train),
        test_rows=len(split.test),
        running_rows=split.running,
        accuracy=float(accuracy_score(y_test, predicted)),
        # Average over the branches that occur in test: a branch with no
        # test rows has no F1 and shouldn't pull the average down
        macro_f1=float(f1_score(y_test, predicted, labels=sorted(set(y_test)),
                                average="macro", zero_division=0)),
        baseline_branch=baseline,
        baseline_accuracy=float((y_test == baseline).mean()),
        per_branch=[
            {"branch": b, "precision": float(p), "recall": float(r), "f1": float(f), "support": int(s)}
            for b, p, r, f, s in zip(branches, precision, recall, f1, support)
        ],
        confusion_matrix=confusion_matrix(y_test, predicted, labels=branches).tolist(),
        rules=classifier.rules() if model == "decision_tree" else None,
    )