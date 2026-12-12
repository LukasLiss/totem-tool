import duckdb

from totem_lib.decision_mining import object_attributes_of_type


class _Db:
    """Stands in for OcelDuckDB: the function only uses .conn."""

    def __init__(self, conn):
        self.conn = conn


def _log():
    conn = duckdb.connect()
    conn.execute(
        'CREATE TABLE objects (obj_id VARCHAR, obj_type VARCHAR, '
        'price VARCHAR, capacity VARCHAR, "delivery status" VARCHAR)'
    )
    conn.execute(
        'CREATE TABLE object_attribute_history (obj_id VARCHAR, timestamp_unix BIGINT, '
        'price VARCHAR, capacity VARCHAR, "delivery status" VARCHAR)'
    )
    conn.execute("""
        INSERT INTO objects VALUES
            ('o1', 'order', '10', NULL, NULL),
            ('o2', 'order', NULL, NULL, NULL),
            ('t1', 'truck', NULL, '40', NULL)
    """)
    # "delivery status" is only set later, in the history
    conn.execute("INSERT INTO object_attribute_history VALUES ('o2', 100, NULL, NULL, 'sent')")
    return _Db(conn)

def test_only_attributes_of_the_type():
    db = _log()
    assert object_attributes_of_type(db, "order") == ["price", "delivery status"]
    assert object_attributes_of_type(db, "truck") == ["capacity"]


def test_unknown_type_has_no_attributes():
    assert object_attributes_of_type(_log(), "customer") == []
