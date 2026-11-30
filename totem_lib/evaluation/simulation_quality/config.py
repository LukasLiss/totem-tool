"""All settings: paths, sources, run counts, logs and their scenarios.

- Object-centric logs (OM, ProcureChange): Simple, Advanced and OCPS; an
  entire-log scenario without resources plus process-area scenarios.
- Case-centric logs (LoanApp, BPI12W): Simple, Advanced, AgentSimulator and
  Simod; a case becomes one ``Case`` object.
"""

from pathlib import Path

PACKAGE_DIR = Path(__file__).resolve().parent
RAW_DIR = PACKAGE_DIR / "data" / "raw"
PREPARED_DIR = PACKAGE_DIR / "data" / "prepared"
SPLITS_DIR = PACKAGE_DIR / "data" / "splits"
RESULTS_DIR = PACKAGE_DIR / "results"
# AgentSimulator, OCPS and their virtual environments (next to the repository).
EVAL_TOOLS_DIR = PACKAGE_DIR.parents[3] / "eval_tools"

TRAIN_SHARE = 0.8
# Below this share of scenario events in the test set, the split falls back
# from removing spanning executions to removing spanning objects.
MIN_TEST_EVENT_SHARE = 0.10
N_RUNS = 10
# OCPS needs about 6 h per run on ProcureChange.
RUNS_OVERRIDE = {("ocps", "procurechange"): 3}
BASE_SEED = 42
# Shares of the training executions for the runtime scaling of Simple/Advanced.
SCALING_SHARES = (0.1, 0.25, 0.5, 1.0)
NGRAM_N = 3
# GED compares every variant pair; restricted to the most frequent variants.
GED_TIMEOUT_S = 1.0
GED_MAX_VARIANTS = 20

TOOLS = ("simple", "advanced", "agentsim", "simod", "ocps")

# --- Sources ------------------------------------------------------------------

# OCEL 2.0 logs as listed on https://www.ocel-standard.org/event-logs/overview/.
ORDER_MANAGEMENT_URL = "https://zenodo.org/records/8428112/files/order-management.json"
ORDER_MANAGEMENT_SOURCE = RAW_DIR / "order-management.json"
PROCURECHANGE_URL = (
    "https://zenodo.org/records/22079246/files/procurechange.jsonocel.gz"
)
PROCURECHANGE_SOURCE = RAW_DIR / "procurechange.jsonocel.gz"
# LoanApp: original logs of Chapela-Campa et al. (Zenodo 10535409).
LOANAPP_URL = "https://zenodo.org/records/10535409/files/original-event-logs.zip"
LOANAPP_ARCHIVE = RAW_DIR / "chapela_campa_original_event_logs.zip"
# BPI Challenge 2012 (4TU, doi:10.4121/uuid:3926db30-f712-4394-aebc-75976070e91f).
BPIC12_URL = (
    "https://data.4tu.nl/file/533f66a4-8911-4ac7-8612-1235d65d1f37/"
    "3276db7f-8bee-4f2b-88ee-92dbffb5a893"
)
BPIC12_SOURCE = RAW_DIR / "BPI_Challenge_2012.xes.gz"

# --- Object-centric logs ------------------------------------------------------

OM_ORDER_ACTIVITIES = ("place order", "confirm order", "pay order", "payment reminder")
OM_ITEM_ACTIVITIES = ("pick item", "item out of stock", "reorder item")
OM_PACKAGE_ACTIVITIES = (
    "create package",
    "send package",
    "package delivered",
    "failed delivery",
)

PC_BUSINESS_TYPES = (
    "PurchaseRequisition",
    "RequisitionItem",
    "RFQ",
    "SupplierQuotation",
    "PurchaseOrder",
    "PurchaseOrderItem",
    "ScheduleLine",
    "AdvanceShippingNotice",
    "GoodsReceipt",
    "GoodsMovement",
    "InspectionLot",
    "Invoice",
    "InvoiceItem",
    "AccountingDocument",
    "PaymentProposal",
    "Payment",
)
PC_ORDERING_ACTIVITIES = (
    "Purchase Order Created",
    "PO Item Added",
    "PO Quantity Changed",
    "PO Submitted for Approval",
    "PO Rejected",
    "PO Released",
    "PO Price Changed",
    "PO Sent to Supplier",
    "Supplier Confirmation Received",
    "Supplier Confirmation Changed",
    "Advance Shipping Notice Received",
    "PO Item Deleted",
)
PC_RECEIVING_ACTIVITIES = (
    "Partial Receipt Posted",
    "Goods Receipt Posted",
    "Goods Receipt Reversed",
    "Quality Inspection Started",
    "Quality Inspection Passed",
    "Quality Inspection Failed",
    "Stock Placed in Blocked Stock",
    "Stock Released from Blocked Stock",
    "Return to Supplier Posted",
)
PC_INVOICING_ACTIVITIES = (
    "Invoice Received",
    "Invoice Posted",
    "Invoice Parked",
    "Invoice Changed",
    "Three-Way Match Passed",
    "Three-Way Match Failed",
    "Invoice Blocked",
    "Invoice Unblocked",
    "Credit Memo Posted",
    "Accounting Document Created",
    "Payment Proposal Created",
    "Payment Proposal Approved",
    "Payment Executed",
    "Payment Reversed",
)

# Per scenario: business object types, activities (None = all) and resource
# types (None = the log's resource types occurring in the scenario).
OCEL_LOGS = {
    "order_management": {
        # Employees are retyped by their ``role`` attribute during preparation.
        "resource_types": ("Sales", "Warehousing", "Shipment"),
        "scenarios": {
            # Knopp's projection: no customers/products, employees not modelled.
            "entire": (("orders", "items", "packages"), None, ()),
            "orders_items": (
                ("orders", "items"),
                OM_ORDER_ACTIVITIES + OM_ITEM_ACTIVITIES,
                None,
            ),
            "items_packages": (
                ("items", "packages"),
                OM_ITEM_ACTIVITIES + OM_PACKAGE_ACTIVITIES,
                None,
            ),
        },
    },
    "procurechange": {
        "resource_types": (
            "REQUESTER",
            "BUYER",
            "APPROVER",
            "LOGISTICS",
            "WAREHOUSE",
            "QUALITY",
            "AP",
            "TREASURY",
            "PROCESS_OWNER",
        ),
        "scenarios": {
            # Master data (Material, Contract, Supplier, CostCenter) glues every
            # execution together and is left out.
            "entire": (PC_BUSINESS_TYPES, None, ()),
            "ordering": (
                ("PurchaseOrder", "PurchaseOrderItem", "AdvanceShippingNotice"),
                PC_ORDERING_ACTIVITIES,
                None,
            ),
            "receiving": (
                ("GoodsReceipt", "InspectionLot", "GoodsMovement"),
                PC_RECEIVING_ACTIVITIES,
                None,
            ),
            "invoicing": (
                (
                    "Invoice",
                    "InvoiceItem",
                    "PaymentProposal",
                    "Payment",
                    "AccountingDocument",
                ),
                PC_INVOICING_ACTIVITIES,
                None,
            ),
        },
    },
}

# --- Case-centric logs --------------------------------------------------------

CASE_TYPE = "Case"
# Columns of the prepared logs and of the train/test CSVs.
CASE_COLUMNS = {
    "case": "case_id",
    "activity": "activity_name",
    "resource": "resource",
    "start": "start_timestamp",
    "end": "end_timestamp",
}
# roles: "prefix" (role = resource name before the last "-") or "mining"
# (activity-profile role discovery). complete_cases_only: the log holds only
# completed cases, so unfinished simulated executions are dropped instead of
# cut at the test end.
CASE_CENTRIC_LOGS = {
    "loanapp": {"roles": "prefix", "complete_cases_only": True},
    "bpi12w": {"roles": "mining", "complete_cases_only": False},
}
