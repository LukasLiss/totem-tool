"""Shared helpers: Parquet storage, splits, case-centric CSV <-> OCEL, executions.

Logs are stored as Parquet tables because the JSON importer drops event
attributes (the ``process_area_resources`` of filtered and simulated logs).
"""

import json
from pathlib import Path

import pandas as pd
import polars as pl

from totem_lib import ObjectCentricEventLog
from totem_lib.ocel.ocel import OBJECT_ATTRIBUTE_SCHEMA
from totem_lib.simulation.utils.process_area import ProcessArea

from . import config

UNKNOWN_ROLE = "UNKNOWN"
# What AgentSimulator ("artificial") and Simod ("NOT_SET") put in place of a
# missing resource.
TOOL_MISSING_RESOURCES = ["artificial", "NOT_SET"]


def save_ocel(ocel: ObjectCentricEventLog, path: Path) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    for table in ("events", "objects", "object_attributes"):
        getattr(ocel, table).write_parquet(f"{path}.{table}.parquet")


def load_ocel(path: Path) -> ObjectCentricEventLog:
    attributes = Path(f"{path}.object_attributes.parquet")
    return ObjectCentricEventLog(
        pl.read_parquet(f"{path}.events.parquet"),
        pl.read_parquet(f"{path}.objects.parquet"),
        (
            pl.read_parquet(attributes)
            if attributes.exists()
            else pl.DataFrame(schema=OBJECT_ATTRIBUTE_SCHEMA)
        ),
    )


def results_dir(log: str, scenario: str, model: str) -> Path:
    return config.RESULTS_DIR / log / scenario / model


# --- Splits -------------------------------------------------------------------


class Split:
    """Train/test split of one scenario in ``data/splits/<log>/<scenario>/``:
    ``train``/``test`` Parquet logs and ``split.json`` (split point, test end,
    resource types and pool, complete-cases flag, roles, statistics)."""

    def __init__(self, log: str, scenario: str, object_centric: bool):
        self.log = log
        self.scenario = scenario
        self.object_centric = object_centric
        self.dir = config.SPLITS_DIR / log / scenario
        self.label = f"{log}/{scenario}"
        if object_centric:
            spec = config.OCEL_LOGS[log]["scenarios"][scenario]
            self.object_types, self.activities, self.resource_types = spec
        else:
            self.object_types, self.activities, self.resource_types = (
                (config.CASE_TYPE,),
                None,
                None,
            )
        self._meta = None

    @property
    def meta(self) -> dict:
        if self._meta is None:
            self._meta = json.loads((self.dir / "split.json").read_text())
        return self._meta

    def save(self, train, test, meta: dict) -> None:
        save_ocel(train, self.dir / "train")
        save_ocel(test, self.dir / "test")
        (self.dir / "split.json").write_text(json.dumps(meta, indent=2))
        self._meta = meta

    def train(self) -> ObjectCentricEventLog:
        return load_ocel(self.dir / "train")

    def test(self) -> ObjectCentricEventLog:
        return load_ocel(self.dir / "test")

    def area(self, ocel, resource_types=None) -> ProcessArea:
        """The scenario's process area; resource types default to the split's."""
        activities = self.activities
        if activities is None:
            activities = ocel.events.get_column("_activity").unique().sort()
        if resource_types is None:
            resource_types = self.meta["resource_types"]
        return ProcessArea(
            list(self.object_types), list(activities), list(resource_types)
        )

    def filtered_test(self) -> tuple[ObjectCentricEventLog, dict]:
        """Test log filtered to the process area, and its object type map."""
        test = self.test()
        return test.filter_by_process_area(self.area(test)), test.obj_type_map

    def results_dir(self, model: str) -> Path:
        return results_dir(self.log, self.scenario, model)


def all_splits() -> list[Split]:
    return [
        Split(log, scenario, True)
        for log, spec in config.OCEL_LOGS.items()
        for scenario in spec["scenarios"]
    ] + [Split(log, "entire", False) for log in config.CASE_CENTRIC_LOGS]


# --- Case-centric logs --------------------------------------------------------


def read_case_centric_csv(path: Path, columns: dict) -> pl.DataFrame:
    """Case, activity, resource and end time (Unix seconds) of a CSV log.

    Timestamps are parsed with pandas because the files mix fractional and
    whole seconds.
    """
    df = pd.read_csv(path, dtype={columns["case"]: str, columns["resource"]: str})
    end = pd.to_datetime(df[columns["end"]], utc=True, format="mixed")
    epoch = pd.Timestamp("1970-01-01", tz="UTC")
    return pl.DataFrame(
        {
            "case": df[columns["case"]].astype(str).to_list(),
            "activity": df[columns["activity"]].astype(str).to_list(),
            "resource": [None if pd.isna(r) else r for r in df[columns["resource"]]],
            "end": ((end - epoch) // pd.Timedelta(seconds=1)).to_list(),
        }
    )


def case_centric_to_ocel(
    df: pl.DataFrame, roles: dict[str, str], id_prefix: str, filtered: bool = False
) -> ObjectCentricEventLog:
    """One ``Case`` object per case. Resources become objects typed by role, or
    with ``filtered`` the ``process_area_resources`` attribute (the form of a
    filtered log)."""
    df = df.sort(["end", "case"])
    cases = [f"case_{c}" for c in df.get_column("case").to_list()]
    resources = df.get_column("resource").to_list()
    extra = {}
    if filtered:
        objects_col = [[c] for c in cases]
        qualifiers_col = [["case"]] * len(cases)
        extra["_attributes"] = [
            json.dumps({"process_area_resources": [r] if r is not None else []})
            for r in resources
        ]
        resource_objects = []
    else:
        objects_col = [
            [c] + ([r] if r is not None else [])
            for c, r in zip(cases, resources, strict=True)
        ]
        qualifiers_col = [
            ["case"] + (["resource"] if r is not None else []) for r in resources
        ]
        resource_objects = sorted({r for r in resources if r is not None})
    events = pl.DataFrame(
        {
            "_eventId": [f"{id_prefix}{i:07d}" for i in range(df.height)],
            "_activity": df.get_column("activity"),
            "_timestampUnix": df.get_column("end").cast(pl.Int64),
            "_objects": pl.Series(objects_col, dtype=pl.List(pl.Utf8)),
            "_qualifiers": pl.Series(qualifiers_col, dtype=pl.List(pl.Utf8)),
            **extra,
        }
    )
    case_ids = sorted(set(cases))
    object_ids = case_ids + resource_objects
    objects = pl.DataFrame(
        {
            "_objId": object_ids,
            "_objType": [config.CASE_TYPE] * len(case_ids)
            + [roles[r] for r in resource_objects],
            "_targetObjects": pl.Series([[]] * len(object_ids), dtype=pl.List(pl.Utf8)),
            "_qualifiers": pl.Series([[]] * len(object_ids), dtype=pl.List(pl.Utf8)),
        }
    )
    return ObjectCentricEventLog(events, objects)


def load_case_centric_simulation(path: Path, columns: dict, roles: dict[str, str]):
    """A simulator's CSV as filtered OCEL plus resource type map. The tools'
    placeholders for a missing resource (also with a suffix, such as
    ``artificial_<activity>``) become no resource. Numeric ids written back as
    floats (``11254.0``) are mapped to their original id. Resources missing
    from ``roles`` are typed ``UNKNOWN``."""
    resource = pl.col("resource")
    as_int = resource.str.replace(r"^(\d+)\.0$", "$1")
    df = read_case_centric_csv(path, columns).with_columns(
        pl.when(
            pl.any_horizontal(
                [resource.str.starts_with(p) for p in TOOL_MISSING_RESOURCES]
            )
        )
        .then(None)
        .when(~resource.is_in(list(roles)) & as_int.is_in(list(roles)))
        .then(as_int)
        .otherwise(resource)
        .alias("resource")
    )
    known = set(df.get_column("resource").drop_nulls())
    type_map = {r: roles.get(r, UNKNOWN_ROLE) for r in known}
    return case_centric_to_ocel(df, roles, "sim", filtered=True), type_map


# --- Executions ---------------------------------------------------------------


def with_events(ocel: ObjectCentricEventLog, events: pl.DataFrame):
    """A log with the given events and only the objects they reference
    (o2o relations and attribute snapshots restricted accordingly)."""
    referenced = set(events.get_column("_objects").explode().drop_nulls().to_list())
    objects = ocel.objects.filter(pl.col("_objId").is_in(referenced))
    if "_targetObjects" in objects.columns:
        targets, qualifiers = [], []
        for row in objects.select(["_targetObjects", "_qualifiers"]).iter_rows():
            pairs = [
                (t, q)
                for t, q in zip(row[0] or [], row[1] or [], strict=False)
                if t in referenced
            ]
            targets.append([t for t, _ in pairs])
            qualifiers.append([q for _, q in pairs])
        objects = objects.with_columns(
            pl.Series("_targetObjects", targets, dtype=pl.List(pl.Utf8)),
            pl.Series("_qualifiers", qualifiers, dtype=pl.List(pl.Utf8)),
        )
    object_attributes = ocel.object_attributes.filter(
        pl.col("_objId").is_in(referenced)
    )
    return ObjectCentricEventLog(events, objects, object_attributes)


def components(object_lists) -> dict[str, int]:
    """Connected component id per object, linking objects listed together."""
    parent: dict[str, str] = {}

    def find(x):
        parent.setdefault(x, x)
        while parent[x] != x:
            parent[x] = parent[parent[x]]
            x = parent[x]
        return x

    for objs in object_lists:
        if objs:
            root = find(objs[0])
            for o in objs[1:]:
                parent[find(o)] = root
    roots = {}
    return {o: roots.setdefault(find(o), len(roots)) for o in list(parent)}


def execution_ids(ocel: ObjectCentricEventLog) -> list[int | None]:
    """Execution id per event (``None`` for events without objects). Resources
    of a filtered log live in its attributes and never glue executions."""
    object_lists = ocel.events.get_column("_objects").to_list()
    component = components(object_lists)
    return [component[objs[0]] if objs else None for objs in object_lists]


def execution_spans(ocel: ObjectCentricEventLog, ids=None) -> dict[int, tuple]:
    """``(first, last)`` event time per execution."""
    ids = execution_ids(ocel) if ids is None else ids
    spans = {}
    for cc, ts in zip(ids, ocel.events.get_column("_timestampUnix"), strict=True):
        if cc is not None:
            lo, hi = spans.get(cc, (ts, ts))
            spans[cc] = (min(lo, ts), max(hi, ts))
    return spans
