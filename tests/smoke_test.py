"""
End-to-end check of the Python port against a REAL (empty, test) PostgreSQL database.

    createdb wotest
    psql wotest -f schema.sql -f schema_sync.sql
    DATABASE_URL=postgresql://postgres@localhost/wotest python tests/smoke_test.py

NEVER point this at the live Supabase database: it deletes and re-seeds the master tables.
"""
import ast
import datetime as dt
import json
import os
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))
os.environ.setdefault("APP_ENV", "dev")
import config as C  # noqa: E402
import db  # noqa: E402
import logic as L  # noqa: E402

ADMIN = C.ADMIN_EMAILS[0]
fails = []


def check(cond, msg):
    print(("PASS  " if cond else "FAIL  ") + msg)
    if not cond:
        fails.append(msg)


def raises(fn, text):
    try:
        fn()
    except L.UserError as e:
        return text.lower() in str(e).lower()
    except Exception as e:  # noqa
        print("   unexpected:", repr(e))
        return False
    return False


def email_of(name):
    return name.lower().replace(" ", ".") + "@oswalgroup.net"


def rpc(sql, *params):
    with db.connection() as conn:
        cur = conn.cursor()
        cur.execute(sql, params)
        return cur.fetchone()


def rpc_rows(sql, *params):
    with db.connection() as conn:
        cur = conn.cursor()
        cur.execute(sql, params)
        return cur.fetchall()


def seed():
    # the Stage Config rows are taken from the real seed in Setup.gs
    text = (ROOT / "gas_source" / "Setup.gs").read_text(encoding="utf-8")
    rows = []
    for m in re.finditer(r"^\s*(\[(?:\d+|\"—\"),.*\]),?\s*$", text, re.M):
        rows.append(ast.literal_eval(m.group(1)))
    assert len(rows) >= 60, len(rows)
    base = [p for p in C.PROJECTS if p not in C.PROJECT_LIKE]
    stage = []
    names = set()
    for r in rows:
        projects = {p: r[5 + i] for i, p in enumerate(base) if r[5 + i]}
        names.update(v for v in [r[4]] + list(projects.values()) if v)
        stage.append({"stage_order": str(r[0]), "stage_key": r[1], "stage_name": r[2], "types": r[3],
                      "all_projects": r[4], "projects": projects})
    people = [{"name": n, "email": email_of(n)} for n in sorted(names)]
    people.append({"name": "Req User", "email": "req@oswalgroup.net"})
    allp = ", ".join(C.PROJECTS)
    access = [
        {"access_types": "New Entry Permission", "projects": allp, "names_emails": "req@oswalgroup.net"},
        {"access_types": "Cancel Permission", "projects": allp, "names_emails": ""},
        {"access_types": "Backup Approver", "projects": allp, "stage_keys": "wbs", "types": "ALL",
         "names_emails": "backup.person@oswalgroup.net"},
    ]
    with db.connection() as conn:
        cur = conn.cursor()
        for t in ("wo_labour", "wo_request_stages", "wo_requests", "wo_masters", "wo_people", "wo_stage_config", "wo_access_control"):
            cur.execute("delete from " + t)
        cur.execute("alter sequence wo_requests_wo_id_seq restart with 1")
        cur.execute("alter sequence wo_requests_sr_no_seq restart with 1")
        cur.execute("alter sequence wo_labour_sr_no_seq restart with 1")
        cur.execute("alter sequence wo_labour_id_seq restart with 1")
    res = rpc("select wo_sync_masters(%s::jsonb) as r", json.dumps({
        "people": people, "contractors": ["ABC Constructions", "XYZ Works"], "tasks": ["Plastering", "Brick Work", "Tiling"],
        "labours": ["Mason", "Helper"], "stage_config": stage, "access_control": access}))["r"]
    check(res["stage_config"] == len(rows) and res["people"] == len(people), "wo_sync_masters seeded %s" % res)
    # running it again must not duplicate anything
    res2 = rpc("select wo_sync_masters(%s::jsonb) as r", json.dumps({"contractors": ["abc constructions"], "labours": ["Mason"]}))["r"]
    check(res2["contractors"] == 0 and res2["labours"] == 0, "wo_sync_masters is idempotent / case-insensitive")


def main():
    seed()
    payload = lambda **kw: dict({"project": "Orchard Amritaya", "materialType": "PLANNED", "variety": "NEW WO", "type": "SITE",
                                 "contractor": "abc constructions", "pointOfUsage": "Tower A", "advancePct": "10",
                                 "leadTime": "15", "paymentTerms": "30 days", "validTill": "2027-03-31", "tds": "2%",
                                 "remarks": ""}, **kw)
    # Monday 2026-12-21 10:00 IST so the planned dates are easy to check (Sunday rule: 27 Dec -> 28 Dec)
    L._now_override = lambda: dt.datetime(2026, 12, 21, 10, 0, tzinfo=C.APP_TZ)

    d = L.woAppGetData("req@oswalgroup.net", "")
    check(d["requestableProjects"] == C.PROJECTS, "requester may raise WOs in every project (incl. Newtown - HO)")
    d = L.woAppGetData("nobody@oswalgroup.net", "")
    check(d["requestableProjects"] == [], "unknown user cannot raise a WO")
    check(raises(lambda: L.woAppSubmitRequest("nobody@oswalgroup.net", payload()), "New Entry Permission"), "submit refused without permission")
    check(raises(lambda: L.woAppSubmitRequest("req@oswalgroup.net", payload(contractor="Nope")), "Contractor not found"), "contractor must be in the master")
    check(raises(lambda: L.woAppSubmitRequest("req@oswalgroup.net", payload(leadTime="1a")), "digits only"), "lead time digits")
    check(raises(lambda: L.woAppSubmitRequest("req@oswalgroup.net", payload(advancePct="120")), "between 0 and 100"), "advance % range")

    r1 = L.woAppSubmitRequest("req@oswalgroup.net", payload())
    check(r1 == {"woId": 1}, "first WO gets ID 1")
    d = L.woAppGetData(ADMIN, "")
    w = [x for x in d["requests"] if x["woId"] == 1][0]
    check(w["contractor"] == "ABC CONSTRUCTIONS" and w["advancePct"] == "10%" and w["validTill"] == "31-Mar-2027", "master spelling, % and date display")
    check(set(w["stages"]) == {"approval", "approval2", "task", "wbs", "highrise", "siteVer", "sbCheck", "finalVer",
                               "advance", "print", "sentSite", "returned", "file"} - {"finalVer", "advance", "print", "sentSite", "returned", "file"} | {"finalVer", "advance", "print", "sentSite", "returned", "file"},
          "SITE WO has the SITE stages only")
    check("sentCon" not in w["stages"] and "acsVer" not in w["stages"], "no Contractor / Accounts stage on a SITE WO")
    check(w["stages"]["approval"]["approver"] == "Bikash Haldar", "approval approver = Stage Config (SITE)")
    check(w["stages"]["approval"]["planned"].startswith("22-Dec-2026"), "approval planned = +1 day")
    check(w["stages"]["task"]["planned"] == w["stages"]["approval2"]["planned"], "task planned = 2nd approval planned")
    check(w["stages"]["highrise"]["approver"] == "Pradip Acharya", "highrise approver for SITE / Orchard Amritaya")

    # Newtown - HO behaves exactly like HO
    r2 = L.woAppSubmitRequest("req@oswalgroup.net", payload(project="Newtown - HO", type="ACCOUNTS"))
    rh = L.woAppSubmitRequest("req@oswalgroup.net", payload(project="HO", type="ACCOUNTS"))
    allr = {x["woId"]: x for x in L.woAppGetData(ADMIN, "")["requests"]}
    check(all(allr[r2["woId"]]["stages"][k]["approver"] == allr[rh["woId"]]["stages"][k]["approver"] for k in allr[rh["woId"]]["stages"])
          and allr[rh["woId"]]["stages"]["highrise"]["approver"] == "Tulika Saha",
          "Newtown - HO resolves the same approvers as HO")

    # labour
    check(raises(lambda: L.woAppAddLabour("req@oswalgroup.net", {"woId": 1, "lines": []}), "No labour lines"), "empty labour refused")
    check(raises(lambda: L.woAppAddLabour("req@oswalgroup.net", {"woId": 1, "lines": [{"labour": "Plumber", "uom": "NOS", "task": "Plastering", "qty": 1, "rate": 1}]}), "not in the Labour Master"), "labour must be in master")
    lines = L.woAppAddLabour("req@oswalgroup.net", {"woId": 1, "lines": [
        {"labour": "mason", "uom": "nos", "task": "plastering", "qty": 10, "rate": 100, "gst": 18, "newLabour": ""},
        {"labour": "", "uom": "CUM", "task": "Plastering", "qty": 2.5, "rate": 40, "gst": 0, "newLabour": "Welder"}]})
    check(len(lines) == 2 and lines[0]["labourId"] == 1 and lines[1]["labourId"] == 1, "labour ID 1 shared by every line of WO 1")
    check(lines[0]["labour"] == "Mason" and lines[0]["uom"] == "NOS" and lines[0]["total"] == 1180 and lines[0]["gst"] == 18, "line maths")
    check(lines[1]["labour"] == "Welder" and lines[1]["total"] == 100, "new labour name created from New Labour Creation")
    check("Welder" in L.woAppGetData(ADMIN, "")["labours"], "new labour name is in the master")
    L.woAppAddLabour("req@oswalgroup.net", {"woId": 2, "lines": [{"labour": "Helper", "uom": "NOS", "task": "Tiling", "qty": 1, "rate": 10, "gst": 5}]})
    check(L.woAppGetLabour(ADMIN, 2)[0]["labourId"] == 2, "WO 2 gets labour ID 2")
    more = L.woAppAddLabour("req@oswalgroup.net", {"woId": 1, "lines": [{"labour": "Helper", "uom": "NOS", "task": "Tiling", "qty": 1, "rate": 5, "gst": 0}]})
    check(more[2]["labourId"] == 1, "later lines keep the WO's labour ID")
    w = [x for x in L.woAppGetData(ADMIN, "")["requests"] if x["woId"] == 1][0]
    check(w["amount"] == 1285 and w["labourId"] == 1, "WO amount = sum of labour totals (1285)")
    gone = L.woAppDeleteLabour("req@oswalgroup.net", {"woId": 1, "lineId": more[2]["id"]})
    check(len(gone) == 2, "labour line deleted")

    # a WO is not in the approval flow until "WO Entry Done"
    check(raises(lambda: L.woAppAddLabour("req@oswalgroup.net", {"woId": 1, "lines": [{"labour": "Mason", "uom": "NOS", "qty": 1, "rate": 1, "gst": 0}]}), "pick a Task"), "labour entry needs a task")
    check(raises(lambda: L.woAppAddLabour("req@oswalgroup.net", {"woId": 1, "lines": [{"labour": "Mason", "uom": "NOS", "task": "Nope", "qty": 1, "rate": 1, "gst": 0}]}), "pick a Task"), "labour entry task must be in the Task Master")
    r0 = L.woAppActOnStages("bikash.haldar@oswalgroup.net", {"items": [{"woId": 1, "stageKey": "approval", "extraFields": {}}]})["results"][0]
    check(not r0["success"] and "WO Entry is not marked Done" in r0["error"], "no approval before WO Entry Done: %s" % r0.get("error"))
    check(L.woAppMarkEntryDone("req@oswalgroup.net", {"woId": 1}), "WO 1 Entry Done")

    # approval order
    def act(who, wo, key, extra=None, expect_ok=True):
        res = L.woAppActOnStages(who, {"items": [{"woId": wo, "stageKey": key, "extraFields": extra or {}}]})["results"][0]
        return res

    r = act("somnath.mondal@oswalgroup.net", 1, "task", {"allocations": {}})
    check(not r["success"] and "approval2" not in r.get("error", "") and "Complete" in r["error"], "Task blocked until 2nd Approval: %s" % r.get("error"))
    r = act("somnath.mondal@oswalgroup.net", 1, "approval2")
    check(not r["success"] and "Approval Stage" in r["error"], "2nd approval blocked until Approval")
    r = act("somnath.mondal@oswalgroup.net", 1, "approval")
    check(not r["success"] and "not the assigned approver" in r["error"], "wrong person cannot approve")
    check(act("bikash.haldar@oswalgroup.net", 1, "approval")["success"], "approver approves stage 1")
    r = act("bikash.haldar@oswalgroup.net", 1, "approval")
    check(not r["success"] and "already marked" in r["error"], "cannot approve twice")
    check(act("somnath.mondal@oswalgroup.net", 1, "approval2")["success"], "2nd approval done")
    wbs = act(ADMIN, 1, "wbs")
    check(not wbs["success"] and "Task Allocation" in wbs["error"], "WBS blocked until Task Allocation is done")
    r = act("somnath.mondal@oswalgroup.net", 1, "task", {"allocations": {L.woAppGetLabour(ADMIN, 1)[0]["id"]: "not a task"}})
    check(not r["success"] and "pick a Task Name" in r["error"], "task allocation refuses a name that is not in the Task Master")
    ids = [l["id"] for l in L.woAppGetLabour(ADMIN, 1)]
    r = act("somnath.mondal@oswalgroup.net", 1, "task", {"allocations": {ids[1]: "Tiling"}})
    check(r["success"], "task allocation keeps the Labour Entry task and lets the approver change a line")
    lab = L.woAppGetLabour(ADMIN, 1)
    check([l["taskAllocation"] for l in lab] == ["PLASTERING", "TILING"], "tasks saved per labour line (capitals)")
    w = [x for x in L.woAppGetData(ADMIN, "")["requests"] if x["woId"] == 1][0]
    check(w["taskName"] == "PLASTERING, TILING", "Task Name column lists the distinct tasks")
    check(raises(lambda: L.woAppAddLabour("req@oswalgroup.net", {"woId": 1, "lines": [{"labour": "Helper", "uom": "NOS", "task": "plastering", "qty": 1, "rate": 1, "gst": 0}]}), "WO Entry is marked Done"), "labour locked once WO Entry is done")
    check(act("backup.person@oswalgroup.net", 1, "wbs")["success"], "backup approver can act on wbs")
    r = act("pradip.acharya@oswalgroup.net", 1, "highrise")
    check(not r["success"] and "WO No.(ERP) is required" in r["error"], "extra field required")
    r = act("pradip.acharya@oswalgroup.net", 1, "highrise", {"woNo": "ERP-77"})
    check(not r["success"] and "Link is required" in r["error"], "highrise needs the Link too")
    check(act("pradip.acharya@oswalgroup.net", 1, "highrise", {"woNo": "ERP-77", "link": "https://x"})["success"], "highrise with WO No. and Link")
    check(act("sourav.mondal@oswalgroup.net", 1, "siteVer")["success"], "site verification")
    adv = act(ADMIN, 1, "advance")
    check(not adv["success"] and "Final Verification" in adv["error"], "Advance Payment waits for Final Verification")
    r = act(ADMIN, 1, "sbCheck")
    check(r["success"], "SB check")
    w = [x for x in L.woAppGetData(ADMIN, "")["requests"] if x["woId"] == 1][0]
    check(w["stages"]["finalVer"]["planned"].startswith("22-Dec-2026"), "Final Verification planned = SB check date + 1")
    check(w["stages"]["print"]["planned"].startswith("23-Dec-2026") and w["stages"]["sentSite"]["planned"].startswith("25-Dec-2026"), "print +1, sent to site +2")
    check(w["stages"]["returned"]["planned"].startswith("25-Jan-2027") and w["stages"]["file"]["planned"].startswith("27-Jan-2027"),
          "return = sent + 30 days (a Sunday moves to Monday), file = +1 but 26-Jan is a holiday so it moves to 27-Jan")
    check(w["stages"]["sbCheck"]["delay"] == 7, "early work = positive delay (planned 28-Dec, done 21-Dec = +7)")
    check(act(ADMIN, 1, "finalVer")["success"] and act(ADMIN, 1, "advance")["success"], "final verification, then advance payment")
    for k in ("print", "sentSite", "returned"):
        check(act(ADMIN, 1, k)["success"], k + " done")
    check(act(ADMIN, 1, "file")["success"], "file stage done (no link needed any more)")
    w = [x for x in L.woAppGetData(ADMIN, "")["requests"] if x["woId"] == 1][0]
    check(w["status"] == "Done", "WO is Done after every applicable stage")
    check(raises(lambda: L.woAppCancelRequest(ADMIN, {"woId": 1, "reason": "x"}), "completed WO cannot be cancelled"), "a Done WO cannot be cancelled")

    # a non-SITE WO: ACCOUNTS (verification stage differs, no 2nd approval, sent to contractor)
    r3 = L.woAppSubmitRequest("req@oswalgroup.net", payload(type="ACCOUNTS", advancePct="0"))
    w3 = [x for x in L.woAppGetData(ADMIN, "")["requests"] if x["woId"] == r3["woId"]][0]
    check("acsVer" in w3["stages"] and "approval2" not in w3["stages"] and "advance" not in w3["stages"], "ACCOUNTS: ACS verification, no 2nd approval, no advance")
    check(w3["advanceRequired"] == "No" and w3["stages"]["approval"]["approver"] == "Sandip Das", "ACCOUNTS approver")

    # entry done + cancel
    L.woAppAddLabour("req@oswalgroup.net", {"woId": r3["woId"], "lines": [{"labour": "Mason", "uom": "NOS", "task": "plastering", "qty": 1, "rate": 1, "gst": 0}]})
    check(L.woAppMarkEntryDone("req@oswalgroup.net", {"woId": r3["woId"]}), "WO Entry Done")
    check(raises(lambda: L.woAppAddLabour(ADMIN, {"woId": r3["woId"], "lines": [{"labour": "Mason", "uom": "NOS", "task": "plastering", "qty": 1, "rate": 1, "gst": 0}]}), "WO Entry is marked Done"), "entry done locks labour even for admins")
    check(raises(lambda: L.woAppCancelRequest("req@oswalgroup.net", {"woId": r3["woId"], "reason": "dup"}), "Cancel Permission"), "cancel needs permission")
    check(L.woAppCancelRequest("somnath.mondal@oswalgroup.net", {"woId": r3["woId"], "reason": "dup", "cancelDate": "2026-12-22"}), "Cancel Permission row of Stage Config works")
    w3 = [x for x in L.woAppGetData(ADMIN, "")["requests"] if x["woId"] == r3["woId"]][0]
    check(w3["cancelled"] and w3["cancelledAt"] == "22-Dec-2026" and not w3["stages"]["approval"]["canAct"], "cancelled WO cannot be acted on")

    # masters
    check("NEW TASK" in L.woAppAddMaster("req@oswalgroup.net", {"kind": "task", "name": "New Task"}), "anyone can add a task name (stored in capitals)")
    check(raises(lambda: L.woAppAddMaster("somnath.mondal@oswalgroup.net", {"kind": "task", "name": " new  task"}), "already in the master"), "no duplicate task names")
    check("NEW TASK" in L.woAppGetMasters("req@oswalgroup.net")["tasks"], "woAppGetMasters returns the latest names")
    check("NEW CON" in L.woAppAddMaster("req@oswalgroup.net", {"kind": "contractor", "name": "New Con"}), "contractor add by anyone (stored in capitals)")
    check(raises(lambda: L.woAppAddMaster("req@oswalgroup.net", {"kind": "contractor", "name": "new con"}), "already in the master"), "no duplicate master names")
    check(raises(lambda: L.woAppAddMaster("req@oswalgroup.net", {"kind": "contractor", "name": "  New   CON "}), "already in the master"), "no duplicate even with extra spaces / different case")
    check(all(v == v.upper() for v in L.woAppAddMaster("req@oswalgroup.net", {"kind": "contractor", "name": "another con"})), "every contractor name is in capitals")
    res3 = rpc("select wo_sync_masters(%s::jsonb) as r", json.dumps({"contractors": ["sheet con", "SHEET  CON", "Sheet Con"], "tasks": ["sheet task"]}))["r"]
    check(res3["contractors"] == 1 and res3["tasks"] == 1, "sheet sync: duplicates collapse to one name %s" % res3)
    cons_db = [r["name"] for r in rpc_rows("select name from wo_masters where master in ('contractor','task')")]
    check(all(n == n.upper() for n in cons_db), "contractor/task rows in the database are all capitals")
    check(raises(lambda: L.woAppAddMaster(ADMIN, {"kind": "labour", "name": "x"}), "cannot be added"), "labour names are not added here")

    # bulk + savepoint: one bad item must not undo a good one
    ra = L.woAppSubmitRequest("req@oswalgroup.net", payload(type="LEGAL", advancePct="0"))["woId"]
    rb = L.woAppSubmitRequest("req@oswalgroup.net", payload(type="LEGAL", advancePct="0"))["woId"]
    for w_ in (ra, rb):
        L.woAppAddLabour("req@oswalgroup.net", {"woId": w_, "lines": [{"labour": "Mason", "uom": "NOS", "task": "Plastering", "qty": 1, "rate": 1, "gst": 0}]})
        L.woAppMarkEntryDone("req@oswalgroup.net", {"woId": w_})
    res = L.woAppActOnStages("abhradeep.sinha@oswalgroup.net", {"items": [
        {"woId": ra, "stageKey": "approval"}, {"woId": 9999, "stageKey": "approval"}, {"woId": rb, "stageKey": "approval"}]})["results"]
    check([x["success"] for x in res] == [True, False, True], "bulk approval: one failure does not undo the others")

    # ---------------- sync SQL ----------------
    flat = rpc("select wo_flat_request(1) as f")["f"]
    check(flat["woId"] == 1 and flat["project"] == "Orchard Amritaya" and flat["highrise.woNo"] == "ERP-77" and flat["highrise.link"] == "https://x" and "file.link" not in flat
          and flat["approval.planned"].startswith("2026-12-22") and flat["validTill"] == "2027-03-31" and flat["advancePct"] == "10%"
          and flat["cancelled"] == "No" and flat["status"] == "Done", "wo_flat_request has the Code.gs field keys")
    ch = rpc("select wo_changes_since(null, 0, 2) as c")["c"]
    check(len(ch["requests"]) == 2 and ch["more"] and ch["last_wo"] == 2 and len(ch["labour"]["1"]) == 2, "full pull is paged by WO ID and carries the labour lines")
    future = rpc("select (clock_timestamp() + interval '1 minute')::text as t")["t"]
    check(rpc("select wo_changes_since(%s) as c", future)["c"]["requests"] == [], "an incremental pull with nothing new returns nothing")
    check(len(rpc("select wo_changes_since(%s) as c", ch["now"])["c"]["requests"]) >= 1, "the 10 second overlap re-sends very recent changes (harmless, the sheet writer is idempotent)")
    before = rpc("select clock_timestamp()::text as t")["t"]
    L.woAppAddLabour("req@oswalgroup.net", {"woId": r2["woId"], "lines": [{"labour": "Mason", "uom": "NOS", "task": "plastering", "qty": 1, "rate": 1, "gst": 0}]})
    ch = rpc("select wo_changes_since(%s) as c", before)["c"]
    check(r2["woId"] in [r["woId"] for r in ch["requests"]] and len(ch["labour"][str(r2["woId"])]) == 2, "a labour change marks its WO as changed and sends its lines")
    before = rpc("select clock_timestamp()::text as t")["t"]
    import time
    time.sleep(0.05)
    L.woAppDeleteLabour("req@oswalgroup.net", {"woId": r2["woId"], "lineId": L.woAppGetLabour(ADMIN, r2["woId"])[-1]["id"]})
    ch = rpc("select wo_changes_since(%s) as c", before)["c"]
    check(r2["woId"] in [r["woId"] for r in ch["requests"]], "a deleted labour line marks its WO as changed")

    out = rpc("select wo_push_row(%s, %s::jsonb) as r", 3, json.dumps({"approval.planned": "2027-01-05 10:30:00", "remarks": "edited in sheet",
                                                              "type": "SITE", "wbs.status": "Done", "approval2.status": "Done"}))["r"]
    check(sorted(out["applied"]) == ["approval.planned", "remarks", "wbs.status"] and len(out["errors"]) == 2, "wo_push_row: applies editable keys, rejects the rest: %s" % json.dumps(out["errors"]))
    flat = rpc("select wo_flat_request(3) as f")["f"]
    check(flat["approval.planned"] == "2027-01-05 10:30:00" and flat["remarks"] == "edited in sheet", "pushed planned date / remarks are stored")
    out = rpc("select wo_push_row(%s, %s::jsonb) as r", 3, json.dumps({"wbs.status": "Maybe"}))["r"]
    check(not out["ok"], "bad status value is rejected")
    out = rpc("select wo_push_row(%s, %s::jsonb) as r", 404, json.dumps({"remarks": "x"}))["r"]
    check(not out["ok"], "unknown WO is reported")

    imp = {"request": {"woId": 50, "srNo": 50, "labourId": 9, "project": "Orchard Amritaya", "type": "SITE", "contractor": "ABC Constructions",
                       "advancePct": "10%", "advanceRequired": "Yes", "validTill": "2027-01-01", "status": "Not Done", "cancelled": "No",
                       "userEmail": "Req@oswalgroup.net", "entryTimestamp": "2026-12-01 09:00:00", "amount": 118,
                       "approval.approver": "Bikash Haldar", "approval.status": "Approved", "approval.planned": "2026-12-02 09:00:00",
                       "highrise.woNo": "E1", "task.status": "Not Done"},
           "labour": [{"srNo": 70, "labourId": 9, "woId": 50, "labour": "Mason", "uom": "NOS", "qty": 1, "rate": 100, "base": 100, "gst": 0.18,
                       "tax": 18, "total": 118, "entryDate": "2026-12-01 09:05:00"}]}
    check(rpc("select wo_import_row(%s::jsonb) as r", json.dumps(imp))["r"]["skipped"] is False, "wo_import_row imports a sheet WO")
    check(rpc("select wo_import_row(%s::jsonb) as r", json.dumps(imp))["r"]["skipped"] is True, "importing again skips it (never overwrites)")
    rpc("select wo_reseed_sequences()")
    nxt = L.woAppSubmitRequest("req@oswalgroup.net", payload())["woId"]
    check(nxt == 51, "after the import the next WO ID is 51 (got %s)" % nxt)
    flat = rpc("select wo_flat_request(50) as f")["f"]
    check(flat["approval.status"] == "Approved" and flat["highrise.woNo"] == "E1" and flat["userEmail"] == "req@oswalgroup.net", "imported values round-trip")
    L.woAppAddLabour("req@oswalgroup.net", {"woId": 50, "lines": [{"labour": "Mason", "uom": "NOS", "task": "plastering", "qty": 1, "rate": 1, "gst": 0}]})
    check(L.woAppGetLabour(ADMIN, 50)[-1]["id"] == "71" and L.woAppGetLabour(ADMIN, 50)[-1]["labourId"] == 9, "labour numbers continue after the import")

    print()
    print("ALL PASSED" if not fails else "FAILED: %d" % len(fails))
    db.close_pool()
    sys.exit(1 if fails else 0)


if __name__ == "__main__":
    main()
