"""Step 1: download the logs, prepare them and split every scenario.

- OM: employees get their ``role`` attribute as object type.
- ProcureChange: the event attributes ``actor``/``actor_role`` become resource
  objects typed by role (our JSON importer drops event attributes).
- LoanApp / BPIC12W: brought into one CSV layout (``config.CASE_COLUMNS``),
  split by the same rule with the case as execution; the split is also written
  as ``train.csv``/``test.csv`` for AgentSimulator and Simod. Roles come from
  the resource name (LoanApp) or from Simod-style role discovery (BPIC12W).
"""

import gzip
import io
import json
import shutil
import urllib.request
import zipfile
from collections import Counter, defaultdict

import numpy as np
import polars as pl

from totem_lib.ocel.importer import import_ocel

from . import config
from .common import Split, case_centric_to_ocel, read_case_centric_csv
from .split import compute_t_split, split_scenario


def download(url, target):
    if not target.exists():
        target.parent.mkdir(parents=True, exist_ok=True)
        print(f"  downloading {url} -> {target}")
        with urllib.request.urlopen(url) as response, open(target, "wb") as out:
            shutil.copyfileobj(response, out)


def resource_pool(train, resource_types) -> dict[str, int]:
    """Number of distinct resources per type in the training log."""
    type_map = train.obj_type_map
    referenced = set(train.events.get_column("_objects").explode().drop_nulls())
    counts = Counter(
        type_map[o] for o in referenced if type_map.get(o) in resource_types
    )
    return {t: counts[t] for t in sorted(resource_types) if counts[t] > 0}


# --- Object-centric logs ------------------------------------------------------


def add_object_types(data, types):
    known = {t["name"] for t in data.get("objectTypes", [])}
    data.setdefault("objectTypes", []).extend(
        {"name": t, "attributes": []} for t in sorted(set(types) - known)
    )


def prepare_order_management():
    with open(config.ORDER_MANAGEMENT_SOURCE, encoding="utf-8") as f:
        data = json.load(f)
    roles = set()
    for obj in data["objects"]:
        values = [a["value"] for a in obj.get("attributes", []) if a["name"] == "role"]
        if obj["type"] == "employees" and values:
            obj["type"] = values[-1]
            roles.add(values[-1])
    add_object_types(data, roles)
    return data


def prepare_procurechange():
    with gzip.open(config.PROCURECHANGE_SOURCE, "rt", encoding="utf-8") as f:
        data = json.load(f)
    actor_role = {}
    for event in data["events"]:
        attrs = {a["name"]: a["value"] for a in event.get("attributes", [])}
        if "actor" in attrs:
            rid, role = str(attrs["actor"]), str(attrs["actor_role"])
            assert actor_role.setdefault(rid, role) == role, f"{rid} has two roles"
            event.setdefault("relationships", []).append(
                {"objectId": rid, "qualifier": "actor"}
            )
    data["objects"].extend(
        {"id": rid, "type": role, "attributes": [], "relationships": []}
        for rid, role in sorted(actor_role.items())
    )
    add_object_types(data, actor_role.values())
    return data


def split_ocel_log(log, spec):
    splits = [Split(log, scenario, True) for scenario in spec["scenarios"]]
    missing = [s for s in splits if not (s.dir / "split.json").exists()]
    if not missing:
        return
    path = config.PREPARED_DIR / f"{log}.json"
    if not path.exists():
        prepare = {
            "order_management": prepare_order_management,
            "procurechange": prepare_procurechange,
        }[log]
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(json.dumps(prepare()), encoding="ascii")
    ocel = import_ocel(str(path))
    t_split = compute_t_split(ocel, config.TRAIN_SHARE)
    for split in missing:
        train, test, t_end, stats = split_scenario(
            ocel,
            split.object_types,
            split.activities,
            t_split,
            config.MIN_TEST_EVENT_SHARE,
        )
        resource_types = split.resource_types
        if resource_types is None:
            # The log's resource types occurring in the scenario's activities.
            type_map = train.obj_type_map
            found = {
                type_map.get(o)
                for activity, objs in train.events.select(
                    ["_activity", "_objects"]
                ).iter_rows()
                if split.activities is None or activity in split.activities
                for o in objs or []
            }
            resource_types = sorted(found & set(spec["resource_types"]))
        meta = {
            "t_split": t_split,
            "t_end": t_end,
            "resource_types": list(resource_types),
            "resource_pool": resource_pool(train, resource_types),
            "complete_cases_only": False,
            "stats": stats,
        }
        split.save(train, test, meta)
        print(f"split {split.label}: {stats}")


# --- Case-centric logs --------------------------------------------------------


def read_loanapp() -> pl.DataFrame:
    with zipfile.ZipFile(config.LOANAPP_ARCHIVE) as archive:
        member = next(m for m in archive.namelist() if m.endswith("LoanApp.csv.gz"))
        df = pl.read_csv(
            io.BytesIO(gzip.decompress(archive.read(member))), infer_schema_length=0
        )
    return df.select(
        pl.col("case_id"),
        pl.col("activity").alias("activity_name"),
        pl.col("resource"),
        pl.col("start_time").str.to_datetime(time_zone="UTC").alias("start_timestamp"),
        pl.col("end_time").str.to_datetime(time_zone="UTC").alias("end_timestamp"),
    )


def pair_lifecycle(events: pl.DataFrame) -> pl.DataFrame:
    """START/COMPLETE events -> work items. Within a case and activity, each
    COMPLETE closes the earliest open START; a COMPLETE without one starts when
    it ends; a never completed START is dropped. Resource: the COMPLETE's, else
    the START's."""
    events = events.with_row_index("_order").sort(["timestamp", "_order"])
    open_starts, items = {}, []
    for case, activity, lifecycle, resource, ts in events.select(
        ["case", "activity", "lifecycle", "resource", "timestamp"]
    ).iter_rows():
        if lifecycle == "START":
            open_starts.setdefault((case, activity), []).append((ts, resource))
            continue
        pending = open_starts.get((case, activity))
        start, start_resource = pending.pop(0) if pending else (ts, None)
        items.append((case, activity, resource or start_resource, start, ts))
    dtype = events.schema["timestamp"]
    return pl.DataFrame(
        items,
        schema={
            "case_id": pl.Utf8,
            "activity_name": pl.Utf8,
            "resource": pl.Utf8,
            "start_timestamp": dtype,
            "end_timestamp": dtype,
        },
        orient="row",
    )


def read_bpi12w() -> pl.DataFrame:
    """The ``W_`` work items of BPIC12; items without resource are kept (such
    an event involves only its case)."""
    import pm4py

    df = pm4py.read_xes(str(config.BPIC12_SOURCE), show_progress_bar=False)
    columns = [
        "case:concept:name",
        "concept:name",
        "lifecycle:transition",
        "org:resource",
        "time:timestamp",
    ]
    events = pl.from_pandas(df[columns])
    events.columns = ["case", "activity", "lifecycle", "resource", "timestamp"]
    events = events.filter(
        pl.col("activity").str.starts_with("W_")
        & pl.col("lifecycle").is_in(["START", "COMPLETE"])
    ).with_columns(pl.col("timestamp").dt.convert_time_zone("UTC"))
    return pair_lifecycle(events)


def _correlation(a, b) -> float:
    """Pearson correlation; identical constant profiles count as 1."""
    if np.std(a) == 0 or np.std(b) == 0:
        return 1.0 if np.array_equal(a > 0, b > 0) else 0.0
    return float(np.corrcoef(a, b)[0, 1])


def _profiles(pairs):
    activities = sorted({a for _, a in pairs})
    index = {a: i for i, a in enumerate(activities)}
    profiles = defaultdict(lambda: np.zeros(len(activities)))
    for resource, activity in pairs:
        profiles[resource][index[activity]] += 1
    return dict(profiles)


def discover_roles(train_pairs, all_pairs, threshold=0.7) -> dict[str, str]:
    """Simod-style roles: resources whose activity profiles correlate at least
    ``threshold`` are linked, a role is a connected component (``Role_1`` the
    largest). Resources only in the test log join the most similar role."""
    profiles = _profiles(train_pairs)
    resources = sorted(profiles)
    parent = {r: r for r in resources}

    def find(r):
        while parent[r] != r:
            r = parent[r]
        return r

    for i, r1 in enumerate(resources):
        for r2 in resources[i + 1 :]:
            if _correlation(profiles[r1], profiles[r2]) >= threshold:
                parent[find(r1)] = find(r2)
    groups = defaultdict(list)
    for r in resources:
        groups[find(r)].append(r)
    ordered = sorted(groups.values(), key=lambda g: (-len(g), sorted(g)[0]))
    roles = {r: f"Role_{k + 1}" for k, members in enumerate(ordered) for r in members}

    profiles = _profiles(all_pairs)
    role_profiles = defaultdict(lambda: 0)
    for resource, profile in profiles.items():
        if resource in roles:
            role_profiles[roles[resource]] = role_profiles[roles[resource]] + profile
    for resource, profile in profiles.items():
        if resource not in roles:
            roles[resource] = max(
                role_profiles,
                key=lambda role: _correlation(profile, role_profiles[role]),
            )
    return roles


def split_case_centric_log(log, spec):
    split = Split(log, "entire", False)
    if (split.dir / "split.json").exists():
        return
    prepared = config.PREPARED_DIR / f"{log}.csv"
    if not prepared.exists():
        df = {"loanapp": read_loanapp, "bpi12w": read_bpi12w}[log]()
        prepared.parent.mkdir(parents=True, exist_ok=True)
        df.sort(["end_timestamp", "case_id"]).with_columns(
            pl.col("start_timestamp", "end_timestamp").dt.strftime(
                "%Y-%m-%d %H:%M:%S%.3f+00:00"
            )
        ).write_csv(prepared)

    columns = config.CASE_COLUMNS
    df = read_case_centric_csv(prepared, columns)
    untyped = {r: "Resource" for r in df.get_column("resource").drop_nulls()}
    ocel = case_centric_to_ocel(df, untyped, "")
    t_split = compute_t_split(ocel, config.TRAIN_SHARE)
    train, test, t_end, stats = split_scenario(
        ocel, (config.CASE_TYPE,), None, t_split, config.MIN_TEST_EVENT_SHARE
    )
    raw = pl.read_csv(prepared, infer_schema_length=0)
    parts = {}
    for name, part in (("train", train), ("test", test)):
        cases = [
            o.removeprefix("case_")
            for o, t in part.obj_type_map.items()
            if t == config.CASE_TYPE
        ]
        split.dir.mkdir(parents=True, exist_ok=True)
        raw.filter(pl.col(columns["case"]).is_in(cases)).write_csv(
            split.dir / f"{name}.csv"
        )
        parts[name] = read_case_centric_csv(split.dir / f"{name}.csv", columns)

    def pairs(df):
        return [(r, a) for r, a in df.select(["resource", "activity"]).iter_rows() if r]

    all_pairs = pairs(parts["train"]) + pairs(parts["test"])
    if spec["roles"] == "prefix":
        roles = {r: r.rsplit("-", 1)[0] for r, _ in all_pairs}
    else:
        roles = discover_roles(pairs(parts["train"]), all_pairs)
    train = case_centric_to_ocel(parts["train"], roles, "tr")
    test = case_centric_to_ocel(parts["test"], roles, "te")
    resource_types = sorted(set(roles.values()))
    meta = {
        "t_split": t_split,
        "t_end": t_end,
        "resource_types": resource_types,
        "resource_pool": resource_pool(train, resource_types),
        "complete_cases_only": spec["complete_cases_only"],
        "roles": roles,
        "stats": {
            **stats,
            "events_train": parts["train"].height,
            "events_test": parts["test"].height,
            "resources": len(roles),
        },
    }
    split.save(train, test, meta)
    print(f"split {split.label}: {meta['stats']}")


def prepare_splits() -> None:
    download(config.ORDER_MANAGEMENT_URL, config.ORDER_MANAGEMENT_SOURCE)
    download(config.PROCURECHANGE_URL, config.PROCURECHANGE_SOURCE)
    download(config.LOANAPP_URL, config.LOANAPP_ARCHIVE)
    download(config.BPIC12_URL, config.BPIC12_SOURCE)
    for log, spec in config.OCEL_LOGS.items():
        split_ocel_log(log, spec)
    for log, spec in config.CASE_CENTRIC_LOGS.items():
        split_case_centric_log(log, spec)
