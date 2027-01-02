"""
Static configuration for the WO Approval Tracker.

This mirrors the constants at the top of the Apps Script version (Code.gs):
projects, types, stage definitions, planned-date gaps and access types.
Edit them here when the business rules change, then redeploy.
Approvers, people, access and the master lists are NOT here: they live in Supabase and
are synced from the Google Sheet tabs (Stage Config, People, Access Control, masters).
"""
import os
from pathlib import Path
from zoneinfo import ZoneInfo

BASE_DIR = Path(__file__).resolve().parent

APP_TZ = ZoneInfo(os.getenv("APP_TIMEZONE", "Asia/Kolkata"))

PROJECTS = [
    "Orchard Amritaya", "Orchard Anandaa", "NEW TOWN - RAJARHAT",
    "Orchard Avaasa", "TITAGARH", "HO", "Newtown - HO",
]
# A project listed here has exactly the same approvers as the project on the right
# (used when its own column in Stage Config is empty).
PROJECT_LIKE = {"Newtown - HO": "HO"}

TYPES = ["SITE", "ACCOUNTS", "MARKETING", "SALES", "IT", "ADMIN", "LEGAL", "PURCHASE"]
MATERIAL_TYPES = ["PLANNED", "NON-PLANNED"]
VARIETIES = ["NEW WO", "AMENDMENT"]

# Planned-date gaps in days
# Company holidays (declared list). A planned date never lands on one of these; it moves to the next working day.
# Add new years here as "YYYY-MM-DD".
HOLIDAYS = {
    "2027-01-01",
    "2027-01-23",
    "2027-01-26",
    "2027-03-22",
    "2027-05-01",
    "2027-10-02",
    "2027-10-06",
    "2027-10-07",
    "2027-10-08",
    "2027-10-09",
    "2027-10-30",
    "2027-12-25",
}

GAP = {"DEFAULT": 1, "SB_CHECK": 2, "SENT": 2, "RETURN_SITE": 30, "RETURN_OTHER": 5}

ACCESS = {"newEntry": "New Entry Permission", "cancel": "Cancel Permission", "backup": "Backup Approver"}

UOMS = [
    "NOS", "CUM", "SQM", "RMT", "Monthly", "CFT", "UNIT", "DAYS", "LS", "TRIP", "Yearly", "FT", "PICS", "Secs",
    "PCS", "BAG", "MT", "MTR", "HP-HR", "RFT", "LUMSUM", "Head", "HOURS", "HRS", "MAN/DAY", "AREA", "Session",
    "SET", "LOT", "JOB", "KG", "PIECE/DAY", "SQFT", "PER/SQFT", "RUPEES", "MONTH", "BUNDLE", "SPACES",
    "Quarterly", "FLOOR", "ACRE", "PER/PERSON", "PER /BIGHA", "PUMP/MONTH", "HP",
]

# Order matters: it is the workflow sequence. "done" is the status word of a finished stage.
STAGE_DEFS = [
    {"key": "approval", "name": "Approval Stage", "done": "Approved"},
    {"key": "approval2", "name": "2nd Approval Stage", "done": "Approved"},
    {"key": "task", "name": "Task Allocation Stage", "done": "Done", "lines": True},
    {"key": "wbs", "name": "WBS Stage", "done": "Done"},
    {"key": "highrise", "name": "WO Prepare in Highrise Stage", "done": "Done",
     "extra": [{"key": "woNo", "label": "WO No.(ERP)"}, {"key": "link", "label": "Link"}]},
    {"key": "siteVer", "name": "Site Verification Stage", "done": "Done"},
    {"key": "acsVer", "name": "Accounts Verification Stage", "done": "Done"},
    {"key": "mmVer", "name": "Marketing Or Maintenance Verification Stage", "done": "Done"},
    {"key": "itaVer", "name": "IT/Admin Verification Stage", "done": "Done"},
    {"key": "sbCheck", "name": "WO Check by SB Stage", "done": "Done"},
    {"key": "finalVer", "name": "Final Verification Stage", "done": "Done"},
    {"key": "advance", "name": "Advance Payment in ERP Stage", "done": "Done"},
    {"key": "print", "name": "WO Print & Signed Stage", "done": "Done"},
    {"key": "sentSite", "name": "WO Sent to Site Stage", "done": "Done"},
    {"key": "sentCon", "name": "WO Sent to Contractor Stage", "done": "Done"},
    {"key": "returned", "name": "WO Return to Purchase Dept. Stage", "done": "Done"},
    {"key": "file", "name": "WO File Stage", "done": "Done"},
]
STAGE_BY_KEY = {s["key"]: s for s in STAGE_DEFS}

VER_KEY = {"SITE": "siteVer", "ACCOUNTS": "acsVer", "MARKETING": "mmVer", "SALES": "mmVer",
           "IT": "itaVer", "ADMIN": "itaVer"}

# Stage Config columns that are not project names
CONFIG_FIXED = ["Stage Order", "Stage Key", "Stage Name", "Type(s)", "All Projects"]


def _csv_env(name: str, default: str = "") -> list:
    raw = os.getenv(name, default) or ""
    return [v.strip().lower() for v in raw.split(",") if v.strip()]


# Admins see every stage and can act on any stage (same as WOAPP_ADMIN_EMAILS).
ADMIN_EMAILS = _csv_env("ADMIN_EMAILS", "bnaskar.systems@oswalgroup.net,mmondal.systems@oswalgroup.net")
