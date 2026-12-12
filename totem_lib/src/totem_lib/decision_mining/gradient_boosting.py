"""Gradient boosting with CatBoost: hundreds of small trees added together.

Usually more accurate than one tree, but it can't be read as rules.
"""

from __future__ import annotations

from typing import List

from catboost import CatBoostClassifier


def catboost_model(categorical: List[str]) -> CatBoostClassifier:
    return CatBoostClassifier(
        iterations=500,              # number of trees
        loss_function="MultiClass",  # works for 2 branches or more
        cat_features=categorical,    # CatBoost handles text columns itself
        random_seed=0,               # same data -> same model
        verbose=False,
        allow_writing_files=False,   # otherwise it writes a catboost_info folder
    )