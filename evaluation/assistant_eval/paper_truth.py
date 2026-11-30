"""
Ground truth for the paper suite, on public OCEL 2.0 logs.

The logs are the standard ones from ocel-standard.org that ship with totem_lib
(``totem_lib/test_data/small/*.json``; Zenodo DOIs in
``totem_lib/evaluation/datasets.py``). They are converted to DuckDB at run time
with the importer the app uses, so activity names keep their original spelling
("pick item", not "pickitem"). Every value is computed here with plain SQL,
independently of the assistant's tools.
"""

from __future__ import annotations

from typing import Any, Dict, List, Tuple

from .ground_truth import _df

# Sandbox key -> source file in totem_lib/test_data/small.
PUBLIC_LOGS: Dict[str, str] = {
    "logistics": "container_logistics.json",
    "om": "order-management.json",
    "p2p": "ocel2-p2p.json",
}
PROJECT_NAMES = {"logistics": "Logistics (OCEL)", "om": "Order management (OCEL)", "p2p": "Procure-to-pay (OCEL)"}

MIN_FREQ = 50  # a "bottleneck" must occur at least this often (rare pairs are noise)


def _one(conn, sql: str, params: List[Any] = ()) -> Any:
    return conn.execute(sql, list(params)).fetchone()[0]


def _types(conn) -> Dict[str, int]:
    return dict(conn.execute("SELECT obj_type, COUNT(*) FROM objects GROUP BY 1").fetchall())


def _lifecycle_mean(conn) -> Dict[str, float]:
    rows = conn.execute(
        """
        WITH life AS (
            SELECT o.obj_type, o.obj_id, MAX(e.timestamp_unix) - MIN(e.timestamp_unix) AS span
            FROM objects o JOIN event_object eo ON eo.obj_id = o.obj_id JOIN events e ON e.event_id = eo.event_id
            GROUP BY 1, 2)
        SELECT obj_type, AVG(span) FROM life GROUP BY 1
        """
    ).fetchall()
    return {t: float(v) for t, v in rows}


def _all_pairs(conn) -> List[Tuple[str, Tuple[str, str], Dict[str, float]]]:
    return [(t, pair, v) for t in _types(conn) for pair, v in _df(conn, t).items()]


def _bottlenecks(conn, obj_type: str = None) -> Dict[str, Any]:
    """The biggest bottleneck by total waiting time (impact) and by median wait (typical delay)."""
    pairs = [p for p in _all_pairs(conn) if obj_type is None or p[0] == obj_type]
    frequent = [p for p in pairs if p[2]["freq"] >= MIN_FREQ]
    by_total = max(frequent, key=lambda p: p[2]["total"])
    by_median = max(frequent, key=lambda p: p[2]["median"])
    return {
        "by_total": {"type": by_total[0], "pair": by_total[1], **by_total[2]},
        "by_median": {"type": by_median[0], "pair": by_median[1], **by_median[2]},
    }


def _logistics(conn) -> Dict[str, Any]:
    life = _lifecycle_mean(conn)
    top2 = sorted(life, key=life.get, reverse=True)[:2]
    container = "Container"
    return {
        "lifecycle_mean": life,
        "top2_lifecycle": top2,
        "bottleneck": _bottlenecks(conn),
        "containers_rescheduled_more_than_once": _one(conn, """
            SELECT COUNT(*) FROM (SELECT eo.obj_id FROM events e JOIN event_object eo USING (event_id)
            JOIN objects o USING (obj_id) WHERE e.activity = 'Reschedule Container' AND o.obj_type = ?
            GROUP BY 1 HAVING COUNT(*) > 1)""", [container]),
        "departed_share_pct": 100.0 * _one(conn, """
            SELECT COUNT(DISTINCT eo.obj_id) FROM events e JOIN event_object eo USING (event_id)
            JOIN objects o USING (obj_id) WHERE e.activity = 'Depart' AND o.obj_type = ?""", [container])
        / _types(conn)[container],
    }


def _order_management(conn) -> Dict[str, Any]:
    pay = conn.execute(
        """
        WITH o AS (
            SELECT eo.obj_id,
                   MIN(e.timestamp_unix) FILTER (WHERE e.activity = 'place order') AS placed,
                   MIN(e.timestamp_unix) FILTER (WHERE e.activity = 'pay order') AS paid,
                   COUNT(*) FILTER (WHERE e.activity = 'payment reminder') AS reminders
            FROM events e JOIN event_object eo USING (event_id) JOIN objects ob USING (obj_id)
            WHERE ob.obj_type = 'orders' GROUP BY 1)
        SELECT MEDIAN(paid - placed), AVG(paid - placed) FILTER (WHERE reminders = 0),
               AVG(paid - placed) FILTER (WHERE reminders > 0),
               MEDIAN(paid - placed) FILTER (WHERE reminders = 0), MEDIAN(paid - placed) FILTER (WHERE reminders > 0)
        FROM o
        """
    ).fetchone()
    oos = conn.execute(
        """
        SELECT eo.obj_id, 100.0 * COUNT(*) FILTER (WHERE e.activity = 'item out of stock')
                          / NULLIF(COUNT(*) FILTER (WHERE e.activity = 'pick item'), 0) AS rate
        FROM events e JOIN event_object eo USING (event_id) JOIN objects o USING (obj_id)
        WHERE o.obj_type = 'products' GROUP BY 1 ORDER BY rate DESC NULLS LAST
        """
    ).fetchall()
    failed = conn.execute(
        """
        SELECT eo.obj_id, COUNT(*) FROM events e JOIN event_object eo USING (event_id) JOIN objects o USING (obj_id)
        WHERE e.activity = 'failed delivery' AND o.obj_type = 'employees' GROUP BY 1 ORDER BY 2 DESC
        """
    ).fetchall()
    return {
        "reminder_share_pct": 100.0 * _one(conn, """
            SELECT COUNT(DISTINCT eo.obj_id) FROM events e JOIN event_object eo USING (event_id)
            JOIN objects o USING (obj_id) WHERE e.activity = 'payment reminder' AND o.obj_type = 'orders'""")
        / _types(conn)["orders"],
        "oos_overall_pct": 100.0 * _one(conn, "SELECT COUNT(*) FILTER (WHERE activity = 'item out of stock') FROM events")
        / _one(conn, "SELECT COUNT(*) FILTER (WHERE activity = 'pick item') FROM events"),
        "oos_top_product": oos[0][0], "oos_top_rate_pct": float(oos[0][1]), "oos_second_rate_pct": float(oos[1][1]),
        "failed_packages": _one(conn, """
            SELECT COUNT(DISTINCT eo.obj_id) FROM events e JOIN event_object eo USING (event_id) JOIN objects o USING (obj_id)
            WHERE e.activity = 'failed delivery' AND o.obj_type = 'packages'"""),
        "failed_events": _one(conn, "SELECT COUNT(*) FROM events WHERE activity = 'failed delivery'"),
        "failed_top_employee": failed[0][0], "failed_top_count": failed[0][1], "failed_second_count": failed[1][1],
        "pay_median_s": float(pay[0]),
        "pay_mean_no_reminder_s": float(pay[1]), "pay_mean_reminder_s": float(pay[2]),
        "pay_median_no_reminder_s": float(pay[3]), "pay_median_reminder_s": float(pay[4]),
    }


def _p2p(conn) -> Dict[str, Any]:
    life = _lifecycle_mean(conn)
    return {
        "po_bottleneck": _bottlenecks(conn, "purchase_order"),
        "top_lifecycle_type": max(life, key=life.get),
        "lifecycle_mean": life,
        "delegated_requisitions": _one(conn, """
            SELECT COUNT(DISTINCT eo.obj_id) FROM events e JOIN event_object eo USING (event_id) JOIN objects o USING (obj_id)
            WHERE e.activity = 'Delegate Purchase Requisition Approval' AND o.obj_type = 'purchase_requisition'"""),
    }


FACTS = {"logistics": _logistics, "om": _order_management, "p2p": _p2p}


def facts(key: str, conn) -> Dict[str, Any]:
    out = {"types": _types(conn)}
    out.update(FACTS[key](conn))
    return out


def convert(source, target) -> None:
    """OCEL 2.0 JSON -> DuckDB with the app's importer."""
    from totem_lib.ocel.importer_db import import_ocel_db

    db = import_ocel_db(str(source), db_path=str(target))
    db.close()
