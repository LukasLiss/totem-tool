"""
Activity and object type names from OCEL 2.0 SQLite files.

An OCEL 2.0 SQLite file names every type twice: ``event_map_type.ocel_type``
holds the name ("Register Customer Order") and ``ocel_type_map`` a suffix for
the per-type table (``event_RegisterCustomerOrder``), which writers derive by
dropping spaces and the like. The DuckDB importer used to store the suffix, so
it disagreed with the Polars importer and with its own JSON and XML readers,
and OCCN nets discovered from the two backends differed in their names only.
"""

import dataclasses
import sqlite3
from pathlib import Path

import pytest

from totem_lib import discover_occn, extract_occn_input, import_ocel
from totem_lib.ocel import importer_db
from totem_lib.ocel.importer_db import import_ocel_db

TEST_DATA = Path(__file__).parent.parent.parent / "test_data" / "small"

ACTIVITIES = {
    "Create Order": "CreateOrder",
    "Pick Item": "PickItem",
    "Ship  Order's Parcel": "ShipOrdersParcel",  # double space, quote
}
OBJECT_TYPES = {"Customer Order": "CustomerOrder", "Stock Item": "StockItem"}


def _build_log(path) -> None:
    con = sqlite3.connect(path)
    cur = con.cursor()
    cur.executescript(
        """
        CREATE TABLE event (ocel_id TEXT PRIMARY KEY, ocel_type TEXT);
        CREATE TABLE event_map_type (ocel_type TEXT, ocel_type_map TEXT);
        CREATE TABLE event_object (ocel_event_id TEXT, ocel_object_id TEXT,
                                   ocel_qualifier TEXT);
        CREATE TABLE object (ocel_id TEXT PRIMARY KEY, ocel_type TEXT);
        CREATE TABLE object_map_type (ocel_type TEXT, ocel_type_map TEXT);
        CREATE TABLE object_object (ocel_source_id TEXT, ocel_target_id TEXT,
                                    ocel_qualifier TEXT);
        """
    )
    for name, suffix in OBJECT_TYPES.items():
        cur.execute("INSERT INTO object_map_type VALUES (?, ?)", (name, suffix))
        cur.execute(
            f'CREATE TABLE "object_{suffix}" (ocel_id TEXT, ocel_time TEXT, '
            f"ocel_changed_field TEXT, priority TEXT)"
        )
    objects = [("o1", "Customer Order"), ("i1", "Stock Item"), ("i2", "Stock Item")]
    for obj_id, obj_type in objects:
        cur.execute("INSERT INTO object VALUES (?, ?)", (obj_id, obj_type))
        cur.execute(
            f'INSERT INTO "object_{OBJECT_TYPES[obj_type]}" '
            f"VALUES (?, '1970-01-01T00:00:00Z', NULL, 'high')",
            (obj_id,),
        )
    cur.execute("INSERT INTO object_object VALUES ('o1', 'i1', 'contains')")

    for name, suffix in ACTIVITIES.items():
        cur.execute("INSERT INTO event_map_type VALUES (?, ?)", (name, suffix))
        cur.execute(f'CREATE TABLE "event_{suffix}" (ocel_id TEXT, ocel_time TEXT, clerk TEXT)')
    events = [
        ("e1", "Create Order", "2024-01-01T08:00:00Z", ["o1"]),
        ("e2", "Pick Item", "2024-01-01T09:00:00Z", ["o1", "i1"]),
        ("e3", "Pick Item", "2024-01-01T09:30:00Z", ["o1", "i2"]),
        ("e4", "Ship  Order's Parcel", "2024-01-01T10:00:00Z", ["o1", "i1", "i2"]),
    ]
    for event_id, activity, ts, objs in events:
        cur.execute("INSERT INTO event VALUES (?, ?)", (event_id, activity))
        cur.execute(
            f'INSERT INTO "event_{ACTIVITIES[activity]}" VALUES (?, ?, ?)',
            (event_id, ts, "ann"),
        )
        for obj_id in objs:
            cur.execute("INSERT INTO event_object VALUES (?, ?, '')", (event_id, obj_id))
    con.commit()
    con.close()


@pytest.fixture(scope="module")
def spaced_log(tmp_path_factory):
    path = tmp_path_factory.mktemp("spaced") / "spaced.sqlite"
    _build_log(path)
    return str(path)


@pytest.fixture(params=["scanner", "python"])
def sqlite_reader(request, monkeypatch):
    """Run each test through both SQLite staging paths of the DuckDB importer."""
    if request.param == "python":
        monkeypatch.setattr(importer_db, "_load_sqlite_scanner", lambda conn: False)
    elif not importer_db._load_sqlite_scanner(importer_db.duckdb.connect()):
        pytest.skip("sqlite_scanner extension not available")
    return request.param


def _duckdb_names(path):
    db = import_ocel_db(path)
    try:
        events = dict(db.conn.execute("SELECT event_id, activity FROM events").fetchall())
        objects = dict(db.conn.execute("SELECT obj_id, obj_type FROM objects").fetchall())
        return events, objects, sorted(db.object_types)
    finally:
        db.close()


def _polars_names(path):
    log = import_ocel(path)
    events = dict(zip(log.events["_eventId"].to_list(), log.events["_activity"].to_list()))
    objects = dict(zip(log.objects["_objId"].to_list(), log.objects["_objType"].to_list()))
    return events, objects, sorted(log.object_types)


def test_duckdb_importer_keeps_names_from_sqlite(spaced_log, sqlite_reader):
    events, objects, object_types = _duckdb_names(spaced_log)
    assert set(events.values()) == set(ACTIVITIES)
    assert events["e4"] == "Ship  Order's Parcel"
    assert set(objects.values()) == set(OBJECT_TYPES)
    assert object_types == sorted(OBJECT_TYPES)

    # Attributes and timestamps still come from the per-type tables, which
    # are found through the suffix.
    db = import_ocel_db(spaced_log)
    try:
        attrs = db.conn.execute(
            "SELECT DISTINCT obj_id, priority FROM object_attribute_history ORDER BY obj_id"
        ).fetchall()
        clerks = db.conn.execute("SELECT DISTINCT clerk FROM events").fetchall()
        timestamps = db.conn.execute("SELECT count(timestamp_unix) FROM events").fetchone()
    finally:
        db.close()
    assert attrs == [("i1", "high"), ("i2", "high"), ("o1", "high")]
    assert clerks == [("ann",)]
    assert timestamps == (4,)


def test_both_importers_return_the_same_names(spaced_log, sqlite_reader):
    db_events, db_objects, db_types = _duckdb_names(spaced_log)
    pl_events, pl_objects, pl_types = _polars_names(spaced_log)
    assert db_events == pl_events
    assert db_objects == pl_objects
    assert db_types == pl_types


def test_sqlite_names_match_json_names_in_duckdb_importer(sqlite_reader):
    """The same log as SQLite and as JSON yields the same names."""
    from_sqlite = _duckdb_names(str(TEST_DATA / "container_logistics.sqlite"))
    from_json = _duckdb_names(str(TEST_DATA / "container_logistics.json"))
    assert set(from_sqlite[0].values()) == set(from_json[0].values())
    assert "Register Customer Order" in set(from_sqlite[0].values())
    assert from_sqlite[2] == from_json[2]


def _in_canonical_order(occn_input):
    """The relations in one fixed order, whichever backend read them.

    Discovery is sensitive to the order of events with equal timestamps, and
    the two backends return rows in different orders. Fixing that order inside
    ``extract_occn_input`` is a separate change; here it is fixed up front so
    the test compares names only.
    """
    relations = (
        occn_input.event_log_for_miner.drop_duplicates(["event_id", "object"])
        .sort_values(["event_timestamp", "event_id", "object"], kind="stable", ignore_index=True)
    )
    return dataclasses.replace(occn_input, event_log_for_miner=relations)


def test_occn_is_the_same_from_both_importers(sqlite_reader):
    """Found reviewing the OCCN crash fixes: identical relations, different nets."""
    path = str(TEST_DATA / "container_logistics.sqlite")
    from_polars = _in_canonical_order(extract_occn_input(import_ocel(path)))
    ocel_db = import_ocel_db(path)
    try:
        from_db = _in_canonical_order(extract_occn_input(ocel_db))
    finally:
        ocel_db.close()
    occn_polars = discover_occn(from_polars, relativeOccuranceThreshold=0)
    occn_db = discover_occn(from_db, relativeOccuranceThreshold=0)
    assert "Register Customer Order" in occn_db.activities
    assert "Customer Order" in occn_db.object_types
    assert occn_db == occn_polars
