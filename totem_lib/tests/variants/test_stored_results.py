import os
import tempfile

import duckdb
import pytest

from totem_lib.ocel import write_event_column, write_event_columns_to_file
from totem_lib.ocel.ocel_duckdb import create_ocel_schema
from totem_lib.variants import (
    column_fingerprint,
    list_stored_variants,
    read_stored_variants,
    write_stored_variants,
    write_stored_variants_to_file,
)

EXECUTIONS = {"e1": "o1", "e2": "o1", "e3": "o2"}
VARIANTS = {"e1": "variant_0", "e2": "variant_0", "e3": "variant_1"}
PAYLOAD = {"variants": [{"id": "variant_0", "support": 1}, {"id": "variant_1", "support": 1}]}


def _log_conn():
    conn = duckdb.connect(":memory:")
    create_ocel_schema(conn, [], [])
    conn.executemany(
        "INSERT INTO events VALUES (?, ?, ?)",
        [("e1", "a", 1), ("e2", "b", 2), ("e3", "a", 3)],
    )
    write_event_column(conn, "exec", EXECUTIONS)
    write_event_column(conn, "var", VARIANTS)
    return conn


def _store(conn, **overrides):
    kwargs = dict(
        execution_column="exec",
        variant_column="var",
        kind="custom",
        payload=PAYLOAD,
        metadata={"iso": "wl+vf2"},
    )
    kwargs.update(overrides)
    write_stored_variants(conn, **kwargs)


def test_nothing_stored_on_a_fresh_log():
    conn = _log_conn()
    assert list_stored_variants(conn) == []
    assert read_stored_variants(conn, "var") is None


def test_round_trip():
    conn = _log_conn()
    _store(conn)
    entry = read_stored_variants(conn, "var")
    assert entry["valid"] is True
    assert entry["execution_column"] == "exec"
    assert entry["kind"] == "custom"
    assert entry["metadata"] == {"iso": "wl+vf2"}
    assert entry["payload"] == PAYLOAD
    assert entry["created_at"].endswith("+00:00")

    (summary,) = list_stored_variants(conn)
    assert "payload" not in summary
    assert summary["variant_column"] == "var"
    assert summary["valid"] is True


def test_storing_again_replaces_the_result():
    conn = _log_conn()
    _store(conn)
    _store(conn, payload={"variants": []})
    assert len(list_stored_variants(conn)) == 1
    assert read_stored_variants(conn, "var")["payload"] == {"variants": []}


@pytest.mark.parametrize("column", ["exec", "var"])
def test_overwriting_a_column_invalidates_the_result(column):
    conn = _log_conn()
    _store(conn)
    changed = dict(EXECUTIONS if column == "exec" else VARIANTS)
    changed["e3"] = changed["e1"]
    write_event_column(conn, column, changed)
    assert read_stored_variants(conn, "var")["valid"] is False
    assert list_stored_variants(conn)[0]["valid"] is False


def test_rewriting_identical_values_keeps_the_result_valid():
    conn = _log_conn()
    _store(conn)
    write_event_column(conn, "exec", EXECUTIONS)
    assert read_stored_variants(conn, "var")["valid"] is True


def test_fingerprint_of_a_missing_column_is_none():
    conn = _log_conn()
    assert column_fingerprint(conn, "exec", "missing") is None


def test_storing_requires_existing_columns():
    conn = _log_conn()
    with pytest.raises(ValueError, match="do not exist"):
        _store(conn, variant_column="missing")


def test_fingerprint_is_order_independent():
    a, b = _log_conn(), _log_conn()
    # Rebuild b's columns in a different order of insertion.
    write_event_column(b, "exec", dict(reversed(list(EXECUTIONS.items()))))
    assert column_fingerprint(a, "exec", "var") == column_fingerprint(b, "exec", "var")


def test_file_helpers_round_trip():
    with tempfile.TemporaryDirectory() as tmp:
        path = os.path.join(tmp, "log.duckdb")
        conn = duckdb.connect(path)
        create_ocel_schema(conn, [], [])
        conn.executemany(
            "INSERT INTO events VALUES (?, ?, ?)",
            [("e1", "a", 1), ("e2", "b", 2), ("e3", "a", 3)],
        )
        conn.close()

        write_event_columns_to_file(path, {"exec": EXECUTIONS, "var": VARIANTS})
        write_stored_variants_to_file(
            path, execution_column="exec", variant_column="var", kind="custom", payload=PAYLOAD
        )
        conn = duckdb.connect(path, read_only=True)
        try:
            entry = read_stored_variants(conn, "var")
        finally:
            conn.close()
        assert entry["valid"] is True
        assert entry["payload"] == PAYLOAD
