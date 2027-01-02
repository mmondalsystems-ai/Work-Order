"""
WO Approval Tracker - business logic (Python / Supabase).

A line-by-line port of Code.gs. Every public function keeps the SAME NAME and the same
arguments / return shape as the Apps Script function the page calls, so the page (Index.html)
needs no change: static/shim.js sends google.script.run calls to POST /api/<name>.

Differences from the Apps Script version (deliberate):
  * everything runs inside one database transaction, and each stage of a bulk approval inside its
    own savepoint (one failed item never undoes the others);
  * a database advisory lock replaces LockService, and Sr No / WO ID / Labour ID come from sequences;
  * approvers, people, access and the masters are read from Supabase (synced from the sheet tabs).
"""
import datetime as dt
import logging
import math
import re

from psycopg.types.json import Json

import config as C
import db

log = logging.getLogger("wo")

LOCK_KEY = 7701  # pg_advisory_xact_lock key shared by every writing function (LockService equivalent)


class UserError(Exception):
    """An error whose message is safe to show to the user (like throw new Error() in Apps Script)."""


# ---------------------------------------------------------------------------
# Time / small helpers
# ---------------------------------------------------------------------------

_now_override = None  # tests can set a callable returning an aware datetime


def now() -> dt.datetime:
    if _now_override is not None:
        return _now_override()
    return dt.datetime.now(C.APP_TZ)


def _local(value):
    if value is None:
        return None
    if isinstance(value, dt.datetime):
        if value.tzinfo is None:
            value = value.replace(tzinfo=C.APP_TZ)
        return value.astimezone(C.APP_TZ)
    return value


def fmt(value, pattern="%d-%b-%Y %I:%M %p"):
    """Dates become text (script timezone); anything else is returned unchanged."""
    if isinstance(value, dt.datetime):
        return _local(value).strftime(pattern)
    if isinstance(value, dt.date):
        return value.strftime(pattern)
    return value


def num(value):
    """Decimal -> int/float so the value is JSON friendly."""
    if value is None or value == "":
        return ""
    f = float(value)
    return int(f) if f == int(f) else f


def money(n):
    return math.floor(float(n) * 100 + 0.5) / 100  # Math.round(n * 100) / 100


def s(value):
    return "" if value is None else str(value).strip()


def upper(value):
    return s(value).upper()


def add_days(date: dt.datetime, days: int) -> dt.datetime:
    """A Sunday or a company holiday moves to the next working day (consecutive off days keep moving).
    Later stages are calculated from the moved date, so they shift too."""
    d = date + dt.timedelta(days=days)
    while _local(d).isoweekday() == 7 or _local(d).strftime("%Y-%m-%d") in C.HOLIDAYS:
        d = d + dt.timedelta(days=1)
    return d


def _list(value):
    return [v.strip() for v in s(value).split(",") if v.strip()]


def _emails(value, people):
    out = []
    for v in _list(value):
        e = v.lower() if "@" in v else people.get(v.lower(), "")
        if e:
            out.append(e)
    return out


def _lock(cur):
    cur.execute("select pg_advisory_xact_lock(%s)", (LOCK_KEY,))


# ---------------------------------------------------------------------------
# Users
# ---------------------------------------------------------------------------

def _user(real_email, as_email=None):
    """Real user, or the "Test As" email when the real user is an admin."""
    real = s(real_email).lower()
    real_is_admin = real in C.ADMIN_EMAILS
    testing = bool(as_email and real_is_admin)
    email = s(as_email).lower() if testing else real
    return {"email": email, "isAdmin": email in C.ADMIN_EMAILS, "realIsAdmin": real_is_admin, "testing": testing}


# ---------------------------------------------------------------------------
# Masters (Contractor / Task / Labour)
# ---------------------------------------------------------------------------

MASTER_KIND = {"contractor": "contractor", "task": "task", "labour": "labour"}


CAPS_MASTERS = ("contractor", "task")


def _master_name(v):
    """Contractor and Task names are always stored in capital letters with single spaces."""
    return re.sub(r"\s+", " ", str(v if v is not None else "")).strip().upper()


def _master(cur, kind):
    cur.execute("select name from wo_masters where master = %s order by id", (kind,))
    names = [r["name"] for r in cur.fetchall()]
    if kind not in CAPS_MASTERS:
        return names
    seen, out = set(), []
    for v in names:
        v = _master_name(v)
        if v and v not in seen:
            seen.add(v)
            out.append(v)
    return out


def _pick(lst, name):
    """The master's own spelling of a name (case-insensitive), or '' when it is not in the list."""
    n = upper(name)
    for v in lst:
        if v.upper() == n:
            return v
    return ""


def _safe(v):
    """Kept for parity with woAppSafe_: trims text. (The database stores text, so nothing runs as a formula;
    the Apps Script sync neutralises formulas when it writes into the sheet.)"""
    return s(v)


def _append_master(cur, kind, names, email):
    for n in names:
        if kind in CAPS_MASTERS:
            n = _master_name(n)
            if not n:
                continue
        cur.execute(
            "insert into wo_masters (master, name, source, added_by) values (%s, %s, 'app', %s) "
            "on conflict (master, lower(name)) do nothing",
            (kind, _safe(n), email or ""),
        )


# ---------------------------------------------------------------------------
# Config, access, people
# ---------------------------------------------------------------------------

def _context(cur):
    cur.execute("select name, email from wo_people")
    people = {}
    for p in cur.fetchall():
        if p["name"] and p["email"]:
            people[s(p["name"]).lower()] = s(p["email"]).lower()
    cur.execute("select * from wo_stage_config order by sort_order, id")
    config = []
    for r in cur.fetchall():
        row = {"Stage Order": r["stage_order"], "Stage Key": r["stage_key"], "Stage Name": r["stage_name"],
               "Type(s)": r["types"], "All Projects": r["all_projects"]}
        for proj, name in (r["projects"] or {}).items():
            row[proj] = name
        config.append(row)
    cur.execute("select * from wo_access_control order by sort_order, id")
    access = [{
        "Access Type(s)": r["access_types"], "Project(s)": r["projects"],
        "Stage Key(s) (backup only)": r["stage_keys"], "Type(s) (backup only)": r["types"],
        "Notes": r["notes"], "Names / Emails (comma-separated)": r["names_emails"],
    } for r in cur.fetchall()]
    return {"config": config, "access": access, "people": people}


def _has_access(access_type, project, stage_key, email, ctx, type_=None):
    """type_ is optional: when given, a Backup Approver row only counts if its Type(s) lists that type (or ALL / blank)."""
    def matches(cell, wanted):
        lst = [v.lower() for v in _list(cell)]
        return "all" in lst or s(wanted).lower() in lst

    for r in ctx["access"]:
        if (matches(r["Access Type(s)"], access_type) and matches(r["Project(s)"], project)
                and (access_type != C.ACCESS["backup"] or matches(r["Stage Key(s) (backup only)"] or "ALL", stage_key))
                and (access_type != C.ACCESS["backup"] or type_ is None or matches(r["Type(s) (backup only)"] or "ALL", type_))
                and email in _emails(r["Names / Emails (comma-separated)"], ctx["people"])):
            return True
    return False


def _can_cancel(project, email, ctx):
    """Cancel Permission: names in the "cancelPermission" row of Stage Config (per project), or Access Control."""
    for r in ctx["config"]:
        if r["Stage Key"] == "cancelPermission":
            if email in _emails(r.get(project) or r["All Projects"], ctx["people"]):
                return True
    return _has_access(C.ACCESS["cancel"], project, "ALL", email, ctx)


def _is_stage_user(stage_key, user, ctx):
    """True when the user is an approver of that stage in Stage Config (any type or project) or a backup approver."""
    if user["isAdmin"]:
        return True
    for r in ctx["config"]:
        if r["Stage Key"] != stage_key:
            continue
        for col, val in r.items():
            if col in C.CONFIG_FIXED and col != "All Projects":
                continue
            if user["email"] in _emails(val, ctx["people"]):
                return True
    return any(_has_access(C.ACCESS["backup"], p, stage_key, user["email"], ctx) for p in C.PROJECTS)


def _approver(stage_key, project, type_, ctx):
    """
    Stage Config: one row per stage with Type(s) = ALL (the default / SITE flow), plus optional exception rows
    for the same stage with specific Types. Lookup order for a WO of a given Project and Type:
      1. a row of this stage whose Type(s) lists the WO's type: its Project cell, then its "All Projects" cell
      2. the default row (Type(s) ALL or blank):                its Project cell, then its "All Projects" cell
    An empty cell means "not set here, look further down the order".
    """
    rows = [r for r in ctx["config"] if r["Stage Key"] == stage_key]

    def types_of(r):
        return [v.upper() for v in _list(r["Type(s)"])]

    def is_default(r):
        t = types_of(r)
        return not t or "ALL" in t

    for_type = [r for r in rows if not is_default(r) and upper(type_) in types_of(r)]
    chain = for_type + [r for r in rows if is_default(r)]
    like = C.PROJECT_LIKE.get(project, "")
    for r in chain:
        v = s(r.get(project) or (r.get(like) if like else "") or r.get("All Projects") or "")
        if v:
            return v
    return ""


# ---------------------------------------------------------------------------
# Records: a WO = the request row + its stage rows, as one flat dict with the SAME keys as Code.gs
#   rec['project'], rec['approval.planned'], rec['highrise.woNo'] ...
# ---------------------------------------------------------------------------

def _load_recs(cur, where="", params=(), lock=False):
    cur.execute("select * from wo_requests " + where + " order by wo_id desc" + (" for update" if lock else ""), params)
    reqs = cur.fetchall()
    if not reqs:
        return []
    ids = [r["wo_id"] for r in reqs]
    cur.execute("select * from wo_request_stages where wo_id = any(%s)", (ids,))
    stages = {}
    for st in cur.fetchall():
        stages.setdefault(st["wo_id"], []).append(st)
    return [_to_rec(r, stages.get(r["wo_id"], [])) for r in reqs]


def _to_rec(r, stage_rows):
    rec = {
        "srNo": r["sr_no"], "woId": r["wo_id"], "labourId": r["labour_id"] or "", "project": r["project"],
        "materialType": r["material_type"], "variety": r["variety"], "type": r["wo_type"],
        "contractor": r["contractor"], "pointOfUsage": r["point_of_usage"], "advancePct": r["advance_pct"],
        "leadTime": r["lead_time"], "taskName": r["task_name"], "paymentTerms": r["payment_terms"],
        "validTill": r["valid_till"], "tds": r["tds"], "advanceRequired": r["advance_required"],
        "amount": r["amount"], "entryDone": "Yes" if r["entry_done"] else "", "entryDoneBy": r["entry_done_by"],
        "entryDoneAt": r["entry_done_at"], "status": r["status"], "cancelled": "Yes" if r["cancelled"] else "No",
        "cancelledBy": r["cancelled_by"], "cancelledAt": r["cancelled_at"], "cancelReason": r["cancel_reason"],
        "raisedBy": r["raised_by"], "userEmail": r["user_email"], "remarks": r["remarks"],
        "entryTimestamp": r["entry_timestamp"],
    }
    for st in stage_rows:
        k = st["stage_key"]
        rec[k + ".approver"] = st["approver"]
        rec[k + ".planned"] = st["planned_at"]
        rec[k + ".actual"] = st["actual_at"]
        rec[k + ".delay"] = st["delay_days"]
        rec[k + ".status"] = st["status"]
        rec[k + ".approvedBy"] = st["approved_by"]
        for ek, ev in (st["extras"] or {}).items():
            rec[k + "." + ek] = ev
    return rec


def _find(cur, wo_id, lock=True):
    try:
        wid = int(str(wo_id).strip())
    except (TypeError, ValueError):
        raise UserError("WO ID %s not found." % wo_id)
    recs = _load_recs(cur, "where wo_id = %s", (wid,), lock=lock)
    if not recs:
        raise UserError("WO ID %s not found." % wo_id)
    return recs[0]


def _save(cur, rec):
    """Writes the request row and every stage row that exists on this WO."""
    cur.execute(
        """update wo_requests set labour_id = %s, project = %s, material_type = %s, variety = %s, wo_type = %s,
               contractor = %s, point_of_usage = %s, advance_pct = %s, lead_time = %s, task_name = %s,
               payment_terms = %s, valid_till = %s, tds = %s, advance_required = %s, amount = %s,
               entry_done = %s, entry_done_by = %s, entry_done_at = %s, status = %s, cancelled = %s,
               cancelled_by = %s, cancelled_at = %s, cancel_reason = %s, raised_by = %s, user_email = %s,
               remarks = %s where wo_id = %s""",
        (rec["labourId"] or None, rec["project"], rec["materialType"], rec["variety"], rec["type"],
         rec["contractor"], rec["pointOfUsage"], rec["advancePct"], rec["leadTime"], rec["taskName"],
         rec["paymentTerms"], rec["validTill"], rec["tds"], rec["advanceRequired"], rec["amount"],
         rec["entryDone"] == "Yes", rec["entryDoneBy"], rec["entryDoneAt"], rec["status"],
         rec["cancelled"] == "Yes", rec["cancelledBy"], rec["cancelledAt"], rec["cancelReason"],
         rec["raisedBy"], rec["userEmail"], rec["remarks"], rec["woId"]),
    )
    _save_stages(cur, rec)


def _save_stages(cur, rec):
    for sd in C.STAGE_DEFS:
        k = sd["key"]
        if (k + ".status") not in rec:
            continue
        extras = {ex["key"]: s(rec.get(k + "." + ex["key"])) for ex in sd.get("extra", [])
                  if s(rec.get(k + "." + ex["key"]))}
        cur.execute(
            """insert into wo_request_stages (wo_id, stage_key, approver, planned_at, actual_at, delay_days,
                                              status, approved_by, extras)
               values (%s, %s, %s, %s, %s, %s, %s, %s, %s)
               on conflict (wo_id, stage_key) do update set approver = excluded.approver,
                 planned_at = excluded.planned_at, actual_at = excluded.actual_at, delay_days = excluded.delay_days,
                 status = excluded.status, approved_by = excluded.approved_by, extras = excluded.extras""",
            (rec["woId"], k, s(rec.get(k + ".approver")), rec.get(k + ".planned"), rec.get(k + ".actual"),
             rec.get(k + ".delay"), rec.get(k + ".status") or "Not Done", s(rec.get(k + ".approvedBy")),
             Json(extras)),
        )


# ---------------------------------------------------------------------------
# Stage rules
# ---------------------------------------------------------------------------

def _ver_key(type_):
    return C.VER_KEY.get(type_, "")


def _applicable(rec, key):
    if key == "approval2":
        return rec["type"] == "SITE"
    if key.endswith("Ver") and key != "finalVer":
        return key == _ver_key(rec["type"])
    if key == "advance":
        return rec["advanceRequired"] == "Yes"
    if key == "sentSite":
        return rec["type"] == "SITE"
    if key == "sentCon":
        return rec["type"] != "SITE"
    return True


def _stage(key):
    d = C.STAGE_BY_KEY.get(key)
    if not d:
        raise UserError("Unknown stage: " + str(key))
    return d


def _done(rec, key):
    return rec.get(key + ".status") == _stage(key)["done"]


def _blocked_by(rec, key):
    """The earliest stage holding this one back, or None when it can be actioned now."""
    if key == "task":
        first = "approval2" if rec["type"] == "SITE" else "approval"
        return None if _done(rec, first) else first
    if key == "advance":
        return None if _done(rec, "finalVer") else "finalVer"
    for sd in C.STAGE_DEFS:
        k = sd["key"]
        if k == key:
            return None
        # Task Allocation blocks WBS and everything after it. Advance Payment never blocks later stages.
        if k == "advance" or not _applicable(rec, k):
            continue
        if not _done(rec, k):
            return k
    return None


def _can_approve(rec, key, user, ctx):
    if user["isAdmin"]:
        return True
    return (user["email"] in _emails(rec.get(key + ".approver"), ctx["people"])
            or _has_access(C.ACCESS["backup"], rec["project"], key, user["email"], ctx, rec["type"]))


def _pct_text(v):
    if v is None or v == "":
        return ""
    f = float(v)
    return ("%g" % f) + "%"


def _to_request(rec, user, ctx):
    req = {k: rec.get(k, "") for k in (
        "srNo", "woId", "labourId", "project", "materialType", "variety", "type", "contractor", "pointOfUsage",
        "advancePct", "leadTime", "taskName", "paymentTerms", "validTill", "tds", "advanceRequired", "amount",
        "entryDone", "entryDoneBy", "entryDoneAt", "status", "cancelled", "cancelledBy", "cancelledAt",
        "cancelReason", "raisedBy", "userEmail", "remarks", "entryTimestamp")}
    req["advancePct"] = _pct_text(rec["advancePct"])
    req["tds"] = rec["tds"]
    req["amount"] = num(rec["amount"]) if rec["amount"] is not None else 0
    req["validTill"] = fmt(rec["validTill"], "%d-%b-%Y") if rec["validTill"] else ""
    req["entryTimestamp"] = fmt(rec["entryTimestamp"])
    req["cancelledAt"] = fmt(rec["cancelledAt"], "%d-%b-%Y") if rec["cancelledAt"] else ""
    req["entryDoneAt"] = fmt(rec["entryDoneAt"]) if rec["entryDoneAt"] else ""
    req["entryDone"] = rec["entryDone"] == "Yes"
    req["cancelled"] = rec["cancelled"] == "Yes"
    req["canCancel"] = (not req["cancelled"] and rec["status"] != "Done"
                        and (user["isAdmin"] or _can_cancel(rec["project"], user["email"], ctx)))
    req["stages"] = {}
    for sd in C.STAGE_DEFS:
        k = sd["key"]
        if not _applicable(rec, k):
            continue
        done = _done(rec, k)
        blocked = None if done else _blocked_by(rec, k)
        mine = _can_approve(rec, k, user, ctx)
        planned = rec.get(k + ".planned")
        delay = rec.get(k + ".delay")
        item = {
            "approver": rec.get(k + ".approver", ""),
            "planned": fmt(planned) if planned else "",
            "actual": fmt(rec.get(k + ".actual")) if rec.get(k + ".actual") else "",
            "plannedMs": int(planned.timestamp() * 1000) if isinstance(planned, dt.datetime) else 0,
            "delay": num(delay) if delay is not None else "",
            "status": rec.get(k + ".status") or "Not Done",
            "approvedBy": rec.get(k + ".approvedBy", ""),
            "isMyStage": mine,
            "canAct": (not req["cancelled"]) and (not done) and (not blocked) and mine,
            "blockedBy": _stage(blocked)["name"] if blocked else "",
            "blockedByApprover": rec.get(blocked + ".approver", "") if blocked else "",
        }
        for ex in sd.get("extra", []):
            item[ex["key"]] = rec.get(k + "." + ex["key"], "")
        req["stages"][k] = item
    return req


# ---------------------------------------------------------------------------
# Planned dates
# ---------------------------------------------------------------------------

def _plan_initial(rec, start):
    """Stages up to SB Check are planned at entry. The rest are planned when SB Check is done."""
    def plan(key, date):
        rec[key + ".planned"] = date
        return date

    last = plan("approval", add_days(start, C.GAP["DEFAULT"]))
    second = add_days(last, C.GAP["DEFAULT"])
    plan("task", second)
    if rec["type"] == "SITE":
        last = plan("approval2", second)
    last = plan("wbs", add_days(last, C.GAP["DEFAULT"]))
    last = plan("highrise", add_days(last, C.GAP["DEFAULT"]))
    ver = _ver_key(rec["type"])
    if ver:
        last = plan(ver, add_days(last, C.GAP["DEFAULT"]))
    plan("sbCheck", add_days(last, C.GAP["SB_CHECK"]))


def _plan_after_sb(rec, sb_actual):
    fin = add_days(sb_actual, C.GAP["DEFAULT"])
    rec["finalVer.planned"] = fin
    if rec["advanceRequired"] == "Yes":
        rec["advance.planned"] = add_days(fin, C.GAP["DEFAULT"])
    prn = add_days(fin, C.GAP["DEFAULT"])
    rec["print.planned"] = prn
    sent = add_days(prn, C.GAP["SENT"])
    rec[("sentSite" if rec["type"] == "SITE" else "sentCon") + ".planned"] = sent
    ret = add_days(sent, C.GAP["RETURN_SITE"] if rec["type"] == "SITE" else C.GAP["RETURN_OTHER"])
    rec["returned.planned"] = ret
    rec["file.planned"] = add_days(ret, C.GAP["DEFAULT"])


# ---------------------------------------------------------------------------
# Labour rows
# ---------------------------------------------------------------------------

def _labour_rows(cur, wo_id):
    cur.execute("select * from wo_labour where wo_id = %s order by sr_no", (int(wo_id),))
    return cur.fetchall()


def _labour_out(r):
    return {
        "id": str(r["sr_no"]), "labourId": r["labour_id"], "labour": r["final_name"] or r["labour"],
        "uom": r["uom"], "qty": num(r["qty"]), "rate": num(r["rate"]), "base": num(r["base_amount"]),
        "gst": math.floor(float(r["gst"]) * 10000 + 0.5) / 100, "tax": num(r["tax_amount"]),
        "total": num(r["total_amount"]), "newLabour": r["new_labour"], "taskAllocation": r["task_allocation"],
        "finalName": r["final_name"],
    }


def _update_amount(cur, rec):
    cur.execute("select coalesce(sum(total_amount), 0) as t from wo_labour where wo_id = %s", (rec["woId"],))
    rec["amount"] = money(cur.fetchone()["t"])
    cur.execute("update wo_requests set amount = %s, labour_id = %s where wo_id = %s",
                (rec["amount"], rec["labourId"] or None, rec["woId"]))
    cur.execute("update wo_requests set updated_at = clock_timestamp() where wo_id = %s", (rec["woId"],))


# ---------------------------------------------------------------------------
# Public API (names = the Apps Script function names the page calls)
# ---------------------------------------------------------------------------

def woAppGetData(email, as_email=""):
    user = _user(email, as_email)
    with db.connection() as conn:
        cur = conn.cursor()
        ctx = _context(cur)
        recs = _load_recs(cur)  # newest first
        requests = [_to_request(r, user, ctx) for r in recs]
        my_keys = []
        for sd in C.STAGE_DEFS:
            if user["isAdmin"] or _is_stage_user(sd["key"], user, ctx):
                my_keys.append(sd["key"])
        return {
            "user": user,
            "stages": C.STAGE_DEFS,
            "requests": requests,
            "myStageKeys": my_keys,
            "canAddTask": True,
            "requestableProjects": [p for p in C.PROJECTS
                                    if user["isAdmin"] or _has_access(C.ACCESS["newEntry"], p, "ALL", user["email"], ctx)],
            "projects": C.PROJECTS, "types": C.TYPES, "materialTypes": C.MATERIAL_TYPES, "varieties": C.VARIETIES,
            "contractors": _master(cur, "contractor"), "points": [], "tasks": _master(cur, "task"),
            "labours": _master(cur, "labour"), "uoms": C.UOMS,
        }


def woAppAddMaster(email, payload):
    """kind: 'contractor' | 'task' - anyone can add; names are always capitals with no duplicates."""
    with db.connection() as conn:
        cur = conn.cursor()
        _lock(cur)
        user = _user(email, payload.get("asEmail"))
        kind = payload.get("kind")
        if kind not in ("contractor", "task"):
            raise UserError("Names cannot be added to this master here.")
        name = _master_name(payload.get("name"))
        if not name:
            raise UserError("Enter a name.")
        if _pick(_master(cur, kind), name):
            raise UserError('"' + name + '" is already in the master.')
        _append_master(cur, kind, [name], user["email"])
        return _master(cur, kind)


def woAppGetMasters(email, as_email=""):
    """Fresh master lists, so dropdowns always show names added from the portal or typed in the sheet."""
    _user(email, as_email)
    with db.connection() as conn:
        cur = conn.cursor()
        return {"contractors": _master(cur, "contractor"), "tasks": _master(cur, "task"), "labours": _master(cur, "labour")}


def woAppSubmitRequest(email, payload):
    with db.connection() as conn:
        cur = conn.cursor()
        _lock(cur)
        user = _user(email, payload.get("asEmail"))
        ctx = _context(cur)
        keys = ["project", "materialType", "variety", "type", "contractor", "pointOfUsage", "advancePct",
                "leadTime", "paymentTerms", "validTill", "tds", "remarks"]
        rec = {k: s(payload.get(k)) for k in keys}
        for k in keys:
            if k not in ("advancePct", "tds", "remarks") and not rec[k]:
                raise UserError("Please fill all required fields (" + k + ").")
        if rec["project"] not in C.PROJECTS or rec["type"] not in C.TYPES:
            raise UserError("Invalid Project or Type.")
        if not user["isAdmin"] and not _has_access(C.ACCESS["newEntry"], rec["project"], "ALL", user["email"], ctx):
            raise UserError("You do not have New Entry Permission for " + rec["project"] + ".")
        rec["contractor"] = _pick(_master(cur, "contractor"), rec["contractor"])
        if not rec["contractor"]:
            raise UserError("Contractor not found in the Contractor Master. Please pick a name from the list.")
        rec["taskName"] = ""  # filled later by Task Entry (Task Allocation Stage)
        if not re.match(r"^\d+$", rec["leadTime"]):
            raise UserError("Lead Time must contain digits only.")
        try:
            pct = float(rec["advancePct"] or 0)
        except ValueError:
            pct = float("nan")
        if math.isnan(pct) or pct < 0 or pct > 100:
            raise UserError("Advance Percentage must be between 0 and 100.")
        rec["advancePct"] = pct
        rec["advanceRequired"] = "Yes" if pct > 0 else "No"
        try:
            rec["validTill"] = dt.date.fromisoformat(rec["validTill"][:10])
        except ValueError:
            raise UserError("WO Valid Till must be a valid date.")

        n = now()
        me = next((nm for nm, em in ctx["people"].items() if em == user["email"]), "")
        rec["userEmail"] = user["email"]
        rec["raisedBy"] = re.sub(r"\b\w", lambda m: m.group(0).upper(), me) if me else user["email"]
        rec["entryTimestamp"] = n
        rec["amount"] = 0
        rec["status"] = "Not Done"
        rec["cancelled"] = "No"
        rec["entryDone"] = ""
        rec["entryDoneBy"] = ""
        rec["entryDoneAt"] = None
        rec["cancelledBy"] = ""
        rec["cancelledAt"] = None
        rec["cancelReason"] = ""
        rec["labourId"] = ""
        for sd in C.STAGE_DEFS:
            if not _applicable(rec, sd["key"]):
                continue
            rec[sd["key"] + ".status"] = "Not Done"
            rec[sd["key"] + ".approver"] = _approver(sd["key"], rec["project"], rec["type"], ctx)
        _plan_initial(rec, n)

        cur.execute(
            """insert into wo_requests (project, material_type, variety, wo_type, contractor, point_of_usage,
                   advance_pct, lead_time, payment_terms, valid_till, tds, advance_required, raised_by, user_email,
                   remarks, entry_timestamp)
               values (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s) returning wo_id""",
            (rec["project"], rec["materialType"], rec["variety"], rec["type"], rec["contractor"],
             rec["pointOfUsage"], rec["advancePct"], rec["leadTime"], rec["paymentTerms"], rec["validTill"],
             rec["tds"], rec["advanceRequired"], rec["raisedBy"], rec["userEmail"], rec["remarks"], n))
        rec["woId"] = cur.fetchone()["wo_id"]
        _save_stages(cur, rec)
        return {"woId": rec["woId"]}


def _act_on_stage(cur, wo_id, stage_key, extra_fields, user):
    ctx = _context(cur)
    rec = _find(cur, wo_id)
    sd = _stage(stage_key)
    extra_fields = extra_fields or {}
    if rec["cancelled"] == "Yes":
        raise UserError("This WO has been cancelled.")
    if rec["entryDone"] != "Yes":
        raise UserError("WO Entry is not marked Done yet. Mark the entry as done on the Labour Entry page first.")
    if not _applicable(rec, stage_key):
        raise UserError("This stage does not apply to this WO.")
    if _done(rec, stage_key):
        raise UserError("This stage is already marked " + sd["done"] + ".")
    blocked = _blocked_by(rec, stage_key)
    if blocked:
        raise UserError('Complete "' + _stage(blocked)["name"] + '" first.')
    if not _can_approve(rec, stage_key, user, ctx):
        raise UserError('You are not the assigned approver for "' + sd["name"] + '".')
    for ex in sd.get("extra", []):
        v = s(extra_fields.get(ex["key"]))
        if not v:
            raise UserError(ex["label"] + " is required.")
        rec[stage_key + "." + ex["key"]] = v
    if stage_key == "highrise" and not _labour_rows(cur, rec["woId"]):
        raise UserError("Add labour entries before this stage.")

    # Task Allocation: every labour line gets its own task (they can differ).
    # extraFields.allocations = { '<SR No.>': 'Task' }. extraFields.taskName (one task for all lines) is also accepted.
    # WO Request Entry's Task Name lists the distinct tasks, comma separated.
    allocation = None
    if stage_key == "task":
        lines = _labour_rows(cur, rec["woId"])
        if not lines:
            raise UserError("Add labour entries before Task Allocation.")
        tasks = _master(cur, "task")
        given = extra_fields.get("allocations") or {}
        one = extra_fields.get("taskName")
        allocation = {}
        distinct = []
        for l in lines:
            sr = str(l["sr_no"])
            # The task chosen at Labour Entry is the default; the approver may change it here.
            wanted = given[sr] if (sr in given and s(given[sr]) != "") else (one or l["task_allocation"])
            name = _pick(tasks, wanted)
            if not name:
                raise UserError("Labour line %s (%s): pick a Task Name from the Task Master."
                                % (sr, l["final_name"] or l["labour"]))
            allocation[sr] = name
            if name not in distinct:
                distinct.append(name)
        rec["taskName"] = ", ".join(distinct)

    n = now()
    rec[stage_key + ".status"] = sd["done"]
    rec[stage_key + ".actual"] = n
    rec[stage_key + ".approvedBy"] = user["email"]
    planned = rec.get(stage_key + ".planned")
    if isinstance(planned, dt.datetime):
        rec[stage_key + ".delay"] = (_local(planned).date() - n.date()).days
    if stage_key == "sbCheck":
        _plan_after_sb(rec, n)
    if all((not _applicable(rec, d["key"])) or _done(rec, d["key"]) for d in C.STAGE_DEFS):
        rec["status"] = "Done"
    if allocation:
        for sr, name in allocation.items():
            cur.execute("update wo_labour set task_allocation = %s where wo_id = %s and sr_no = %s",
                        (_safe(name), rec["woId"], int(sr)))
    _save(cur, rec)


def woAppActOnStages(email, payload):
    """payload: { items: [{ woId, stageKey, extraFields }], extraFields, asEmail } - single and bulk approval."""
    items = (payload or {}).get("items") or []
    if not items:
        raise UserError("No requests selected.")
    if len(items) > 50:
        raise UserError("Select 50 or fewer requests at a time.")
    with db.connection() as conn:
        cur = conn.cursor()
        _lock(cur)
        user = _user(email, payload.get("asEmail"))
        results = []
        for item in items:
            cur.execute("savepoint wo_item")
            try:
                _act_on_stage(cur, item.get("woId"), item.get("stageKey"),
                              item.get("extraFields") or payload.get("extraFields"), user)
                cur.execute("release savepoint wo_item")
                results.append({"woId": item.get("woId"), "success": True})
            except UserError as err:
                cur.execute("rollback to savepoint wo_item")
                results.append({"woId": item.get("woId"), "success": False, "error": str(err)})
            except Exception:
                cur.execute("rollback to savepoint wo_item")
                log.exception("Stage action failed: %s", item)
                results.append({"woId": item.get("woId"), "success": False, "error": "Server error. Please try again."})
        return {"results": results}


def woAppCancelRequest(email, payload):
    with db.connection() as conn:
        cur = conn.cursor()
        _lock(cur)
        user = _user(email, payload.get("asEmail"))
        ctx = _context(cur)
        reason = s(payload.get("reason"))
        if not reason:
            raise UserError("Cancel Reason is required.")
        rec = _find(cur, payload.get("woId"))
        if rec["cancelled"] == "Yes":
            raise UserError("This WO has already been cancelled.")
        if rec["status"] == "Done":
            raise UserError("A completed WO cannot be cancelled.")
        if not user["isAdmin"] and not _can_cancel(rec["project"], user["email"], ctx):
            raise UserError("Only an admin or a user with Cancel Permission can cancel this WO.")
        when = now()
        if payload.get("cancelDate"):
            try:
                d = dt.date.fromisoformat(s(payload["cancelDate"])[:10])
                when = dt.datetime(d.year, d.month, d.day, 12, 0, tzinfo=C.APP_TZ)
            except ValueError:
                pass
        rec["cancelled"] = "Yes"
        rec["cancelledBy"] = user["email"]
        rec["cancelledAt"] = when
        rec["cancelReason"] = reason
        _save(cur, rec)
        return True


# ---------------------------------------------------------------------------
# Labour entry
# ---------------------------------------------------------------------------

def woAppGetLabourMany(email, payload):
    """Labour lines of several WOs at once. payload: { woIds: [...] } -> { '<woId>': [lines] }"""
    ids = {}
    for i in ((payload or {}).get("woIds") or [])[:3000]:
        ids[str(i)] = []
    if not ids:
        return ids
    wanted = []
    for k in ids:
        try:
            wanted.append(int(k))
        except ValueError:
            pass
    with db.connection() as conn:
        cur = conn.cursor()
        cur.execute("select * from wo_labour where wo_id = any(%s) order by sr_no", (wanted,))
        for r in cur.fetchall():
            ids[str(r["wo_id"])].append({
                "id": str(r["sr_no"]), "labour": r["final_name"] or r["labour"], "uom": r["uom"],
                "qty": num(r["qty"]), "rate": num(r["rate"]), "taskAllocation": r["task_allocation"]})
    return ids


def woAppGetLabour(email, wo_id):
    try:
        wid = int(str(wo_id).strip())
    except (TypeError, ValueError):
        return []
    with db.connection() as conn:
        cur = conn.cursor()
        return [_labour_out(r) for r in _labour_rows(cur, wid)]


def _check_labour(user, rec, ctx):
    """Labour can be changed by the requester or New Entry users until Highrise is done. Admins: any time."""
    if rec["cancelled"] == "Yes":
        raise UserError("This WO has been cancelled.")
    if rec["entryDone"] == "Yes":
        raise UserError("WO Entry is marked Done. No more labour can be added or removed for this WO.")
    if user["isAdmin"]:
        return
    if rec["userEmail"] != user["email"] and not _has_access(C.ACCESS["newEntry"], rec["project"], "ALL", user["email"], ctx):
        raise UserError("You do not have New Entry Permission for " + rec["project"] + ".")
    if _done(rec, "task") or _done(rec, "highrise"):
        raise UserError("Task Allocation or WO preparation is already done. Only an admin can change labour.")


def woAppAddLabour(email, payload):
    with db.connection() as conn:
        cur = conn.cursor()
        _lock(cur)
        user = _user(email, payload.get("asEmail"))
        rec = _find(cur, payload.get("woId"))
        _check_labour(user, rec, _context(cur))
        lines = payload.get("lines") or []
        if not lines:
            raise UserError("No labour lines to save.")
        # Labour comes from the Labour Master. If the name is not there, the user types it in
        # "New Labour Creation" and it is added to the Labour Master for everyone.
        labour_list = _master(cur, "labour")
        task_list = _master(cur, "task")
        new_names = []
        clean = []
        for i, l in enumerate(lines):
            sel, typed, uom = s(l.get("labour")), s(l.get("newLabour")), _pick(C.UOMS, l.get("uom"))
            try:
                qty, rate, gst = float(l.get("qty")), float(l.get("rate")), float(l.get("gst") or 0)
            except (TypeError, ValueError):
                qty = rate = gst = float("nan")
            if not uom or not (qty > 0) or not (rate >= 0) or not (gst >= 0):
                raise UserError("Line %d: Labour, UOM, Qty and Rate are required (UOM must be from the list)." % (i + 1))
            # The task is chosen here, at Labour Entry. The Task Allocation stage only re-verifies it (and may change it).
            task = _pick(task_list, l.get("task"))
            if not task:
                raise UserError("Line %d: pick a Task from the Task Master (use Add Task in the Task Master page if it is new)." % (i + 1))
            if sel:
                final = _pick(labour_list, sel)
                if not final:
                    raise UserError('Line %d: "%s" is not in the Labour Master. Leave Labour empty and type the new name '
                                    'in New Labour Creation.' % (i + 1, sel))
                sel = final
            else:
                if not typed:
                    raise UserError("Line %d: pick a Labour, or type a new name in New Labour Creation." % (i + 1))
                final = _pick(labour_list, typed) or typed
                if not _pick(labour_list, final):
                    labour_list.append(final)
                    new_names.append(final)
            clean.append({"labour": sel, "uom": uom, "qty": qty, "rate": rate, "gst": gst, "newLabour": typed, "task": task, "final": final})

        # One Labour ID per WO, given with its first labour line and shared by every line of that WO (1,1,1...).
        labour_id = int(rec["labourId"] or 0)
        if not labour_id:
            cur.execute("select labour_id from wo_labour where wo_id = %s order by sr_no limit 1", (rec["woId"],))
            mine = cur.fetchone()
            if mine:
                labour_id = mine["labour_id"]
            else:
                cur.execute("select nextval('wo_labour_id_seq') as n")
                labour_id = cur.fetchone()["n"]
            rec["labourId"] = labour_id
        n = now()
        for l in clean:
            base = money(l["qty"] * l["rate"])
            tax = money(base * (l["gst"] / 100))
            cur.execute(
                """insert into wo_labour (labour_id, wo_id, labour, uom, qty, new_labour, rate, base_amount, gst,
                       tax_amount, total_amount, task_allocation, final_name, entered_by, entry_date)
                   values (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s)""",
                (labour_id, rec["woId"], _safe(l["labour"]), _safe(l["uom"]), l["qty"], _safe(l["newLabour"]),
                 l["rate"], base, l["gst"] / 100, tax, money(base + tax), _safe(l["task"]), _safe(l["final"]), user["email"], n))
        _append_master(cur, "labour", new_names, user["email"])
        _update_amount(cur, rec)
        return [_labour_out(r) for r in _labour_rows(cur, rec["woId"])]


def woAppMarkEntryDone(email, payload):
    """WO Entry Done: locks the labour list of this WO for everyone. It cannot be undone from the app."""
    with db.connection() as conn:
        cur = conn.cursor()
        _lock(cur)
        user = _user(email, payload.get("asEmail"))
        rec = _find(cur, payload.get("woId"))
        _check_labour(user, rec, _context(cur))
        if not _labour_rows(cur, rec["woId"]):
            raise UserError("Add at least one labour line before marking the WO Entry as Done.")
        rec["entryDone"] = "Yes"
        rec["entryDoneBy"] = user["email"]
        rec["entryDoneAt"] = now()
        _save(cur, rec)
        return True


def woAppDeleteLabour(email, payload):
    with db.connection() as conn:
        cur = conn.cursor()
        _lock(cur)
        user = _user(email, payload.get("asEmail"))
        rec = _find(cur, payload.get("woId"))
        _check_labour(user, rec, _context(cur))
        try:
            line_id = int(str(payload.get("lineId")).strip())
        except (TypeError, ValueError):
            raise UserError("Labour line not found.")
        cur.execute("delete from wo_labour where sr_no = %s and wo_id = %s", (line_id, rec["woId"]))
        if cur.rowcount == 0:
            raise UserError("Labour line not found.")
        _update_amount(cur, rec)
        return [_labour_out(r) for r in _labour_rows(cur, rec["woId"])]


# name -> (function, needs the signed-in email as first argument)
API = {
    "woAppGetData": (woAppGetData, True),
    "woAppAddMaster": (woAppAddMaster, True),
    "woAppGetMasters": (woAppGetMasters, True),
    "woAppSubmitRequest": (woAppSubmitRequest, True),
    "woAppActOnStages": (woAppActOnStages, True),
    "woAppCancelRequest": (woAppCancelRequest, True),
    "woAppGetLabourMany": (woAppGetLabourMany, True),
    "woAppGetLabour": (woAppGetLabour, True),
    "woAppAddLabour": (woAppAddLabour, True),
    "woAppMarkEntryDone": (woAppMarkEntryDone, True),
    "woAppDeleteLabour": (woAppDeleteLabour, True),
}
