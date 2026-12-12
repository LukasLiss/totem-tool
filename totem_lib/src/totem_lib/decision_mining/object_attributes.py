"""Object attributes per object type.

All object types share one ``objects`` table, so its columns are the attributes
of every type together. An attribute belongs to a type when at least one object
of that type has a value for it, in ``objects`` or in ``object_attribute_history``.
"""

from __future__ import annotations

from typing import List

_FIXED_OBJECT_COLUMNS = {"obj_id", "obj_type"}


def _quoted(column: str) -> str:
    """Column name safe to put in SQL, even with spaces or quotes in it."""
    return '"' + column.replace('"', '""') + '"'

def object_attributes_of_type(ocel_db, object_type: str) -> List[str]:
    """Names of the attributes that objects of ``object_type`` actually have."""
    conn = ocel_db.conn
    columns = [
        row[0]
        for row in conn.execute("DESCRIBE objects").fetchall()
        if row[0] not in _FIXED_OBJECT_COLUMNS
    ]
    if not columns:
        return []
    
    # COUNT(column) counts only the values that are not NULL
    in_objects = conn.execute(
        f"SELECT {', '.join(f'COUNT({_quoted(c)})' for c in columns)} "
        "FROM objects WHERE obj_type = ?",
        [object_type],
    ).fetchone()
    in_history = conn.execute(
        f"SELECT {', '.join(f'COUNT(h.{_quoted(c)})' for c in columns)} "
        "FROM object_attribute_history h "
        "JOIN objects o ON o.obj_id = h.obj_id "
        "WHERE o.obj_type = ?",
        [object_type],
    ).fetchone()

    return [
        column
        for column, n_objects, n_history in zip(columns, in_objects, in_history)
        if n_objects or n_history
    ]