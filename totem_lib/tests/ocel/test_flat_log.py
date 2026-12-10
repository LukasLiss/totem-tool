"""Case-centric ("flat") logs: XES, plain CSV and Excel with a column mapping."""

import gzip
import shutil
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).parent.parent.parent / "src"))

from totem_lib.ocel.flat_log import (
    FORMAT_AUTO,
    FlatLogMapping,
    FlatLogMappingError,
    flat_log_format,
    parse_timestamp,
    pattern_to_strptime,
    preview_flat_log,
    suggest_timestamp_format,
)
from totem_lib.ocel.importer_db import import_ocel_db

XES = Path(__file__).parent.parent.parent / "example_data" / "order_handling_case_log.xes"


def _rows(db, sql):
    return db.conn.execute(sql).fetchall()


# ---------------------------------------------------------------------------
# Timestamps
# ---------------------------------------------------------------------------

@pytest.mark.parametrize("pattern,expected", [
    ("yyyy-MM-dd HH:mm:ss", "%Y-%m-%d %H:%M:%S"),
    ("dd.MM.yyyy HH:mm", "%d.%m.%Y %H:%M"),
    ("yyyy-MM-dd'T'HH:mm:ss.SSSXXX", "%Y-%m-%dT%H:%M:%S.%f%z"),
    ("MM/dd/yyyy hh:mm a", "%m/%d/%Y %I:%M %p"),
    ("%d/%m/%Y", "%d/%m/%Y"),
])
def test_pattern_to_strptime(pattern, expected):
    assert pattern_to_strptime(pattern) == expected


def test_parse_timestamp_formats():
    assert parse_timestamp("01.03.2024 09:05", "dd.MM.yyyy HH:mm") == "2024-03-01T09:05:00+00:00"
    assert parse_timestamp("2024-03-01T09:00:00.000+01:00", FORMAT_AUTO) == "2024-03-01T09:00:00+01:00"
    assert parse_timestamp("1709283600", "unix_s") == "2024-03-01T09:00:00+00:00"
    assert parse_timestamp("1709283600000", "unix_ms") == "2024-03-01T09:00:00+00:00"
    assert parse_timestamp("not a date", "dd.MM.yyyy") is None
    assert parse_timestamp("", FORMAT_AUTO) is None


def test_parse_timestamp_time_zone():
    # Values without a zone are read in the chosen one, summer time included.
    berlin = "Europe/Berlin"
    assert parse_timestamp("01.03.2024 09:00", "dd.MM.yyyy HH:mm", berlin) == "2024-03-01T09:00:00+01:00"
    assert parse_timestamp("01.07.2024 09:00", "dd.MM.yyyy HH:mm", berlin) == "2024-07-01T09:00:00+02:00"
    assert parse_timestamp("2024-03-01 09:00:00", "auto", "America/New_York") == "2024-03-01T09:00:00-05:00"
    # An offset in the data wins; Unix time is absolute.
    assert parse_timestamp("2024-03-01T09:00:00+00:00", "auto", berlin) == "2024-03-01T09:00:00+00:00"
    assert parse_timestamp("1709283600", "unix_s", berlin) == "2024-03-01T09:00:00+00:00"
    assert parse_timestamp("01.03.2024 09:00", "dd.MM.yyyy HH:mm", None) == "2024-03-01T09:00:00+00:00"


def test_unknown_time_zone_is_rejected():
    with pytest.raises(FlatLogMappingError, match="Unknown time zone"):
        parse_timestamp("2024-03-01", "auto", "Mars/Olympus_Mons")
    with pytest.raises(FlatLogMappingError, match="Unknown time zone"):
        FlatLogMapping.from_dict({"columns": [
            {"column": "c", "role": "object_id"},
            {"column": "a", "role": "activity"},
            {"column": "t", "role": "timestamp", "timezone": "Nowhere/Land"},
        ]})


def test_suggest_timestamp_format():
    assert suggest_timestamp_format(["2024-03-01 09:00:00", "2024-03-02T10:00:00Z"]) == FORMAT_AUTO
    assert suggest_timestamp_format(["13.03.2024 09:00", "01.04.2024 10:00"]) == "dd.MM.yyyy HH:mm"
    assert suggest_timestamp_format(["03/13/2024 09:00:00"]) == "MM/dd/yyyy HH:mm:ss"
    assert suggest_timestamp_format(["hello"]) is None


def test_format_detection():
    assert flat_log_format("log.xes") == "xes"
    assert flat_log_format("log.XES.gz") == "xes"
    assert flat_log_format("log.xes_AbC123.gz") == "xes"  # Django's de-duplicated name
    assert flat_log_format("log.csv") == "csv"
    assert flat_log_format("log.json") is None


# ---------------------------------------------------------------------------
# XES
# ---------------------------------------------------------------------------

def test_xes_preview_flattens_traces_and_suggests_roles():
    preview = preview_flat_log(XES.read_bytes(), XES.name)
    assert preview["format"] == "xes"
    assert preview["kind"] == "flat"
    names = [c["name"] for c in preview["columns"]]
    # Trace attributes first, prefixed; <global> defaults are not data.
    assert names[:3] == ["case:concept:name", "case:customer", "case:order value"]
    assert "concept:name" in names and "time:timestamp" in names
    assert "__INVALID__" not in {v for row in preview["rows"] for v in row}
    assert len(preview["rows"]) == 8

    roles = {c["name"]: c["suggestion"] for c in preview["columns"]}
    assert roles["case:concept:name"] == {"role": "object_id", "object_type": "case"}
    assert roles["concept:name"]["role"] == "activity"
    assert roles["time:timestamp"] == {"role": "timestamp", "format": "auto"}
    assert roles["org:resource"] == {"role": "resource", "object_type": "resource"}
    assert roles["case:customer"] == {"role": "object_attribute", "target": "case:concept:name"}
    assert roles["lifecycle:transition"]["role"] == "event_attribute"


def test_xes_preview_tolerates_a_truncated_sample():
    data = XES.read_bytes()
    preview = preview_flat_log(data[: len(data) // 2], XES.name, truncated=True)
    assert 0 < len(preview["rows"]) < 8


def test_xes_import_with_suggested_mapping():
    db = import_ocel_db(str(XES))
    try:
        assert _rows(db, "SELECT COUNT(*) FROM events") == [(8,)]
        types = dict(_rows(db, "SELECT obj_type, COUNT(*) FROM objects GROUP BY 1"))
        assert types == {"case": 3, "resource": 4}
        # Order 1's events, in order, with their resource linked as an object.
        rows = _rows(db, """
            SELECT e.activity, e.timestamp_unix
            FROM events e JOIN event_object eo USING (event_id)
            WHERE eo.obj_id = 'order-1' ORDER BY e.timestamp_unix
        """)
        assert [r[0] for r in rows] == ["Register order", "Check credit", "Ship goods"]
        assert rows[0][1] == 1709280000  # 2024-03-01T09:00+01:00
        assert _rows(db, "SELECT customer FROM objects WHERE obj_id = 'order-2'") == [("Globex",)]
        assert _rows(db, """
            SELECT COUNT(*) FROM event_object WHERE obj_id = 'Bob'
        """) == [(3,)]
    finally:
        db.close()


def test_xes_gz_import(tmp_path):
    target = tmp_path / "orders.xes.gz"
    with open(XES, "rb") as src, gzip.open(target, "wb") as dst:
        shutil.copyfileobj(src, dst)
    db = import_ocel_db(str(target))
    try:
        assert _rows(db, "SELECT COUNT(*) FROM events") == [(8,)]
    finally:
        db.close()


def test_xes_import_with_custom_mapping():
    mapping = {
        "columns": [
            {"column": "case:concept:name", "role": "object_id", "object_type": "Order"},
            {"column": "concept:name", "role": "activity"},
            {"column": "lifecycle:transition", "role": "activity"},
            {"column": "time:timestamp", "role": "timestamp", "format": "auto"},
            {"column": "org:resource", "role": "ignore"},
            {"column": "case:customer", "role": "object_id", "object_type": "Customer"},
        ],
    }
    db = import_ocel_db(str(XES), mapping=mapping)
    try:
        types = dict(_rows(db, "SELECT obj_type, COUNT(*) FROM objects GROUP BY 1"))
        assert types == {"Order": 3, "Customer": 2}
        acts = {r[0] for r in _rows(db, "SELECT DISTINCT activity FROM events")}
        assert "Register order - complete" in acts
    finally:
        db.close()


# ---------------------------------------------------------------------------
# Plain CSV
# ---------------------------------------------------------------------------

CSV_TEXT = (
    "Case ID;Activity;Start Time;Resource;Cost\n"
    "c1;Register;01.03.2024 09:00;Alice;10\n"
    "c1;Approve;01.03.2024 10:30;Bob;\n"
    "c2;Register;02.03.2024 08:00;Alice;12\n"
    ";Orphan;02.03.2024 08:30;Alice;1\n"
)


def test_csv_preview_detects_delimiter_and_roles():
    preview = preview_flat_log(CSV_TEXT.encode(), "log.csv")
    assert preview["delimiter"] == ";"
    assert preview["kind"] == "flat"
    roles = {c["name"]: c["suggestion"] for c in preview["columns"]}
    assert roles["Case ID"] == {"role": "object_id", "object_type": "case"}
    assert roles["Activity"]["role"] == "activity"
    assert roles["Start Time"] == {"role": "timestamp", "format": "dd.MM.yyyy HH:mm"}
    assert roles["Resource"]["role"] == "resource"
    assert roles["Cost"]["role"] == "event_attribute"


def test_ocel_csv_is_recognised_and_needs_no_mapping():
    text = "id,activity,timestamp,ot:order\ne1,Create,2024-01-01T00:00:00Z,o1\n"
    assert preview_flat_log(text.encode(), "log.csv")["kind"] == "ocel_csv"


def test_csv_import_with_mapping(tmp_path):
    path = tmp_path / "log.csv"
    path.write_text(CSV_TEXT, encoding="utf-8")
    mapping = FlatLogMapping.suggested(str(path))
    db = import_ocel_db(str(path), mapping=mapping)
    try:
        # The row without a case id is skipped.
        assert _rows(db, "SELECT COUNT(*) FROM events") == [(3,)]
        assert _rows(db, "SELECT timestamp_unix FROM events WHERE activity = 'Approve'") == [(1709289000,)]
        assert _rows(db, "SELECT Cost FROM events WHERE activity = 'Approve'") == [(None,)]
    finally:
        db.close()


def test_csv_auto_format_parses_what_the_preview_check_accepts(tmp_path):
    # "auto" in the dialog accepts day-first dates; the import must too.
    path = tmp_path / "log.csv"
    path.write_text(CSV_TEXT, encoding="utf-8")
    mapping = {
        "delimiter": ";",
        "columns": [
            {"column": "Case ID", "role": "object_id"},
            {"column": "Activity", "role": "activity"},
            {"column": "Start Time", "role": "timestamp", "format": "auto"},
        ],
    }
    db = import_ocel_db(str(path), mapping=mapping)
    try:
        assert _rows(db, "SELECT MIN(timestamp_unix) FROM events") == [(1709283600,)]
    finally:
        db.close()


def test_csv_import_in_a_time_zone(tmp_path):
    path = tmp_path / "log.csv"
    path.write_text(CSV_TEXT, encoding="utf-8")
    mapping = {
        "delimiter": ";",
        "columns": [
            {"column": "Case ID", "role": "object_id"},
            {"column": "Activity", "role": "activity"},
            {"column": "Start Time", "role": "timestamp", "format": "dd.MM.yyyy HH:mm",
             "timezone": "Europe/Berlin"},
        ],
    }
    db = import_ocel_db(str(path), mapping=mapping)
    try:
        # 01.03.2024 09:00 in Berlin is 08:00 UTC.
        assert _rows(db, "SELECT MIN(timestamp_unix) FROM events") == [(1709280000,)]
    finally:
        db.close()


def test_import_report_counts_what_was_skipped(tmp_path):
    path = tmp_path / "log.csv"
    path.write_text(
        CSV_TEXT
        + "c3;Register;2024-03-05 10:00;Alice;3\n"   # other format: skipped
        + "c3;;05.03.2024 11:00;Alice;3\n",          # no activity: skipped
        encoding="utf-8",
    )
    mapping = {
        "delimiter": ";",
        "columns": [
            {"column": "Case ID", "role": "object_id"},
            {"column": "Activity", "role": "activity"},
            {"column": "Start Time", "role": "timestamp", "format": "dd.MM.yyyy HH:mm"},
        ],
    }
    report = {}
    import_ocel_db(str(path), mapping=mapping, import_report=report).close()
    assert report["rows"] == 6
    assert report["events"] == 3
    assert report["skipped_no_object"] == 1
    assert report["skipped_no_activity"] == 1
    assert report["skipped_bad_timestamp"] == 1
    assert report["bad_timestamp_example"] == "2024-03-05 10:00"
    assert report["timestamp_format"] == "dd.MM.yyyy HH:mm"
    assert report["timezone"] == "UTC"


def test_csv_wrong_timestamp_format_names_an_example(tmp_path):
    path = tmp_path / "log.csv"
    path.write_text(CSV_TEXT, encoding="utf-8")
    mapping = {
        "delimiter": ";",
        "columns": [
            {"column": "Case ID", "role": "object_id"},
            {"column": "Activity", "role": "activity"},
            {"column": "Start Time", "role": "timestamp", "format": "yyyy-MM-dd"},
        ],
    }
    with pytest.raises(FlatLogMappingError, match="01.03.2024 09:00"):
        import_ocel_db(str(path), mapping=mapping)


@pytest.mark.parametrize("columns,message", [
    ([{"column": "a", "role": "activity"}, {"column": "t", "role": "timestamp"}], "object id"),
    ([{"column": "c", "role": "object_id"}, {"column": "t", "role": "timestamp"}], "activity"),
    ([{"column": "c", "role": "object_id"}, {"column": "a", "role": "activity"}], "timestamp"),
    ([{"column": "c", "role": "nonsense"}], "Unknown role"),
])
def test_invalid_mappings_are_rejected(columns, message):
    with pytest.raises(FlatLogMappingError, match=message):
        FlatLogMapping.from_dict({"columns": columns})


# ---------------------------------------------------------------------------
# Regressions found in review (#451)
# ---------------------------------------------------------------------------

def _csv(tmp_path, text, encoding="utf-8", name="log.csv"):
    path = tmp_path / name
    path.write_bytes(text.encode(encoding))
    return str(path)


BASE_COLS = [
    {"column": "case", "role": "object_id"},
    {"column": "act", "role": "activity"},
    {"column": "ts", "role": "timestamp", "format": "auto"},
]


def test_events_with_equal_timestamps_keep_file_order(tmp_path):
    # Analyses break ties with ORDER BY timestamp_unix, event_id; unpadded
    # ids put "e10" before "e2".
    rows = "".join(f"c1;Step{i};2024-01-01\n" for i in range(1, 13))
    db = import_ocel_db(_csv(tmp_path, "case;act;ts\n" + rows),
                        mapping={"delimiter": ";", "columns": BASE_COLS})
    try:
        order = [r[0] for r in _rows(db, "SELECT activity FROM events ORDER BY timestamp_unix, event_id")]
        assert order == [f"Step{i}" for i in range(1, 13)]
    finally:
        db.close()


def test_attribute_names_that_clash_ignoring_case_are_renamed(tmp_path):
    path = _csv(tmp_path, "case;act;ts;Activity;Status;status\nc1;A;2024-01-01;x;open;o\n")
    report = {}
    mapping = {"delimiter": ";", "columns": BASE_COLS + [
        {"column": "Activity", "role": "event_attribute"},
        {"column": "Status", "role": "event_attribute"},
        {"column": "status", "role": "event_attribute"},
    ]}
    db = import_ocel_db(path, mapping=mapping, import_report=report)
    try:
        assert _rows(db, 'SELECT activity, "Activity_attr", "Status", "status_2" FROM events') == [
            ("A", "x", "open", "o")
        ]
    finally:
        db.close()
    assert report["renamed_attributes"] == {"Activity": "Activity_attr", "status": "status_2"}


def test_auto_reads_the_whole_column_with_one_format(tmp_path):
    # 13/03 only fits day-first, 03/14 only month-first; reading each row with
    # whatever fits mixed both orders in one column.
    path = _csv(tmp_path, "case;act;ts\nc1;A;13/03/2024 10:00:00\nc1;B;14/03/2024 10:00:00\nc1;C;03/15/2024 10:00:00\n")
    report = {}
    db = import_ocel_db(path, mapping={"delimiter": ";", "columns": BASE_COLS}, import_report=report)
    try:
        assert [r[0] for r in _rows(db, "SELECT activity FROM events ORDER BY 1")] == ["A", "B"]
    finally:
        db.close()
    assert report["timestamp_format"] == "dd/MM/yyyy HH:mm:ss"
    assert report["skipped_bad_timestamp"] == 1
    assert report["bad_timestamp_example"] == "03/15/2024 10:00:00"


def test_ambiguous_day_month_order_is_flagged():
    from totem_lib.ocel.flat_log import check_timestamp_format

    check = check_timestamp_format(["03/04/2024 10:00:00", "05/06/2024 11:00:00"], "auto")
    assert check["format"] == "dd/MM/yyyy HH:mm:ss"
    assert check["results"][0] == "2024-04-03T10:00:00+00:00"
    (alt,) = check["ambiguous_with"]
    assert alt["format"] == "MM/dd/yyyy HH:mm:ss"
    assert alt["as_other"] == "2024-03-04T10:00:00+00:00"
    # Unambiguous samples, and ISO read two equivalent ways, are not flagged.
    assert check_timestamp_format(["13/04/2024 10:00:00"], "auto")["ambiguous_with"] == []
    assert check_timestamp_format(["2024-03-01 10:00:00"], "auto")["ambiguous_with"] == []


def test_windows_1252_csv_is_detected(tmp_path):
    from totem_lib.ocel.flat_log import detect_encoding

    text = "case;act;ts;Größe\nc1;Prüfung;2024-01-01;groß\n"
    preview = preview_flat_log(text.encode("cp1252"), "x.csv")
    assert preview["encoding"] == "windows-1252"
    assert [c["name"] for c in preview["columns"]][-1] == "Größe"
    db = import_ocel_db(_csv(tmp_path, text, "cp1252"), mapping={"delimiter": ";", "columns": BASE_COLS})
    try:
        assert _rows(db, "SELECT activity FROM events") == [("Prüfung",)]
    finally:
        db.close()
    assert detect_encoding("Größe".encode("utf-8")) == "utf-8-sig"
    assert detect_encoding("﻿a;b".encode("utf-16")) == "utf-16"
    # A sample cut inside a multi-byte character is still UTF-8.
    assert detect_encoding("aaö".encode("utf-8")[:-1]) == "utf-8-sig"


def test_utf16_excel_export_and_explicit_encoding(tmp_path):
    text = "case\tact\tts\nc1\tPrüfung\t2024-01-01\n"
    path = _csv(tmp_path, text, "utf-16", name="log.txt")
    db = import_ocel_db(path, mapping={"columns": BASE_COLS})
    try:
        assert _rows(db, "SELECT activity FROM events") == [("Prüfung",)]
    finally:
        db.close()
    with pytest.raises(FlatLogMappingError, match="Unknown text encoding"):
        FlatLogMapping.from_dict({"encoding": "klingon", "columns": BASE_COLS})


def test_cells_over_128_kb_import(tmp_path):
    path = _csv(tmp_path, "case;act;ts;note\nc1;A;2024-01-01;" + "x" * 300_000 + "\n")
    mapping = {"delimiter": ";", "columns": BASE_COLS + [{"column": "note", "role": "event_attribute"}]}
    db = import_ocel_db(path, mapping=mapping)
    try:
        assert _rows(db, "SELECT length(note) FROM events") == [(300_000,)]
    finally:
        db.close()


def test_gzip_preview_does_not_inflate_without_limit():
    from totem_lib.ocel import flat_log

    # About 1 GB of zeros after a valid XES start compresses to ~1 MB.
    header = XES.read_bytes()[:2000]
    compressor = __import__("zlib").compressobj(9, 8, 31)
    blob = compressor.compress(header)
    chunk = b"\0" * (1 << 20)
    for _ in range(1024):
        blob += compressor.compress(chunk)
    blob += compressor.flush()
    assert len(blob) < 2 * 1024 * 1024

    inflated, cut = flat_log._decompress_prefix(blob)
    assert cut and len(inflated) <= flat_log.PREVIEW_MAX_DECOMPRESSED
    preview = preview_flat_log(blob, "bomb.xes.gz")
    assert preview["truncated"] is True


def test_xes_with_megabytes_of_log_metadata_before_the_first_trace(tmp_path):
    # The BPI Challenge 2015 logs carry ~6 MB of log-level statistics before
    # the first trace; a byte prefix of the file then holds no event.
    from totem_lib.ocel.flat_log import preview_flat_log_file

    text = XES.read_text(encoding="utf-8")
    metadata = '  <int key="01_HOOFD_101" value="843"/>\n' * 180_000
    big = text.replace("  <trace>", metadata + "  <trace>", 1)
    path = tmp_path / "big_header.xes"
    path.write_text(big, encoding="utf-8")
    assert path.stat().st_size > 6 * 1024 * 1024

    preview = preview_flat_log_file(str(path))
    roles = {c["name"]: c["suggestion"]["role"] for c in preview["columns"]}
    assert roles["case:concept:name"] == "object_id"
    assert len(preview["rows"]) == 8

    db = import_ocel_db(str(path))  # no mapping: the suggested one
    try:
        assert _rows(db, "SELECT COUNT(*) FROM events") == [(8,)]
    finally:
        db.close()


# ---------------------------------------------------------------------------
# Review fixes
# ---------------------------------------------------------------------------

def test_repeated_header_names_never_clash_with_real_ones():
    from totem_lib.ocel.flat_log import _unique_names

    assert _unique_names(["a", "a", "a (2)"]) == ["a", "a (3)", "a (2)"]
    assert _unique_names(["x", "", "x", "x"]) == ["x", "column_2", "x (2)", "x (3)"]


@pytest.mark.parametrize("value,expected", [
    ("2024-03-01T10:00:00.5+01:00", "2024-03-01T10:00:00.500000+01:00"),
    ("2024-03-01T10:00:00.1234567+01:00", "2024-03-01T10:00:00.123456+01:00"),
    ("2024-03-01T10:00:00.12Z", "2024-03-01T10:00:00.120000+00:00"),
])
def test_iso_fractions_of_any_length(value, expected):
    # Python 3.10's fromisoformat takes only 3 or 6 digits; the result must
    # not depend on the interpreter.
    assert parse_timestamp(value, "auto") == expected
    assert parse_timestamp(value, "iso") == expected
    assert suggest_timestamp_format([value]) == FORMAT_AUTO


def test_object_attribute_history_follows_time_not_file_order(tmp_path):
    path = tmp_path / "log.csv"
    path.write_text(
        "case;activity;time;status\n"
        "c1;Close;2024-03-05 10:00:00;closed\n"
        "c1;Open;2024-03-01 10:00:00;open\n"
        "c1;Review;2024-03-03 10:00:00;review\n"
        "c1;Check;2024-03-02 10:00:00;open\n",
        encoding="utf-8",
    )
    mapping = {
        "columns": [
            {"column": "case", "role": "object_id"},
            {"column": "activity", "role": "activity"},
            {"column": "time", "role": "timestamp", "format": "yyyy-MM-dd HH:mm:ss"},
            {"column": "status", "role": "object_attribute"},
        ],
    }
    db = import_ocel_db(str(path), mapping=mapping)
    try:
        history = _rows(db, """
            SELECT timestamp_unix, status FROM object_attribute_history
            WHERE obj_id = 'c1' ORDER BY timestamp_unix
        """)
        # Initial value "open" (the earliest event), then review on 03-03,
        # closed on 03-05; the second "open" on 03-02 is no change.
        assert [v for _, v in history] == ["open", "review", "closed"]
        assert history[0][0] == 0
        assert history[1][0] == 1709460000  # 2024-03-03T10:00Z
        assert history[2][0] == 1709632800  # 2024-03-05T10:00Z
    finally:
        db.close()


def test_a_change_back_seen_later_in_the_file_is_kept(tmp_path):
    # Same value on 03-01 and 03-05 next to each other in the file; a row
    # further down shows another value on 03-03 in between.
    path = tmp_path / "log.csv"
    path.write_text(
        "case;activity;time;status\n"
        "c1;A;2024-03-01 10:00:00;open\n"
        "c1;B;2024-03-05 10:00:00;open\n"
        "c1;C;2024-03-03 10:00:00;held\n",
        encoding="utf-8",
    )
    mapping = {
        "columns": [
            {"column": "case", "role": "object_id"},
            {"column": "activity", "role": "activity"},
            {"column": "time", "role": "timestamp", "format": "yyyy-MM-dd HH:mm:ss"},
            {"column": "status", "role": "object_attribute"},
        ],
    }
    db = import_ocel_db(str(path), mapping=mapping)
    try:
        history = _rows(db, """
            SELECT status FROM object_attribute_history WHERE obj_id = 'c1' ORDER BY timestamp_unix
        """)
        assert [v for (v,) in history] == ["open", "held", "open"]
    finally:
        db.close()


def test_xes_keys_the_mapping_does_not_list_are_kept():
    # The dialog lists only the keys of its sample; one that first shows up
    # later is not in the mapping and must not be dropped unseen.
    mapping = {
        "columns": [
            {"column": "case:concept:name", "role": "object_id", "object_type": "case"},
            {"column": "concept:name", "role": "activity"},
            {"column": "time:timestamp", "role": "timestamp", "format": "auto"},
            {"column": "lifecycle:transition", "role": "ignore"},
        ],
    }
    report = {}
    db = import_ocel_db(str(XES), mapping=mapping, import_report=report)
    try:
        unlisted = report["unlisted_attributes"]
        assert unlisted["org:resource"] == "org:resource"
        assert unlisted["case:customer"] == "customer"
        assert "lifecycle:transition" not in unlisted  # ignored on purpose
        assert _rows(db, "SELECT customer FROM objects WHERE obj_id = 'order-2'") == [("Globex",)]
        assert _rows(db, """
            SELECT COUNT(*) FROM events WHERE "org:resource" = 'Bob'
        """) == [(3,)]
    finally:
        db.close()


def test_csv_has_no_unlisted_attributes(tmp_path):
    path = tmp_path / "log.csv"
    path.write_text(CSV_TEXT, encoding="utf-8")
    mapping = {
        "delimiter": ";",
        "columns": [
            {"column": "Case ID", "role": "object_id"},
            {"column": "Activity", "role": "activity"},
            {"column": "Start Time", "role": "timestamp", "format": "dd.MM.yyyy HH:mm"},
        ],
    }
    report = {}
    db = import_ocel_db(str(path), mapping=mapping, import_report=report)
    try:
        assert report["unlisted_attributes"] == {}
        columns = {r[0] for r in _rows(db, "SELECT column_name FROM (DESCRIBE events)")}
        assert "Cost" not in columns and "Resource" not in columns
    finally:
        db.close()


@pytest.mark.parametrize("name,text,encoding", [
    ("semicolon.csv", "id;activity;timestamp;ot:order\ne1;Create;2024-01-01T00:00:00Z;o1\n", "utf-8"),
    ("tabs.tsv", "id\tactivity\ttimestamp\tot:order\ne1\tCreate\t2024-01-01T00:00:00Z\to1\n", "utf-8"),
    ("excel.txt", "id;activity;timestamp;ot:order\ne1;Prüfen;2024-01-01T00:00:00Z;o1\n", "cp1252"),
])
def test_ocel_csv_with_other_separators_and_encodings_imports(tmp_path, name, text, encoding):
    # The preview calls these OCEL 2.0 CSVs, so the client uploads them
    # without a mapping; the import must read them the same way.
    data = text.encode(encoding)
    assert preview_flat_log(data, name)["kind"] == "ocel_csv"
    path = tmp_path / name
    path.write_bytes(data)
    db = import_ocel_db(str(path))
    try:
        activity = "Prüfen" if encoding == "cp1252" else "Create"
        assert _rows(db, "SELECT event_id, activity FROM events") == [("e1", activity)]
        assert _rows(db, "SELECT obj_id, obj_type FROM objects") == [("o1", "order")]
    finally:
        db.close()


def test_type_prefixed_object_ids_never_merge_with_real_ones(tmp_path):
    # Resource "42" comes first, so the case "42" becomes "case:42" — which
    # must not merge with a case that is really called "case:42".
    path = tmp_path / "log.csv"
    path.write_text(
        "case;activity;time;resource\n"
        "7;A;2024-03-01 10:00:00;42\n"
        "42;B;2024-03-01 11:00:00;Ann\n"
        "case:42;C;2024-03-01 12:00:00;Ann\n",
        encoding="utf-8",
    )
    mapping = {
        "columns": [
            {"column": "case", "role": "object_id", "object_type": "case"},
            {"column": "activity", "role": "activity"},
            {"column": "time", "role": "timestamp", "format": "yyyy-MM-dd HH:mm:ss"},
            {"column": "resource", "role": "resource"},
        ],
    }
    db = import_ocel_db(str(path), mapping=mapping)
    try:
        cases = {r[0] for r in _rows(db, "SELECT obj_id FROM objects WHERE obj_type = 'case'")}
        assert len(cases) == 3
        assert {"7", "case:42"} <= cases
        assert _rows(db, "SELECT obj_type FROM objects WHERE obj_id = '42'") == [("resource",)]
    finally:
        db.close()


# ---------------------------------------------------------------------------
# Excel workbooks
# ---------------------------------------------------------------------------

def _xlsx(tmp_path, sheets, active=0, name="log.xlsx"):
    """A workbook with ``sheets`` = {title: [row, ...]}; rows are lists."""
    openpyxl = pytest.importorskip("openpyxl")
    book = openpyxl.Workbook()
    book.remove(book.active)
    for title, rows in sheets.items():
        ws = book.create_sheet(title)
        for row in rows:
            ws.append(row)
    book.active = active
    path = tmp_path / name
    book.save(path)
    return str(path)


def test_xlsx_format_detection():
    assert flat_log_format("log.xlsx") == "xlsx"
    assert flat_log_format("Log.XLSM") == "xlsx"
    assert flat_log_format("log.xls") is None  # old binary Excel


def test_xlsx_preview_converts_cells_like_a_csv_export(tmp_path):
    from datetime import date, datetime
    path = _xlsx(tmp_path, {"Log": [
        ["Case ID", "Activity", "Timestamp", "Amount", "Paid", "Due"],
        [45001022, "Register", datetime(2024, 3, 1, 9, 0), 12.5, True, date(2024, 4, 1)],  # Excel stores dates as datetimes
        [45001022, "Check", datetime(2024, 3, 1, 10, 30, 0, 250000), 7.0, False, None],
    ]})
    preview = preview_flat_log(open(path, "rb").read(), "log.xlsx")
    assert preview["format"] == "xlsx"
    assert preview["sheet"] == "Log" and preview["sheets"] == ["Log"]
    assert preview["rows"][0] == ["45001022", "Register", "2024-03-01 09:00:00", "12.5", "true", "2024-04-01 00:00:00"]
    assert preview["rows"][1][2] == "2024-03-01 10:30:00.250000"
    assert preview["rows"][1][3] == "7"  # Excel's 7.0
    roles = {c["name"]: c["suggestion"]["role"] for c in preview["columns"]}
    assert roles["Case ID"] == "object_id" and roles["Activity"] == "activity"
    assert roles["Timestamp"] == "timestamp"


def test_xlsx_picks_a_sheet_with_data_and_honours_a_chosen_one(tmp_path):
    path = _xlsx(tmp_path, {
        "Cover": [],
        "Orders": [["case", "activity", "time"], ["o1", "Create", "2024-03-01 09:00:00"]],
        "Items": [["item id", "step", "when"], ["i1", "Pick", "2024-03-02 09:00:00"]],
    }, active=0)
    data = open(path, "rb").read()
    preview = preview_flat_log(data, "log.xlsx")
    assert preview["sheet"] == "Orders"  # the active sheet is empty
    assert preview["sheets"] == ["Cover", "Orders", "Items"]
    items = preview_flat_log(data, "log.xlsx", sheet="Items")
    assert items["rows"] == [["i1", "Pick", "2024-03-02 09:00:00"]]
    with pytest.raises(FlatLogMappingError, match="no sheet named"):
        preview_flat_log(data, "log.xlsx", sheet="Nope")


def test_xlsx_prefers_the_log_over_a_small_cover_sheet(tmp_path):
    path = _xlsx(tmp_path, {
        "Info": [["Export of the purchasing system"], ["exported", "2024-04-02"]],
        "Log": [["case", "activity", "time"]] + [["o1", f"Step {i}", "2024-03-01 09:00:00"] for i in range(5)],
    }, active=0)
    assert preview_flat_log(open(path, "rb").read(), "log.xlsx")["sheet"] == "Log"


def test_xlsx_header_may_follow_empty_rows_and_trailing_empty_columns_are_dropped(tmp_path):
    path = _xlsx(tmp_path, {"Log": [
        [],
        ["case", "activity", "time", None, None],
        ["c1", "A", "2024-03-01 09:00:00", None, None],
        [None, None, None],
        ["c1", "B", "2024-03-01 10:00:00"],
    ]})
    preview = preview_flat_log(open(path, "rb").read(), "log.xlsx")
    assert [c["name"] for c in preview["columns"]] == ["case", "activity", "time"]
    assert len(preview["rows"]) == 2


def test_xlsx_import_with_a_chosen_sheet(tmp_path):
    path = _xlsx(tmp_path, {
        "Orders": [["case", "activity", "time"], ["o1", "Create", "2024-03-01 09:00:00"]],
        "Items": [["item", "step", "when"], ["i1", "Pick", "01.03.2024 10:00"], ["i1", "Pack", "01.03.2024 11:00"]],
    })
    mapping = FlatLogMapping.from_dict({"sheet": "Items", "columns": [
        {"column": "item", "role": "object_id", "object_type": "item"},
        {"column": "step", "role": "activity"},
        {"column": "when", "role": "timestamp", "format": "dd.MM.yyyy HH:mm", "timezone": "Europe/Berlin"},
    ]})
    report = {}
    db = import_ocel_db(path, mapping=mapping, import_report=report)
    try:
        assert _rows(db, "SELECT activity, timestamp_unix FROM events ORDER BY event_id") == [
            ("Pick", 1709283600), ("Pack", 1709287200),
        ]
        assert report["events"] == 2
    finally:
        db.close()


def test_xlsx_imports_without_a_mapping(tmp_path):
    from datetime import datetime
    path = _xlsx(tmp_path, {"Log": [
        ["Case ID", "Activity", "Timestamp"],
        ["c1", "A", datetime(2024, 3, 1, 9, 0)],
        ["c1", "B", datetime(2024, 3, 1, 10, 0)],
    ]})
    db = import_ocel_db(path)
    try:
        assert _rows(db, "SELECT COUNT(*) FROM events") == [(2,)]
    finally:
        db.close()


def test_a_broken_xlsx_is_reported():
    with pytest.raises(FlatLogMappingError, match="could not be read"):
        preview_flat_log(b"not a zip archive", "log.xlsx")


def _bomb_xlsx(tmp_path, member="xl/sharedStrings.xml", size=4 * 1024 * 1024):
    """A real workbook with one member swapped for ``size`` bytes of zeros:
    a few KB on disk claiming a 1000:1 expansion."""
    import zipfile
    path = Path(_xlsx(tmp_path, {"Log": [["Case ID", "Activity", "Timestamp"], ["c1", "A", "2024-03-01"]]}))
    with zipfile.ZipFile(path) as src:
        members = [(i, src.read(i)) for i in src.infolist() if i.filename != member]
    bomb = tmp_path / "bomb.xlsx"
    with zipfile.ZipFile(bomb, "w", zipfile.ZIP_DEFLATED, compresslevel=9) as dst:
        for info, data in members:
            dst.writestr(info, data)
        dst.writestr(member, b"\0" * size)
    assert bomb.stat().st_size < 64 * 1024
    return bomb


def test_an_xlsx_zip_bomb_is_refused_before_it_is_read(tmp_path):
    bomb = _bomb_xlsx(tmp_path)
    with pytest.raises(FlatLogMappingError, match="expands far beyond its size"):
        preview_flat_log(bomb.read_bytes(), "log.xlsx")
    with open(bomb, "rb") as handle:  # an upload, read in place
        with pytest.raises(FlatLogMappingError, match="expands far beyond its size"):
            preview_flat_log(handle, "log.xlsx")
    with pytest.raises(FlatLogMappingError, match="expands far beyond its size"):
        import_ocel_db(str(bomb))


def test_an_xlsx_file_object_is_previewed_in_place(tmp_path):
    path = _xlsx(tmp_path, {"Log": [["Case ID", "Activity", "Timestamp"], ["c1", "A", "2024-03-01 09:00"]]})
    with open(path, "rb") as handle:
        preview = preview_flat_log(handle, "log.xlsx")
    assert [c["name"] for c in preview["columns"]] == ["Case ID", "Activity", "Timestamp"]


# ---------------------------------------------------------------------------
# Start and end times
# ---------------------------------------------------------------------------

def test_start_and_end_columns_are_suggested(tmp_path):
    path = _csv(tmp_path, (
        "case,activity,Complete Timestamp,Start Timestamp\n"
        "c1,A,2024-03-01 09:30:00,2024-03-01 09:00:00\n"
    ))
    roles = {c["name"]: c["suggestion"]["role"]
             for c in preview_flat_log(open(path, "rb").read(), "log.csv")["columns"]}
    # The event happens at the start, whichever column comes first.
    assert roles["Start Timestamp"] == "timestamp"
    assert roles["Complete Timestamp"] == "end_timestamp"


def test_begin_and_end_columns_are_suggested(tmp_path):
    # German "Beginn" / "Ende": the end must not pass for the start.
    path = _csv(tmp_path, "Fall;Vorgang;Beginn;Ende\nc1;A;2024-03-01 09:00:00;2024-03-01 09:30:00\n")
    roles = {c["name"]: c["suggestion"]["role"]
             for c in preview_flat_log(open(path, "rb").read(), "log.csv")["columns"]}
    assert roles["Beginn"] == "timestamp" and roles["Ende"] == "end_timestamp"


def _suggested_roles(tmp_path, text):
    path = _csv(tmp_path, text)
    return {c["name"]: c["suggestion"]["role"]
            for c in preview_flat_log(open(path, "rb").read(), "log.csv")["columns"]}


def test_a_start_column_without_an_end_does_not_beat_the_timestamp(tmp_path):
    roles = _suggested_roles(tmp_path, (
        "Case ID,Activity,Timestamp,Case Start Date\n"
        "c1,A,2024-03-01 09:30:00,2024-03-01\n"
    ))
    assert roles["Timestamp"] == "timestamp"
    assert roles["Case Start Date"] == "event_attribute"


def test_end_is_matched_as_a_whole_word(tmp_path):
    # "Calendar", "Vendor", "Pending", "Weekend" hold no "end".
    roles = _suggested_roles(tmp_path, (
        "case,activity,Start Time,Calendar Time,Weekend Date\n"
        "c1,A,2024-03-01 09:00:00,2024-03-01 10:00:00,2024-03-02\n"
    ))
    assert roles["Start Time"] == "timestamp"
    assert roles["Calendar Time"] == "event_attribute"
    assert roles["Weekend Date"] == "event_attribute"


def test_camel_case_start_and_end_columns_are_suggested(tmp_path):
    roles = _suggested_roles(tmp_path, (
        "caseId,activityName,endTime,startTime\n"
        "c1,A,2024-03-01 09:30:00,2024-03-01 09:00:00\n"
    ))
    assert roles["startTime"] == "timestamp" and roles["endTime"] == "end_timestamp"


def test_a_single_time_column_is_the_timestamp_whatever_its_name(tmp_path):
    path = _csv(tmp_path, "case,activity,End Time\nc1,A,2024-03-01 09:30:00\n")
    roles = {c["name"]: c["suggestion"]["role"]
             for c in preview_flat_log(open(path, "rb").read(), "log.csv")["columns"]}
    assert roles["End Time"] == "timestamp"


def test_end_timestamp_is_stored_as_an_attribute(tmp_path):
    path = _csv(tmp_path, (
        "case,act,start,end,end_timestamp\n"
        "c1,A,01.03.2024 09:00,01.03.2024 09:45,user column\n"
        "c1,B,01.03.2024 10:00,,\n"
        "c1,C,01.03.2024 11:00,soon,\n"
    ))
    mapping = FlatLogMapping.from_dict({"columns": [
        {"column": "case", "role": "object_id"},
        {"column": "act", "role": "activity"},
        {"column": "start", "role": "timestamp", "format": "dd.MM.yyyy HH:mm", "timezone": "Europe/Berlin"},
        {"column": "end", "role": "end_timestamp"},
        {"column": "end_timestamp", "role": "event_attribute"},
    ]})
    report = {}
    db = import_ocel_db(path, mapping=mapping, import_report=report)
    try:
        assert _rows(db, "SELECT activity, timestamp_unix, end_timestamp FROM events ORDER BY event_id") == [
            ("A", 1709280000, "2024-03-01T09:45:00+01:00"),  # read in the start's zone
            ("B", 1709283600, None),
            ("C", 1709287200, None),
        ]
        # A data column of that name moves aside, and is reported.
        assert report["renamed_attributes"] == {"end_timestamp": "end_timestamp_2"}
        assert report["end_attribute"] == "end_timestamp"
        assert report["end_unparsed"] == 1 and report["end_unparsed_example"] == "soon"
        assert report["end_before_start"] == 0
    finally:
        db.close()


def test_end_before_start_is_counted(tmp_path):
    path = _csv(tmp_path, (
        "case,act,start,end\n"
        "c1,A,2024-03-01 09:00,2024-03-01 08:00\n"
        "c1,B,2024-03-01 10:00,2024-03-01 11:00\n"
    ))
    mapping = FlatLogMapping.from_dict({"columns": [
        {"column": "case", "role": "object_id"},
        {"column": "act", "role": "activity"},
        {"column": "start", "role": "timestamp", "format": "yyyy-MM-dd HH:mm"},
        {"column": "end", "role": "end_timestamp"},
    ]})
    report = {}
    db = import_ocel_db(path, mapping=mapping, import_report=report)
    try:
        assert _rows(db, "SELECT COUNT(*) FROM events") == [(2,)]  # kept
        assert report["end_before_start"] == 1
    finally:
        db.close()


LIFECYCLE_XES = """<?xml version="1.0" encoding="UTF-8"?>
<log xmlns="http://www.xes-standard.org/">
  <trace>
    <string key="concept:name" value="c1"/>
    {events}
  </trace>
</log>"""


def _lifecycle_xes(tmp_path, events):
    body = "".join(
        f'<event><string key="concept:name" value="{a}"/>'
        f'<string key="lifecycle:transition" value="{t}"/>'
        f'<date key="time:timestamp" value="2024-01-01T{hm}:00+00:00"/>'
        f'<string key="org:resource" value="{r}"/>'
        + (f'<string key="note" value="{note}"/>' if note else "")
        + "</event>"
        for a, t, hm, r, note in events
    )
    path = tmp_path / "lifecycle.xes"
    path.write_text(LIFECYCLE_XES.format(events=body), encoding="utf-8")
    return str(path)


def test_lifecycle_column_is_suggested_only_with_starts(tmp_path):
    with_starts = _lifecycle_xes(tmp_path, [("A", "start", "09:00", "u1", None), ("A", "complete", "09:10", "u1", None)])
    roles = {c["name"]: c["suggestion"]["role"]
             for c in preview_flat_log(open(with_starts, "rb").read(), "log.xes")["columns"]}
    assert roles["lifecycle:transition"] == "lifecycle"

    only_complete = _lifecycle_xes(tmp_path, [("A", "complete", "09:10", "u1", None)])
    roles = {c["name"]: c["suggestion"]["role"]
             for c in preview_flat_log(open(only_complete, "rb").read(), "log.xes")["columns"]}
    assert roles["lifecycle:transition"] == "event_attribute"


def test_start_and_complete_become_one_event_at_the_start(tmp_path):
    path = _lifecycle_xes(tmp_path, [
        ("Submit", "complete", "08:00", "u1", None),       # no start: an event at its time
        ("Check", "SCHEDULE", "08:30", "u1", None),        # another transition: its own event
        ("Check", "START", "09:00", "u1", "first"),
        ("Check", "COMPLETE", "09:45", "u2", "done"),      # completed by someone else
        ("Check", "start", "10:00", "u1", None),           # the activity again
        ("Check", "complete", "10:20", "u1", None),
        ("Approve", "start", "11:00", "u3", None),         # never completed
    ])
    report = {}
    db = import_ocel_db(path, import_report=report)  # the suggested mapping pairs them
    try:
        assert _rows(db, "SELECT activity, timestamp_unix, end_timestamp FROM events ORDER BY event_id") == [
            ("Submit", 1704096000, None),
            ("Check - SCHEDULE", 1704097800, None),
            ("Check", 1704099600, "2024-01-01T09:45:00+00:00"),
            ("Check", 1704103200, "2024-01-01T10:20:00+00:00"),
            ("Approve", 1704106800, None),
        ]
        # Both people who worked on it; the start's attributes win.
        assert _rows(db, "SELECT obj_id FROM event_object WHERE event_id = 'e0000000003' ORDER BY obj_id") == [
            ("c1",), ("u1",), ("u2",),
        ]
        assert _rows(db, "SELECT note FROM events WHERE event_id = 'e0000000003'") == [("first",)]
        assert report["rows"] == 7 and report["events"] == 5
        assert report["lifecycle_merged"] == 2
        assert report["lifecycle_open_starts"] == 1
        assert report["lifecycle_other"] == 1
    finally:
        db.close()


def test_a_completion_before_its_start_is_not_paired(tmp_path):
    path = _lifecycle_xes(tmp_path, [
        ("A", "start", "10:00", "u1", None),
        ("A", "complete", "09:00", "u1", None),  # earlier than the start: bad data
    ])
    report = {}
    db = import_ocel_db(path, import_report=report)
    try:
        assert _rows(db, "SELECT COUNT(*) FROM events") == [(2,)]
        assert report["lifecycle_merged"] == 0
    finally:
        db.close()


def test_pairs_are_matched_per_case(tmp_path):
    path = _csv(tmp_path, (
        "case,activity,lifecycle,time\n"
        "c1,A,start,2024-03-01 09:00:00\n"
        "c2,A,start,2024-03-01 09:05:00\n"
        "c2,A,complete,2024-03-01 09:10:00\n"
        "c1,A,complete,2024-03-01 09:30:00\n"
    ))
    preview = preview_flat_log(open(path, "rb").read(), "log.csv")
    assert {c["name"]: c["suggestion"]["role"] for c in preview["columns"]}["lifecycle"] == "lifecycle"
    db = import_ocel_db(path, mapping=FlatLogMapping.suggested(path))
    try:
        assert _rows(db, """
            SELECT o.obj_id, e.end_timestamp FROM events e JOIN event_object o USING (event_id)
            ORDER BY o.obj_id""") == [
            ("c1", "2024-03-01T09:30:00+00:00"),
            ("c2", "2024-03-01T09:10:00+00:00"),
        ]
    finally:
        db.close()


@pytest.mark.parametrize("extra,message", [
    ([{"column": "e1", "role": "end_timestamp"}, {"column": "e2", "role": "end_timestamp"}], "at most one end"),
    ([{"column": "l1", "role": "lifecycle"}, {"column": "l2", "role": "lifecycle"}], "at most one lifecycle"),
    ([{"column": "e1", "role": "end_timestamp"}, {"column": "l1", "role": "lifecycle"}], "not both"),
])
def test_invalid_end_and_lifecycle_mappings_are_rejected(extra, message):
    with pytest.raises(FlatLogMappingError, match=message):
        FlatLogMapping.from_dict({"columns": BASE_COLS + extra})
