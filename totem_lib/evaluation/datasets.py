"""
Manifest of the real OCEL logs used for runtime evaluation.

Every log here is a published dataset from https://www.ocel-standard.org/event-logs/overview/
(and two case-centric logs from https://www.processmining.org/event-data.html), used as-is: no sampling, no synthetic logs, no cutting down to size. How big a log is
gets measured several ways - see `LogStatistics` below.

Logs
----

The eight logs of the TOTeM conformance-checking paper (BPM 2026), plus the remaining
public OCEL 2.0 logs used in the other TOTeM papers (marked *), sorted by events:

| name                       |    events | objects | E2O rel.   | act. | types | where it lives    | source |
|----------------------------|-----------|---------|------------|------|-------|-------------------|--------|
| `github-pm4py` *           |     1,798 |     532 |      5,394 |   20 |     3 | `large/` (fetch)  | 10.5281/zenodo.18334009 |
| `recruiting` *             |     6,980 |   1,505 |     21,961 |   16 |     6 | `large/` (fetch)  | 10.5281/zenodo.18334009 |
| `transfer-order` *         |    10,319 |   2,500 |     51,574 |    3 |     5 | `large/` (fetch)  | 10.5281/zenodo.18334009 |
| `ocel2-p2p`                |    14,671 |   9,054 |     35,927 |   10 |     7 | `small/` (in git) | 10.5281/zenodo.8412919 |
| `order-management`         |    21,008 |  10,840 |    147,463 |   11 |     6 | `small/` (in git) | 10.5281/zenodo.8337463 |
| `p2p` *                    |    24,854 |  74,489 |    105,039 |   32 |     8 | `large/` (fetch)  | 10.5281/zenodo.18334009 |
| `angular-github-commits` * |    27,842 |  28,317 |  2,462,456 |   67 |     2 | `large/` (fetch)  | 10.5281/zenodo.8430332 |
| `lrms-reasoning-steps`     |    31,709 |   1,645 |     63,418 |   32 |     2 | `large/` (fetch)  | 10.5281/zenodo.21977680 |
| `container_logistics`      |    35,372 |  13,882 |     74,272 |   14 |     7 | `small/` (in git) | 10.5281/zenodo.8289899 |
| `hinge-production`         |    38,528 |  23,771 |    144,827 |   11 |    12 | `large/` (fetch)  | 10.5281/zenodo.24331838 |
| `bundestag`                |    62,719 |  37,665 |     67,185 |  148 |    44 | `large/` (fetch)  | 10.5281/zenodo.16811928 |
| `windows-events` *         |    98,128 |     404 |    519,001 |  337 |     6 | `large/` (fetch)  | 10.5281/zenodo.18334009 |
| `o2c` *                    |    98,350 | 107,767 |    236,265 |   23 |    19 | `large/` (fetch)  | 10.5281/zenodo.18334009 |
| `enron`                    |   517,891 | 316,848 |  1,765,575 |    9 |     2 | `large/` (fetch)  | 10.5281/zenodo.21989732 |
| `road-traffic-fine` +      |   561,470 | 150,370 |    561,470 |   11 |     1 | `large/` (fetch)  | 10.4121/uuid:270fd440-1057-4fb9-89a9-b699b47990f5 |
| `bpi-2017` +               | 1,202,267 |  31,509 |  1,202,267 |   26 |     1 | `large/` (fetch)  | 10.4121/uuid:5f3067df-f10b-45da-b98b-86ae4c7a310b |
| `age-of-empires`           | 2,372,505 | 361,935 | 10,387,384 |  829 |    30 | `large/` (fetch)  | 10.5281/zenodo.13365584 |

(+) Case-centric XES logs of the OCCN conformance-checking paper (CAiSE 2026), with one
`case` object per trace. Only the algorithms that name them in their `logs` run on them,
which today is the OCCN conformance chapter (see evaluation/algorithms.py).

Note how the order changes with the metric: `order-management` has the fewest events of
the small logs but by far the most event-to-object relations. Which log counts as
"bigger" depends on what you measure, which is why runtime is plotted against several
statistics.

Things to know about the large logs:

- `hinge-production` and `lrms-reasoning-steps` are the current Zenodo versions, which
  are newer than the files the paper used (`socel2_hinge.xml`, `reasoning_benchmark.json`).
- `enron` and `age-of-empires` are read from SQLite: their JSON files (1.1 GB and 1.6 GB)
  would not fit in memory, because `import_ocel` parses JSON fully in memory, twice. The
  importers' runtimes therefore mix formats; compare import times within a format.
- Some logs carry placeholder timestamps (`bundestag` ends in 2038, `enron` spans
  1979-2044, `lrms-reasoning-steps` sits on 2 January 1970). They are recorded as found.
- `p2p`, `o2c`, `recruiting`, `transfer-order`, `github-pm4py` and `windows-events` come
  from the OCEL 2.0 example collection (SQLite edition), which publishes each log only as
  a ZIP. The download script extracts the single SQLite file from it (`archive_member`).
  `p2p` is that collection's SAP-style P2P log; `ocel2-p2p` is the separate
  "P2P normal" simulation. None of the collection logs has object-to-object relations.
- `angular-github-commits` is read from XML: its `.jsonocel` file is OCEL 1.0 and imports
  as 0 events. It has by far the most relations per event (about 88).
- `road-traffic-fine` and `bpi-2017` are flat XES logs. They are read with
  `import_ocel_db` and their `flat_mapping` (case id -> one `case` object, `concept:name`
  -> activity), as PM4Py's `from_traditional_log` built them for the paper; the Polars
  `import_ocel` cannot read XES. The importer's own suggestion would also make resource
  objects and append the lifecycle transition to BPI 2017's activities (60 instead of 26).
- Age of Empires has 829 activities. Its SQLite file used to fail with "too many terms in
  compound SELECT"; `import_ocel` now reads the per-activity tables in batches.

Where the logs live
-------------------

- **`test_data/small/`** is tracked in git, so those three logs need no setup.
- **`test_data/large/`** is gitignored (`totem_lib/test_data/large/*`), so large logs are
  never committed. Fetch them with the download script, run from the `totem_lib/` directory:

      python evaluation/download_logs.py --list
      python evaluation/download_logs.py
      python evaluation/download_logs.py --logs age-of-empires

  If the download fails, each log's `source_url` points at its Zenodo record so the file
  can be placed into `test_data/large/` by hand.

Statistics
----------

Each log records a `LogStatistics`: event count, object count, activity and object-type
counts, event-to-object and object-to-object relation counts, and the time range. Runtime
can be plotted against any of these, not just the event count. `SIZE_METRICS` lists the
ones that make sense as a plot x-axis, with their labels.

Counts are taken **after** `import_ocel` applies its schema and propagation filtering, so
they can differ from the numbers advertised on a dataset's landing page. They are
measured, not copied. Re-measure them with:

    python evaluation/log_stats.py

That script reports any statistic that no longer matches a fresh import.

Two statistics are deliberately missing. The event-object graph (`ocel.eog`) would be a
good measure of complexity, but it is slow to build and is cached on the log, so touching
it before a timed run would make that run look faster than it is. Attribute counts are
also skipped: the JSON, XML and SQLite importers drop event attributes and leave object
attributes empty, so they would read as zero for every log here.

Adding a log
------------

Append an `EvaluationLog` and run `log_stats.py` to fill in its statistics. If the file
extension is not one `import_ocel` recognises (`.sqlite`, `.json`, `.xml`, `.csv`,
`.duckdb`) — OCEL 1.0-era suffixes such as `.jsonocel` are not — set `file_format`
explicitly. Consumers should always load a log via `import_ocel(*import_args(log))`, which
is the single place that override is applied.
"""

from __future__ import annotations

import os
from dataclasses import dataclass
from pathlib import Path
from typing import Sequence

# ---------------------------------------------------------------------------
# Locations
# ---------------------------------------------------------------------------

_TEST_DATA = Path(__file__).resolve().parent.parent / "test_data"

# Where downloaded logs live. The large ones are never committed: set TOTEM_EVAL_DATA to
# keep them somewhere roomy, such as $HPCWORK on a cluster. Read once at import, so a
# benchmark's worker processes see the same folder as the run that started them.
DATA_ENV_VAR = "TOTEM_EVAL_DATA"

SMALL = _TEST_DATA / "small"
LARGE = Path(os.environ[DATA_ENV_VAR]).expanduser().resolve() if os.environ.get(DATA_ENV_VAR) \
    else _TEST_DATA / "large"

# Formats import_ocel can infer from a file extension.
SUPPORTED_FORMATS = ("sqlite", "json", "xml", "csv", "duckdb")


# ---------------------------------------------------------------------------
# Statistics
# ---------------------------------------------------------------------------

@dataclass(frozen=True)
class LogStatistics:
    """
    How big a log is, measured several ways.

    Field names match the backend statistics endpoint (backend/api/views.py) so the
    library and the API describe a log the same way.

    Timestamps are unix seconds.
    """

    num_events: int
    num_objects: int
    num_unique_activities: int
    num_object_types: int
    num_e2o_relations: int
    num_o2o_relations: int
    earliest_timestamp: int
    newest_timestamp: int
    # Unordered pairs of different objects that share an event or an object-to-object
    # relation, each pair once. None in runs recorded before this was measured.
    num_connected_object_pairs: int | None = None

    @property
    def duration_seconds(self) -> int:
        """How long the log spans, first event to last."""
        return self.newest_timestamp - self.earliest_timestamp

    @property
    def avg_objects_per_event(self) -> float:
        """
        Event-to-object relations per event: how object-centric the log is.

        Algorithms that look at every object of every event (the OCCN miner, variant
        extraction) scale with this rather than with the event count alone.
        """
        return self.num_e2o_relations / self.num_events if self.num_events else 0.0

    @property
    def avg_connected_objects(self) -> float | None:
        """
        Different objects an object is connected to, on average, through a shared event
        or an object-to-object relation in either direction.

        TOTeM discovery compares every connected pair of objects, so its work grows with
        this times the number of objects.
        """
        if self.num_connected_object_pairs is None:
            return None
        # A pair counts for both of its objects.
        return 2 * self.num_connected_object_pairs / self.num_objects if self.num_objects else 0.0

    def as_dict(self) -> dict[str, int | None]:
        """Flat name -> value mapping, for CSV/JSON export."""
        values = {field: getattr(self, field) for field in STATISTIC_FIELDS}
        values["duration_seconds"] = self.duration_seconds
        return values


# Every field of LogStatistics, in declaration order.
STATISTIC_FIELDS = (
    "num_events",
    "num_objects",
    "num_unique_activities",
    "num_object_types",
    "num_e2o_relations",
    "num_o2o_relations",
    "earliest_timestamp",
    "newest_timestamp",
    "num_connected_object_pairs",
)

# Statistics that work as a plot x-axis, mapped to their axis label. Timestamps are
# left out: they say when a log happened, not how big it is. The averages are derived
# from recorded fields rather than recorded themselves.
SIZE_METRICS: dict[str, str] = {
    "num_events": "Number of events",
    "num_objects": "Number of objects",
    "num_e2o_relations": "Number of event-to-object relations",
    "num_o2o_relations": "Number of object-to-object relations",
    "num_unique_activities": "Number of activities",
    "num_object_types": "Number of object types",
    "avg_objects_per_event": "Average objects per event",
    "avg_connected_objects": "Average connected objects per object",
}


# ---------------------------------------------------------------------------
# Manifest
# ---------------------------------------------------------------------------

@dataclass(frozen=True)
class EvaluationLog:
    """
    One real OCEL log, with everything needed to locate, fetch and load it.

    `download_url` is None for logs bundled in git; the download fields are only
    populated for logs that live in the gitignored `test_data/large/`.

    `leading_object_type` is the object type used as the "case" when an algorithm needs
    one, such as variant discovery. The `_db` algorithms build their own DuckDB copy
    from `path` at run time, so no second file is recorded here.

    `archive_member` is set when `download_url` points at a ZIP archive rather than the
    log itself: it names the file inside the archive that ends up at `path`. `md5` and
    `size_bytes` then describe the archive, since that is what the source publishes.

    `flat_mapping` marks a case-centric (XES) log: the column mapping `import_ocel_db`
    reads it with (see totem_lib.ocel.flat_log). Such a log has no Polars import.
    """

    name: str
    source_url: str
    path: Path
    statistics: LogStatistics | None = None
    file_format: str | None = None
    leading_object_type: str | None = None
    download_url: str | None = None
    md5: str | None = None
    size_bytes: int | None = None
    archive_member: str | None = None
    flat_mapping: dict | None = None

    @property
    def case_centric(self) -> bool:
        """A flat XES log, read only into DuckDB with `flat_mapping`."""
        return self.flat_mapping is not None

    @property
    def available(self) -> bool:
        """Whether the log is present on disk and ready to load."""
        return self.path.exists()

    @property
    def bundled(self) -> bool:
        """Whether the log ships with the repo rather than being downloaded."""
        return self.download_url is None

    @property
    def event_count(self) -> int | None:
        """Shortcut for the most-used statistic."""
        return self.statistics.num_events if self.statistics else None


def _zenodo(record: int, file_name: str) -> str:
    """Direct download link for one file of a Zenodo record."""
    return f"https://zenodo.org/api/records/{record}/files/{file_name}/content"


# One `case` object per trace, the activity from concept:name: what PM4Py's
# from_traditional_log builds, and what the OCCN conformance paper checked.
CASE_MAPPING: dict = {"columns": [
    {"column": "case:concept:name", "role": "object_id", "object_type": "case"},
    {"column": "concept:name", "role": "activity"},
    {"column": "time:timestamp", "role": "timestamp", "format": "auto"},
]}


def _4tu(file_path: str) -> str:
    """Direct download link for one file on 4TU.ResearchData."""
    return f"https://data.4tu.nl/file/{file_path}"


def _by_event_count(log: EvaluationLog) -> tuple[bool, int]:
    """Sort key: ascending event count, unmeasured logs last."""
    return (log.event_count is None, log.event_count or 0)


# Sorted by event count, which is the default x-axis. A plot using any other metric
# has to sort by that metric itself.
LOGS: tuple[EvaluationLog, ...] = tuple(
    sorted(
        [
            EvaluationLog(
                name="ocel2-p2p",
                source_url="https://doi.org/10.5281/zenodo.8412919",
                path=SMALL / "ocel2-p2p.json",
                leading_object_type="purchase_requisition",
                statistics=LogStatistics(
                    num_events=14671,
                    num_objects=9054,
                    num_unique_activities=10,
                    num_object_types=7,
                    num_e2o_relations=35927,
                    num_o2o_relations=16757,
                    earliest_timestamp=1648805160,
                    newest_timestamp=1730406480,
                    num_connected_object_pairs=24860,
                ),
            ),
            EvaluationLog(
                name="order-management",
                source_url="https://doi.org/10.5281/zenodo.8337463",
                path=SMALL / "order-management.json",
                leading_object_type="orders",
                statistics=LogStatistics(
                    num_events=21008,
                    num_objects=10840,
                    num_unique_activities=11,
                    num_object_types=6,
                    num_e2o_relations=147463,
                    num_o2o_relations=28391,
                    earliest_timestamp=1680516498,
                    newest_timestamp=1717524727,
                    num_connected_object_pairs=181140,
                ),
            ),
            EvaluationLog(
                name="container_logistics",
                source_url="https://doi.org/10.5281/zenodo.8289899",
                path=SMALL / "container_logistics.json",
                leading_object_type="Customer Order",
                statistics=LogStatistics(
                    num_events=35372,
                    num_objects=13882,
                    num_unique_activities=14,
                    num_object_types=7,
                    num_e2o_relations=74272,
                    num_o2o_relations=15920,
                    earliest_timestamp=1684756482,
                    newest_timestamp=1724257239,
                    num_connected_object_pairs=64156,
                ),
            ),
            # --- Large logs: gitignored, fetched by download_logs.py ---------------
            # These complete the eight logs of the TOTeM conformance-checking paper
            # (BPM 2026). Hinge and the LRM reasoning log are the current Zenodo
            # versions, which are newer than the files that paper used. Large files
            # are SQLite where JSON would not fit in memory: import_ocel parses JSON
            # fully in memory, twice.
            EvaluationLog(
                name="lrms-reasoning-steps",
                source_url="https://doi.org/10.5281/zenodo.21977680",
                path=LARGE / "lrms_reasoning_steps.json",
                download_url=_zenodo(21977680, "lrms_reasoning_steps.json"),
                md5="21c9857faf643e37f53bbe49badaed33",
                size_bytes=27_403_948,
                leading_object_type="MODQUE",
                statistics=LogStatistics(
                    num_events=31709,
                    num_objects=1645,
                    num_unique_activities=32,
                    num_object_types=2,
                    num_e2o_relations=63418,
                    num_o2o_relations=0,
                    earliest_timestamp=103601,
                    newest_timestamp=135309,
                    num_connected_object_pairs=1610,
                ),
            ),
            EvaluationLog(
                name="hinge-production",
                source_url="https://doi.org/10.5281/zenodo.24331838",
                path=LARGE / "hinge_production.json",
                download_url=_zenodo(24331838, "hinge_production.json"),
                md5="8bee56f7a5fe60a4fe4482082c000019",
                size_bytes=61_314_843,
                leading_object_type="FormedPart",
                statistics=LogStatistics(
                    num_events=38528,
                    num_objects=23771,
                    num_unique_activities=11,
                    num_object_types=12,
                    num_e2o_relations=144827,
                    num_o2o_relations=20561,
                    earliest_timestamp=1680507526,
                    newest_timestamp=1680796942,
                    num_connected_object_pairs=148321,
                ),
            ),
            EvaluationLog(
                name="bundestag",
                source_url="https://doi.org/10.5281/zenodo.16811928",
                path=LARGE / "Period20_procedure_steps_all_additional_event_types.json",
                download_url=_zenodo(
                    16811928, "Period20_procedure_steps_all_additional_event_types.json"
                ),
                md5="8484145ea89f825b7eb17ae182470cee",
                size_bytes=268_729_361,
                leading_object_type="Gesetzgebung",
                statistics=LogStatistics(
                    num_events=62719,
                    num_objects=37665,
                    num_unique_activities=148,
                    num_object_types=44,
                    num_e2o_relations=67185,
                    num_o2o_relations=0,
                    earliest_timestamp=1609459200,
                    newest_timestamp=2145916863,
                    num_connected_object_pairs=1788,
                ),
            ),
            EvaluationLog(
                name="enron",
                source_url="https://doi.org/10.5281/zenodo.21989732",
                path=LARGE / "enron_all_mails.sqlite",
                download_url=_zenodo(21989732, "enron_all_mails.sqlite"),
                md5="7aca22bb6ac22c939f583168b992b415",
                size_bytes=1_049_350_144,
                leading_object_type="MESSAGEID",
                statistics=LogStatistics(
                    num_events=517891,
                    num_objects=316848,
                    num_unique_activities=9,
                    num_object_types=2,
                    num_e2o_relations=1765575,
                    num_o2o_relations=0,
                    earliest_timestamp=315504000,
                    newest_timestamp=2335531738,
                    num_connected_object_pairs=1004954,
                ),
            ),
            EvaluationLog(
                name="age-of-empires",
                source_url="https://doi.org/10.5281/zenodo.13365584",
                path=LARGE / "age_of_empires_ocel2.sqlite",
                download_url=_zenodo(13365584, "age_of_empires_ocel2.sqlite"),
                md5="55491541beff7a55dd751c03bc4a3c6d",
                size_bytes=891_867_136,
                leading_object_type="Match",
                statistics=LogStatistics(
                    num_events=2372505,
                    num_objects=361935,
                    num_unique_activities=829,
                    num_object_types=30,
                    num_e2o_relations=10387384,
                    num_o2o_relations=2541715,
                    earliest_timestamp=1681691569,
                    newest_timestamp=1702536162,
                    num_connected_object_pairs=2494772,
                ),
            ),
            # --- Case-centric logs of the OCCN conformance paper (4TU) --------------
            EvaluationLog(
                name="road-traffic-fine",
                source_url="https://doi.org/10.4121/uuid:270fd440-1057-4fb9-89a9-b699b47990f5",
                path=LARGE / "Road_Traffic_Fine_Management_Process.xes.gz",
                download_url=_4tu("806acd1a-2bf2-4e39-be21-69b8cad10909/"
                                  "b234b06c-4d4f-4055-9f14-6218e3906d82"),
                md5="dc4cae9a592938af92932ca6c043baeb",
                size_bytes=3_454_978,
                leading_object_type="case",
                flat_mapping=CASE_MAPPING,
                statistics=LogStatistics(
                    num_events=561470,
                    num_objects=150370,
                    num_unique_activities=11,
                    num_object_types=1,
                    num_e2o_relations=561470,
                    num_o2o_relations=0,
                    earliest_timestamp=946681200,
                    newest_timestamp=1371506400,
                    num_connected_object_pairs=0,
                ),
            ),
            EvaluationLog(
                name="bpi-2017",
                source_url="https://doi.org/10.4121/uuid:5f3067df-f10b-45da-b98b-86ae4c7a310b",
                path=LARGE / "BPI_Challenge_2017.xes.gz",
                download_url=_4tu("34c3f44b-3101-4ea9-8281-e38905c68b8d/"
                                  "f3aec4f7-d52c-4217-82f4-57d719a8298c"),
                md5="10b37a2f78e870d78406198403ff13d2",
                size_bytes=29_658_747,
                leading_object_type="case",
                flat_mapping=CASE_MAPPING,
                statistics=LogStatistics(
                    num_events=1202267,
                    num_objects=31509,
                    num_unique_activities=26,
                    num_object_types=1,
                    num_e2o_relations=1202267,
                    num_o2o_relations=0,
                    earliest_timestamp=1451641875,
                    newest_timestamp=1485958263,
                    num_connected_object_pairs=0,
                ),
            ),
            # --- OCEL 2.0 example collection (Berti et al.) ------------------------
            # Published only as one ZIP per log, each holding a single SQLite file;
            # download_logs.py fetches the archive, verifies it, and extracts the
            # member. md5 and size_bytes describe the ZIP. None of these logs has
            # object-to-object relations.
            EvaluationLog(
                name="github-pm4py",
                source_url="https://doi.org/10.5281/zenodo.18334009",
                path=LARGE / "6_github_pm4py.sqlite",
                download_url=_zenodo(18334009, "6_github_pm4py.zip"),
                md5="6dcf6eed94183f55561250a24dec75f6",
                size_bytes=104_648,
                archive_member="6_github_pm4py.sqlite",
                leading_object_type="case:concept:name",
                statistics=LogStatistics(
                    num_events=1798,
                    num_objects=532,
                    num_unique_activities=20,
                    num_object_types=3,
                    num_e2o_relations=5394,
                    num_o2o_relations=0,
                    earliest_timestamp=1535112199,
                    newest_timestamp=1667812568,
                    num_connected_object_pairs=1286,
                ),
            ),
            EvaluationLog(
                name="recruiting",
                source_url="https://doi.org/10.5281/zenodo.18334009",
                path=LARGE / "5_recruiting.sqlite",
                download_url=_zenodo(18334009, "5_recruiting.zip"),
                md5="18224fa48f1560c6abb2181ac478fa0c",
                size_bytes=402_084,
                archive_member="5_recruiting.sqlite",
                leading_object_type="applications",
                statistics=LogStatistics(
                    num_events=6980,
                    num_objects=1505,
                    num_unique_activities=16,
                    num_object_types=6,
                    num_e2o_relations=21961,
                    num_o2o_relations=0,
                    earliest_timestamp=1558355217,
                    newest_timestamp=1597870398,
                    num_connected_object_pairs=10685,
                ),
            ),
            EvaluationLog(
                name="transfer-order",
                source_url="https://doi.org/10.5281/zenodo.18334009",
                path=LARGE / "4_transfer_order.sqlite",
                download_url=_zenodo(18334009, "4_transfer_order.zip"),
                md5="86f525e0fa9ddf55d52b0d45b65fc2a0",
                size_bytes=543_644,
                archive_member="4_transfer_order.sqlite",
                leading_object_type="MATNR",
                statistics=LogStatistics(
                    num_events=10319,
                    num_objects=2500,
                    num_unique_activities=3,
                    num_object_types=5,
                    num_e2o_relations=51574,
                    num_o2o_relations=0,
                    earliest_timestamp=786818013,
                    newest_timestamp=1664323080,
                    num_connected_object_pairs=17067,
                ),
            ),
            EvaluationLog(
                name="p2p",
                source_url="https://doi.org/10.5281/zenodo.18334009",
                path=LARGE / "2_p2p.sqlite",
                download_url=_zenodo(18334009, "2_p2p.zip"),
                md5="c8169ed450a4320f9cf8be915fcd1a61",
                size_bytes=4_351_460,
                archive_member="2_p2p.sqlite",
                leading_object_type="EBELN",
                statistics=LogStatistics(
                    num_events=24854,
                    num_objects=74489,
                    num_unique_activities=32,
                    num_object_types=8,
                    num_e2o_relations=105039,
                    num_o2o_relations=0,
                    earliest_timestamp=784512000,
                    newest_timestamp=1591228800,
                    num_connected_object_pairs=398476,
                ),
            ),
            EvaluationLog(
                name="windows-events",
                source_url="https://doi.org/10.5281/zenodo.18334009",
                path=LARGE / "7_windows_events.sqlite",
                download_url=_zenodo(18334009, "7_windows_events.zip"),
                md5="f9871f081baf2e1916954fff30cf1538",
                size_bytes=6_159_292,
                archive_member="7_windows_events.sqlite",
                leading_object_type="eventIdentifier",
                statistics=LogStatistics(
                    num_events=98128,
                    num_objects=404,
                    num_unique_activities=337,
                    num_object_types=6,
                    num_e2o_relations=519001,
                    num_o2o_relations=0,
                    earliest_timestamp=1610278577,
                    newest_timestamp=1667996006,
                    num_connected_object_pairs=1801,
                ),
            ),
            EvaluationLog(
                name="o2c",
                source_url="https://doi.org/10.5281/zenodo.18334009",
                path=LARGE / "3_o2c.sqlite",
                download_url=_zenodo(18334009, "3_o2c.zip"),
                md5="0c2a6db975e4dd8dccda1556e327a7f9",
                size_bytes=7_150_177,
                archive_member="3_o2c.sqlite",
                leading_object_type="VERKBELEG",
                statistics=LogStatistics(
                    num_events=98350,
                    num_objects=107767,
                    num_unique_activities=23,
                    num_object_types=19,
                    num_e2o_relations=236265,
                    num_o2o_relations=0,
                    earliest_timestamp=709344000,
                    newest_timestamp=1588032000,
                    num_connected_object_pairs=283119,
                ),
            ),
            # Angular has no SQLite file, and its `.jsonocel` file is OCEL 1.0 (it
            # imports as 0 events). The XML file is the OCEL 2.0 one.
            EvaluationLog(
                name="angular-github-commits",
                source_url="https://doi.org/10.5281/zenodo.8430332",
                path=LARGE / "angular_github_commits_ocel.xml",
                download_url=_zenodo(8430332, "angular_github_commits_ocel.xml"),
                md5="6c6200127174d953379ebd50e0ab7e70",
                size_bytes=178_138_217,
                leading_object_type="branches",
                statistics=LogStatistics(
                    num_events=27842,
                    num_objects=28317,
                    num_unique_activities=67,
                    num_object_types=2,
                    num_e2o_relations=2462456,
                    num_o2o_relations=0,
                    earliest_timestamp=1411056721,
                    newest_timestamp=1694187105,
                    num_connected_object_pairs=8783803,
                ),
            ),
        ],
        key=_by_event_count,
    )
)


# ---------------------------------------------------------------------------
# Lookup
# ---------------------------------------------------------------------------

def get_log(name: str, logs: Sequence[EvaluationLog] = LOGS) -> EvaluationLog:
    """Return the log with this name, or raise ValueError naming the valid options."""
    for log in logs:
        if log.name == name:
            return log
    known = ", ".join(sorted(candidate.name for candidate in logs))
    raise ValueError(f"unknown log {name!r}; available logs: {known}")


def available_logs(logs: Sequence[EvaluationLog] = LOGS) -> list[EvaluationLog]:
    """Logs that are present on disk right now."""
    return [log for log in logs if log.available]


def downloadable_logs(logs: Sequence[EvaluationLog] = LOGS) -> list[EvaluationLog]:
    """Logs that have to be fetched rather than shipped with the repo."""
    return [log for log in logs if not log.bundled]


def case_centric_names(logs: Sequence[EvaluationLog] = LOGS) -> frozenset[str]:
    """Names of the flat (XES) logs, which algorithms have to opt in to."""
    return frozenset(log.name for log in logs if log.case_centric)


def import_args(log: EvaluationLog) -> tuple[str, str | None]:
    """
    Arguments for import_ocel, as `import_ocel(*import_args(log))`.

    The single place a format override is applied, so no consumer has to know which
    logs have an extension import_ocel cannot infer.
    """
    return str(log.path), log.file_format
