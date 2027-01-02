/**
 * Code.gs - Work Order (WO) Approval Tracker.
 * Same structure as the Purchase IMS approval flow:
 *   "Stage Config"      -> Stage x Project grid of approvers (one name per cell)
 *   "Type Approvers"    -> short list of exceptions: a Type + Stage (+ projects) with its own approver
 *   "Access Control"    -> New Entry Permission, Cancel Permission, Backup Approver
 *   "People"            -> Name -> Email
 *   "WO Request Entry"  -> one row per WO, all stage data in wide columns
 *   "Labour Entry"      -> many rows per WO ID
 *   "Contractor Master", "Task Master", "Labour Master" -> one list of names each (column A)
 * Columns are matched by HEADER NAME. New columns are appended at the end only.
 */
var WOAPP_SHEET = {
  TRACKER: 'WO Request Entry', LABOUR: 'Labour Entry', CONFIG: 'Stage Config',
  ACCESS: 'Access Control', PEOPLE: 'People', CONTRACTORS: 'Contractor Master', TASKS: 'Task Master', LABOURS: 'Labour Master', ADDITIONS: 'Master Additions', SETTINGS: 'Settings'
};
var WOAPP_ADMIN_EMAILS = ['bnaskar.systems@oswalgroup.net', 'mmondal.systems@oswalgroup.net'];
var WOAPP_PROJECTS = ['Orchard Amritaya', 'Orchard Anandaa', 'NEW TOWN - RAJARHAT', 'Orchard Avaasa', 'TITAGARH', 'HO', 'Newtown - HO'];
// A project listed here has exactly the same approvers and permissions as the project on the right.
var WOAPP_PROJECT_LIKE = { 'Newtown - HO': 'HO' };
var WOAPP_TYPES = ['SITE', 'ACCOUNTS', 'MARKETING', 'SALES', 'IT', 'ADMIN', 'LEGAL', 'PURCHASE'];
var WOAPP_MATERIAL_TYPES = ['PLANNED', 'NON-PLANNED'];
var WOAPP_VARIETIES = ['NEW WO', 'AMENDMENT'];
var WOAPP_GAP = { DEFAULT: 1, SB_CHECK: 2, SENT: 2, RETURN_SITE: 30, RETURN_OTHER: 5 };
var WOAPP_ACCESS = { newEntry: 'New Entry Permission', cancel: 'Cancel Permission', backup: 'Backup Approver' };
var WOAPP_UOMS = ["NOS", "CUM", "SQM", "RMT", "Monthly", "CFT", "UNIT", "DAYS", "LS", "TRIP", "Yearly", "FT", "PICS", "Secs", "PCS", "BAG", "MT", "MTR", "HP-HR", "RFT", "LUMSUM", "Head", "HOURS", "HRS", "MAN/DAY", "AREA", "Session", "SET", "LOT", "JOB", "KG", "PIECE/DAY", "SQFT", "PER/SQFT", "RUPEES", "MONTH", "BUNDLE", "SPACES", "Quarterly", "FLOOR", "ACRE", "PER/PERSON", "PER /BIGHA", "PUMP/MONTH", "HP"];
var WOAPP_CONFIG_FIXED = ['Stage Order', 'Stage Key', 'Stage Name', 'Type(s)', 'All Projects'];
var WOAPP_ACCESS_HEADERS = ['Access Type(s)', 'Project(s)', 'Stage Key(s) (backup only)', 'Type(s) (backup only)', 'Notes', 'Names / Emails (comma-separated)'];

var WOAPP_STAGE_DEFS = [
  { key: 'approval', name: 'Approval Stage', done: 'Approved' },
  { key: 'approval2', name: '2nd Approval Stage', done: 'Approved' },
  { key: 'task', name: 'Task Allocation Stage', done: 'Done', lines: true },
  { key: 'wbs', name: 'WBS Stage', done: 'Done' },
  { key: 'highrise', name: 'WO Prepare in Highrise Stage', done: 'Done', extra: [{ key: 'woNo', label: 'WO No.(ERP)' }, { key: 'link', label: 'Link' }] },
  { key: 'siteVer', name: 'Site Verification Stage', done: 'Done' },
  { key: 'acsVer', name: 'Accounts Verification Stage', done: 'Done' },
  { key: 'mmVer', name: 'Marketing Or Maintenance Verification Stage', done: 'Done' },
  { key: 'itaVer', name: 'IT/Admin Verification Stage', done: 'Done' },
  { key: 'sbCheck', name: 'WO Check by SB Stage', done: 'Done' },
  { key: 'finalVer', name: 'Final Verification Stage', done: 'Done' },
  { key: 'advance', name: 'Advance Payment in ERP Stage', done: 'Done' },
  { key: 'print', name: 'WO Print & Signed Stage', done: 'Done' },
  { key: 'sentSite', name: 'WO Sent to Site Stage', done: 'Done' },
  { key: 'sentCon', name: 'WO Sent to Contractor Stage', done: 'Done' },
  { key: 'returned', name: 'WO Return to Purchase Dept. Stage', done: 'Done' },
  { key: 'file', name: 'WO File Stage', done: 'Done' }
];

var WOAPP_BASE = [
  ['srNo', 'Sr No'], ['woId', 'WO ID No.'], ['labourId', 'Labour ID'], ['project', 'Project'], ['materialType', 'Material Type'],
  ['variety', 'Variety'], ['type', 'Type'], ['contractor', 'Contractors'], ['pointOfUsage', 'Point of Usage'],
  ['advancePct', 'Advance Percentage'], ['leadTime', 'Payment Terms(Lead Time)'], ['taskName', 'Task Name'],
  ['paymentTerms', 'Payment Terms'], ['validTill', 'WO Valid Till'], ['tds', 'TDS'],
  ['advanceRequired', 'Advance Payment Required'], ['amount', 'WO Amount'], ['entryDone', 'WO Entry Done'], ['entryDoneBy', 'WO Entry Done By'], ['entryDoneAt', 'WO Entry Done At'], ['status', 'Status'],
  ['cancelled', 'Cancelled'], ['cancelledBy', 'Cancelled By'], ['cancelledAt', 'Cancelled At'],
  ['cancelReason', 'Cancel Reason'], ['raisedBy', 'Raised By'], ['userEmail', 'UserEmail'],
  ['remarks', 'Remarks'], ['entryTimestamp', 'Entry Timestamp']
];
var WOAPP_SUBCOLS = [['approver', 'Approver'], ['planned', 'Planned Date'], ['actual', 'Actual Date'],
  ['delay', 'Delay (days)'], ['status', 'Status'], ['approvedBy', 'Approved By']];
/** Column headers that were renamed. Existing sheets are renamed in place (the data stays in the column). */
var WOAPP_HEADER_RENAMES = { 'Remarks OR New Labour Creation': 'New Labour Creation' };
var WOAPP_LABOUR_HEADERS = ['ID', 'SR No.', 'WO ID No.', 'Labour', 'UOM', 'Qty', 'New Labour Creation',
  'Proposed Rate', 'Base Amount', 'GST', 'Tax Amount', 'Total Amount', 'Task Allocation', 'Final Labour Name',
  'Entered By', 'Entry Date'];

/* ---------------- Web app ---------------- */

function doGet() {
  return HtmlService.createHtmlOutputFromFile('Index')
    .setTitle('WO Approval Tracker')
    .addMetaTag('viewport', 'width=device-width, initial-scale=1');
}

/** Real user, or the "Test As" email when the real user is an admin. */
function woAppUser_(asEmail) {
  var real = String(Session.getActiveUser().getEmail() || '').toLowerCase();
  var realIsAdmin = WOAPP_ADMIN_EMAILS.indexOf(real) !== -1;
  var testing = !!(asEmail && realIsAdmin);
  var email = testing ? String(asEmail).trim().toLowerCase() : real;
  return { email: email, isAdmin: WOAPP_ADMIN_EMAILS.indexOf(email) !== -1, realIsAdmin: realIsAdmin, testing: testing };
}

function woAppGetData(asEmail) {
  var user = woAppUser_(asEmail);
  var ctx = woAppContext_();
  var t = woAppTracker_();
  var requests = t.rows.map(function (row) { return woAppToRequest_(woAppRecord_(t, row), user, ctx); }).reverse();

  var myStageKeys = WOAPP_STAGE_DEFS.filter(function (stage) {
    if (user.isAdmin) return true;
    var inGrid = ctx.config.some(function (r) {
      return r['Stage Key'] === stage.key && Object.keys(r).some(function (col) {
        if (WOAPP_CONFIG_FIXED.indexOf(col) !== -1) return false;
        return woAppEmails_(r[col], ctx.people).indexOf(user.email) !== -1;
      }) || (r['Stage Key'] === stage.key && woAppEmails_(r['All Projects'], ctx.people).indexOf(user.email) !== -1);
    });
    return inGrid || WOAPP_PROJECTS.some(function (p) {
      return woAppHasAccess_(WOAPP_ACCESS.backup, p, stage.key, user.email, ctx);
    });
  }).map(function (s) { return s.key; });

  return {
    user: user,
    stages: WOAPP_STAGE_DEFS,
    requests: requests,
    myStageKeys: myStageKeys,
    canAddTask: true,   // anyone can add a task name (always capitals, no duplicates)
    requestableProjects: WOAPP_PROJECTS.filter(function (p) {
      return user.isAdmin || woAppHasAccess_(WOAPP_ACCESS.newEntry, p, 'ALL', user.email, ctx);
    }),
    projects: WOAPP_PROJECTS, types: WOAPP_TYPES, materialTypes: WOAPP_MATERIAL_TYPES, varieties: WOAPP_VARIETIES,
    contractors: woAppMaster_(WOAPP_SHEET.CONTRACTORS), points: [], tasks: woAppMaster_(WOAPP_SHEET.TASKS),
    labours: woAppMaster_(WOAPP_SHEET.LABOURS), uoms: WOAPP_UOMS
  };
}

/* ---------------- Masters (Contractor / Task / Labour) ---------------- */
/** Names in column A (row 2 down) of a master tab, without blanks or duplicates. */
/**
 * Names of a master = the master tab (it may be an IMPORTRANGE, so the app never writes into it)
 * + the names added through the app, kept on the "Master Additions" tab.
 */
/** Contractor and Task names are always stored in capital letters with single spaces. */
function woAppMasterName_(v) {
  return String(v === null || v === undefined ? '' : v).replace(/\s+/g, ' ').trim().toUpperCase();
}

function woAppMaster_(sheetName) {
  var sheet = woAppSheet_(sheetName), names = [];
  if (sheet.getLastRow() >= 2) {
    names = sheet.getRange(2, 1, sheet.getLastRow() - 1, 1).getValues().map(function (r) { return String(r[0]).trim(); });
  }
  var add = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(WOAPP_SHEET.ADDITIONS);
  if (add && add.getLastRow() >= 2) {
    add.getRange(2, 1, add.getLastRow() - 1, 2).getValues().forEach(function (r) {
      if (String(r[0]).trim() === sheetName) names.push(String(r[1]).trim());
    });
  }
  var caps = (sheetName === WOAPP_SHEET.CONTRACTORS || sheetName === WOAPP_SHEET.TASKS);
  var seen = {}, out = [];
  names.forEach(function (v) {
    if (caps) v = woAppMasterName_(v);
    if (!v || seen[v.toUpperCase()]) return;
    seen[v.toUpperCase()] = true;
    out.push(v);
  });
  return out;
}

/** The master's own spelling of a name (case-insensitive), or '' when it is not in the list. */
function woAppPick_(list, name) {
  var n = String(name || '').trim().toUpperCase();
  for (var i = 0; i < list.length; i++) if (list[i].toUpperCase() === n) return list[i];
  return '';
}

function woAppAppendMaster_(sheetName, names, email) {
  if (!names.length) return;
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sheet = ss.getSheetByName(WOAPP_SHEET.ADDITIONS);
  if (!sheet) {
    sheet = ss.insertSheet(WOAPP_SHEET.ADDITIONS);
    sheet.getRange(1, 1, 1, 4).setValues([['Master', 'Name', 'Added By', 'Added At']]).setFontWeight('bold');
    sheet.setFrozenRows(1);
    try { WO_format(); } catch (e) {}
  }
  var now = new Date();
  sheet.getRange(sheet.getLastRow() + 1, 1, names.length, 4).setValues(names.map(function (n) {
    return [sheetName, woAppSafe_(n), email || '', now];
  }));
}

/** True when the user is an approver of that stage in Stage Config (any type or project) or a backup approver. */
function woAppIsStageUser_(stageKey, user, ctx) {
  if (user.isAdmin) return true;
  var inGrid = ctx.config.some(function (r) {
    return r['Stage Key'] === stageKey && Object.keys(r).some(function (col) {
      if (WOAPP_CONFIG_FIXED.indexOf(col) !== -1 && col !== 'All Projects') return false;
      return woAppEmails_(r[col], ctx.people).indexOf(user.email) !== -1;
    });
  });
  return inGrid || WOAPP_PROJECTS.some(function (p) {
    return woAppHasAccess_(WOAPP_ACCESS.backup, p, stageKey, user.email, ctx);
  });
}

/**
 * payload: { kind: 'contractor' | 'task', name, asEmail }.
 * Contractor: anyone. Task: only Task Allocation approvers (and admins). Labour names are not added here:
 * they are created through Labour Entry (New Labour Creation).
 */
function woAppAddMaster(payload) {
  return woAppLocked_(function () {
    var user = woAppUser_(payload.asEmail);
    var tab = { contractor: WOAPP_SHEET.CONTRACTORS, task: WOAPP_SHEET.TASKS }[payload.kind];
    if (!tab) throw new Error('Names cannot be added to this master here.');
    var name = woAppMasterName_(payload.name);
    if (!name) throw new Error('Enter a name.');
    if (woAppPick_(woAppMaster_(tab), name)) throw new Error('"' + name + '" is already in the master.');
    woAppAppendMaster_(tab, [name], user.email);
    return woAppMaster_(tab);
  });
}

/** Fresh master lists (sheet edits and names added from the portal), so dropdowns always show every name. */
function woAppGetMasters() {
  return {
    contractors: woAppMaster_(WOAPP_SHEET.CONTRACTORS), tasks: woAppMaster_(WOAPP_SHEET.TASKS), labours: woAppMaster_(WOAPP_SHEET.LABOURS)
  };
}

/* ---------------- Config, access, people ---------------- */

function woAppContext_() {
  var people = {};
  woAppObjects_(WOAPP_SHEET.PEOPLE).forEach(function (p) {
    if (p['Name'] && p['Email']) people[String(p['Name']).trim().toLowerCase()] = String(p['Email']).trim().toLowerCase();
  });
  return { config: woAppObjects_(WOAPP_SHEET.CONFIG), access: woAppObjects_(WOAPP_SHEET.ACCESS), people: people };
}

function woAppList_(value) {
  return String(value || '').split(',').map(function (v) { return v.trim(); }).filter(String);
}

function woAppEmails_(value, people) {
  return woAppList_(value).map(function (v) {
    return v.indexOf('@') !== -1 ? v.toLowerCase() : (people[v.toLowerCase()] || '');
  }).filter(String);
}

/** Cancel Permission: names in the "cancelPermission" row of Stage Config (per project), or the Access Control tab. */
function woAppCanCancel_(project, email, ctx) {
  var canRows = ctx.config.filter(function (r) { return r['Stage Key'] === 'cancelPermission'; });
  if (canRows.some(function (r) { return woAppEmails_(r[project] || r['All Projects'], ctx.people).indexOf(email) !== -1; })) return true;
  return woAppHasAccess_(WOAPP_ACCESS.cancel, project, 'ALL', email, ctx);
}

/** type is optional: when given, a Backup Approver row only counts if its Type(s) lists that type (or ALL / blank). */
function woAppHasAccess_(accessType, project, stageKey, email, ctx, type) {
  var matches = function (cell, wanted) {
    var list = woAppList_(cell).map(function (v) { return v.toLowerCase(); });
    return list.indexOf('all') !== -1 || list.indexOf(String(wanted).toLowerCase()) !== -1;
  };
  return ctx.access.some(function (r) {
    return matches(r['Access Type(s)'], accessType) && matches(r['Project(s)'], project) &&
      (accessType !== WOAPP_ACCESS.backup || matches(r['Stage Key(s) (backup only)'] || 'ALL', stageKey)) &&
      (accessType !== WOAPP_ACCESS.backup || type === undefined || matches(r['Type(s) (backup only)'] || 'ALL', type)) &&
      woAppEmails_(r['Names / Emails (comma-separated)'], ctx.people).indexOf(email) !== -1;
  });
}

/**
 * Stage Config: one row per stage with Type(s) = ALL (the default / SITE flow), plus optional exception rows
 * for the same stage with specific Types. Lookup order for a WO of a given Project and Type:
 *   1. a row of this stage whose Type(s) lists the WO's type:  its Project cell, then its "All Projects" cell
 *   2. the default row (Type(s) ALL or blank):                  its Project cell, then its "All Projects" cell
 * An empty cell means "not set here, look further down the order".
 */
function woAppApprover_(stageKey, project, type, ctx) {
  var rows = ctx.config.filter(function (r) { return r['Stage Key'] === stageKey; });
  var isDefault = function (r) {
    var t = woAppList_(r['Type(s)']).map(function (v) { return v.toUpperCase(); });
    return !t.length || t.indexOf('ALL') !== -1;
  };
  var forType = rows.filter(function (r) {
    return !isDefault(r) && woAppList_(r['Type(s)']).map(function (v) { return v.toUpperCase(); }).indexOf(String(type).toUpperCase()) !== -1;
  });
  var chain = forType.concat(rows.filter(isDefault));
  for (var i = 0; i < chain.length; i++) {
    var v = String(chain[i][project] || chain[i]['All Projects'] || '').trim();
    if (v) return v;
  }
  return '';
}

/* ---------------- Tracker sheet ---------------- */

function woAppFields_() {
  var fields = WOAPP_BASE.map(function (f) { return { key: f[0], header: f[1] }; });
  WOAPP_STAGE_DEFS.forEach(function (s) {
    WOAPP_SUBCOLS.forEach(function (c) { fields.push({ key: s.key + '.' + c[0], header: s.name + ' - ' + c[1] }); });
    (s.extra || []).forEach(function (ex) { fields.push({ key: s.key + '.' + ex.key, header: ex.label }); });
  });
  return fields;
}

function woAppTracker_() {
  var sheet = woAppSheet_(WOAPP_SHEET.TRACKER);
  var values = sheet.getDataRange().getValues();
  var headers = values.shift();
  var col = {};
  headers.forEach(function (h, i) { col[h] = i; });
  return { sheet: sheet, headers: headers, col: col, rows: values };
}

function woAppRecord_(t, row) {
  var rec = {};
  woAppFields_().forEach(function (f) {
    var v = row[t.col[f.header]];
    rec[f.key] = v === undefined ? '' : v;
  });
  return rec;
}

/** Writes only the app's own columns. Extra columns added by hand in the sheet are preserved. */
function woAppSave_(t, rowNumber, rec, existingRow) {
  var row = existingRow ? existingRow.slice() : t.headers.map(function () { return ''; });
  woAppFields_().forEach(function (f) {
    if (t.col[f.header] === undefined) throw new Error('Column "' + f.header + '" is missing. Run WO_setup.');
    var v = rec[f.key] === undefined ? '' : rec[f.key];
    row[t.col[f.header]] = typeof v === 'string' ? woAppSafe_(v) : v;
  });
  t.sheet.getRange(rowNumber, 1, 1, row.length).setValues([row]);
}

function woAppFind_(woId) {
  var t = woAppTracker_();
  for (var i = 0; i < t.rows.length; i++) {
    var rec = woAppRecord_(t, t.rows[i]);
    if (String(rec.woId) === String(woId)) return { t: t, row: i + 2, raw: t.rows[i], rec: rec };
  }
  throw new Error('WO ID ' + woId + ' not found.');
}

/* ---------------- Stage rules ---------------- */

function woAppVerKey_(type) {
  return { SITE: 'siteVer', ACCOUNTS: 'acsVer', MARKETING: 'mmVer', SALES: 'mmVer', IT: 'itaVer', ADMIN: 'itaVer' }[type] || '';
}

function woAppApplicable_(rec, key) {
  if (key === 'approval2') return rec.type === 'SITE';
  if (/Ver$/.test(key) && key !== 'finalVer') return key === woAppVerKey_(rec.type);
  if (key === 'advance') return rec.advanceRequired === 'Yes';
  if (key === 'sentSite') return rec.type === 'SITE';
  if (key === 'sentCon') return rec.type !== 'SITE';
  return true;
}

function woAppDone_(rec, key) {
  var def = woAppStage_(key);
  return rec[key + '.status'] === def.done;
}

function woAppStage_(key) {
  var def = WOAPP_STAGE_DEFS.filter(function (s) { return s.key === key; })[0];
  if (!def) throw new Error('Unknown stage: ' + key);
  return def;
}

/** The earliest stage holding this one back, or null when it can be actioned now. */
function woAppBlockedBy_(rec, key) {
  if (key === 'task') {
    var first = rec.type === 'SITE' ? 'approval2' : 'approval';
    return woAppDone_(rec, first) ? null : first;
  }
  if (key === 'advance') return woAppDone_(rec, 'finalVer') ? null : 'finalVer';
  for (var i = 0; i < WOAPP_STAGE_DEFS.length; i++) {
    var k = WOAPP_STAGE_DEFS[i].key;
    if (k === key) return null;
    // Task Allocation blocks WBS and everything after it. Advance Payment never blocks later stages.
    if (k === 'advance' || !woAppApplicable_(rec, k)) continue;
    if (!woAppDone_(rec, k)) return k;
  }
  return null;
}

function woAppCanApprove_(rec, key, user, ctx) {
  if (user.isAdmin) return true;
  return woAppEmails_(rec[key + '.approver'], ctx.people).indexOf(user.email) !== -1 ||
    woAppHasAccess_(WOAPP_ACCESS.backup, rec.project, key, user.email, ctx, rec.type);
}

function woAppToRequest_(rec, user, ctx) {
  var fmt = function (v, pattern) {
    return v instanceof Date ? Utilities.formatDate(v, Session.getScriptTimeZone(), pattern || 'dd-MMM-yyyy hh:mm a') : v;
  };
  // The sheet stores a typed "10%" as 0.1, so show it as a percentage again.
  var pct = function (v) { return typeof v === 'number' && v <= 1 ? Math.round(v * 10000) / 100 + '%' : v; };
  var req = {};
  WOAPP_BASE.forEach(function (f) { req[f[0]] = rec[f[0]]; });
  req.advancePct = pct(req.advancePct);
  req.tds = pct(req.tds);
  req.validTill = fmt(req.validTill, 'dd-MMM-yyyy');
  req.entryTimestamp = fmt(req.entryTimestamp);
  req.cancelledAt = fmt(req.cancelledAt, 'dd-MMM-yyyy');
  req.entryDoneAt = fmt(req.entryDoneAt);
  req.entryDone = rec.entryDone === 'Yes';
  req.cancelled = rec.cancelled === 'Yes';
  req.canCancel = !req.cancelled && rec.status !== 'Done' &&
    (user.isAdmin || woAppCanCancel_(rec.project, user.email, ctx));
  req.stages = {};
  WOAPP_STAGE_DEFS.forEach(function (s) {
    if (!woAppApplicable_(rec, s.key)) return;
    var done = woAppDone_(rec, s.key);
    var blocked = done ? null : woAppBlockedBy_(rec, s.key);
    var mine = woAppCanApprove_(rec, s.key, user, ctx);
    var sd = {
      approver: rec[s.key + '.approver'], planned: fmt(rec[s.key + '.planned']), actual: fmt(rec[s.key + '.actual']),
      plannedMs: rec[s.key + '.planned'] instanceof Date ? rec[s.key + '.planned'].getTime() : 0,
      delay: rec[s.key + '.delay'], status: rec[s.key + '.status'] || 'Not Done', approvedBy: rec[s.key + '.approvedBy'],
      isMyStage: mine, canAct: !req.cancelled && !done && !blocked && mine,
      blockedBy: blocked ? woAppStage_(blocked).name : '', blockedByApprover: blocked ? rec[blocked + '.approver'] : ''
    };
    (s.extra || []).forEach(function (ex) { sd[ex.key] = rec[s.key + '.' + ex.key]; });
    req.stages[s.key] = sd;
  });
  return req;
}

/* ---------------- Planned dates ---------------- */

/** Company holidays (declared list). A planned date never lands on one of these; add new years here as 'YYYY-MM-DD'. */
var WOAPP_HOLIDAYS = ['2027-01-01', '2027-01-23', '2027-01-26', '2027-03-22', '2027-05-01', '2027-10-02', '2027-10-06', '2027-10-07', '2027-10-08', '2027-10-09', '2027-10-30', '2027-12-25'];

/** A Sunday or a company holiday moves to the next working day (consecutive off days keep moving).
 *  Later stages are calculated from the moved date, so they shift too. */
function woAppAddDays_(date, days) {
  var tz = Session.getScriptTimeZone();
  var d = new Date(date.getTime() + days * 86400000);
  while (Utilities.formatDate(d, tz, 'u') === '7' || WOAPP_HOLIDAYS.indexOf(Utilities.formatDate(d, tz, 'yyyy-MM-dd')) >= 0) {
    d = new Date(d.getTime() + 86400000);
  }
  return d;
}

/** Stages up to SB Check are planned at entry. The rest are planned when SB Check is done. */
function woAppPlanInitial_(rec, start) {
  var plan = function (key, date) { rec[key + '.planned'] = date; return date; };
  var last = plan('approval', woAppAddDays_(start, WOAPP_GAP.DEFAULT));
  var second = woAppAddDays_(last, WOAPP_GAP.DEFAULT);
  plan('task', second);
  if (rec.type === 'SITE') last = plan('approval2', second);
  last = plan('wbs', woAppAddDays_(last, WOAPP_GAP.DEFAULT));
  last = plan('highrise', woAppAddDays_(last, WOAPP_GAP.DEFAULT));
  var ver = woAppVerKey_(rec.type);
  if (ver) last = plan(ver, woAppAddDays_(last, WOAPP_GAP.DEFAULT));
  plan('sbCheck', woAppAddDays_(last, WOAPP_GAP.SB_CHECK));
}

function woAppPlanAfterSb_(rec, sbActual) {
  var fin = woAppAddDays_(sbActual, WOAPP_GAP.DEFAULT);
  rec['finalVer.planned'] = fin;
  if (rec.advanceRequired === 'Yes') rec['advance.planned'] = woAppAddDays_(fin, WOAPP_GAP.DEFAULT);
  var print = woAppAddDays_(fin, WOAPP_GAP.DEFAULT);
  rec['print.planned'] = print;
  var sent = woAppAddDays_(print, WOAPP_GAP.SENT);
  rec[(rec.type === 'SITE' ? 'sentSite' : 'sentCon') + '.planned'] = sent;
  var ret = woAppAddDays_(sent, rec.type === 'SITE' ? WOAPP_GAP.RETURN_SITE : WOAPP_GAP.RETURN_OTHER);
  rec['returned.planned'] = ret;
  rec['file.planned'] = woAppAddDays_(ret, WOAPP_GAP.DEFAULT);
}

/* ---------------- Actions ---------------- */

function woAppSubmitRequest(payload) {
  return woAppLocked_(function () {
    var user = woAppUser_(payload.asEmail);
    var ctx = woAppContext_();
    var rec = {};
    var keys = ['project', 'materialType', 'variety', 'type', 'contractor', 'pointOfUsage', 'advancePct',
      'leadTime', 'paymentTerms', 'validTill', 'tds', 'remarks'];
    keys.forEach(function (k) { rec[k] = String(payload[k] === undefined || payload[k] === null ? '' : payload[k]).trim(); });
    keys.forEach(function (k) {
      if (['advancePct', 'tds', 'remarks'].indexOf(k) === -1 && !rec[k]) throw new Error('Please fill all required fields (' + k + ').');
    });
    if (WOAPP_PROJECTS.indexOf(rec.project) === -1 || WOAPP_TYPES.indexOf(rec.type) === -1) throw new Error('Invalid Project or Type.');
    if (!user.isAdmin && !woAppHasAccess_(WOAPP_ACCESS.newEntry, rec.project, 'ALL', user.email, ctx)) {
      throw new Error('You do not have New Entry Permission for ' + rec.project + '.');
    }
    rec.contractor = woAppPick_(woAppMaster_(WOAPP_SHEET.CONTRACTORS), rec.contractor);
    if (!rec.contractor) throw new Error('Contractor not found in the Contractor Master. Please pick a name from the list.');
    rec.taskName = '';  // filled later by Task Entry (Task Allocation Stage)
    if (!/^\d+$/.test(rec.leadTime)) throw new Error('Lead Time must contain digits only.');
    var pct = Number(rec.advancePct || 0);
    if (isNaN(pct) || pct < 0 || pct > 100) throw new Error('Advance Percentage must be between 0 and 100.');
    rec.advancePct = pct + '%';
    rec.advanceRequired = pct > 0 ? 'Yes' : 'No';

    var t = woAppTracker_();
    var now = new Date();
    var me = Object.keys(ctx.people).filter(function (n) { return ctx.people[n] === user.email; })[0];
    var srCol = t.col['Sr No'];
    rec.srNo = t.rows.reduce(function (m, r) { return Math.max(m, Number(r[srCol]) || 0); }, 0) + 1;
    rec.woId = woAppNextId_('NEXT_WO_ID', 1);
    rec.userEmail = user.email;
    rec.raisedBy = me ? me.replace(/\b\w/g, function (c) { return c.toUpperCase(); }) : user.email;
    rec.entryTimestamp = now;
    rec.amount = 0;
    rec.status = 'Not Done';
    rec.cancelled = 'No';
    WOAPP_STAGE_DEFS.forEach(function (s) {
      if (!woAppApplicable_(rec, s.key)) return;
      rec[s.key + '.status'] = 'Not Done';
      rec[s.key + '.approver'] = woAppApprover_(s.key, rec.project, rec.type, ctx);
    });
    woAppPlanInitial_(rec, now);
    woAppSave_(t, t.rows.length + 2, rec);
    return { woId: rec.woId };
  });
}

function woAppActOnStage_(woId, stageKey, extraFields, user) {
  var ctx = woAppContext_();
  var found = woAppFind_(woId);
  var rec = found.rec;
  var def = woAppStage_(stageKey);
  if (rec.cancelled === 'Yes') throw new Error('This WO has been cancelled.');
  if (rec.entryDone !== 'Yes') throw new Error('WO Entry is not marked Done yet. Mark the entry as done on the Labour Entry page first.');
  if (!woAppApplicable_(rec, stageKey)) throw new Error('This stage does not apply to this WO.');
  if (woAppDone_(rec, stageKey)) throw new Error('This stage is already marked ' + def.done + '.');
  var blocked = woAppBlockedBy_(rec, stageKey);
  if (blocked) throw new Error('Complete "' + woAppStage_(blocked).name + '" first.');
  if (!woAppCanApprove_(rec, stageKey, user, ctx)) {
    throw new Error('You are not the assigned approver for "' + def.name + '".');
  }
  (def.extra || []).forEach(function (ex) {
    var v = String((extraFields || {})[ex.key] || '').trim();
    if (!v) throw new Error(ex.label + ' is required.');
    rec[stageKey + '.' + ex.key] = v;
  });
  if (stageKey === 'highrise' && !woAppLabourRows_(woId).length) throw new Error('Add labour entries before this stage.');
  // Task Allocation is entered only here: ONE task for the whole WO (the same for every labour line).
  // It is recorded in the Task Name column of WO Request Entry and copied to every labour line of this WO.
  // Task Allocation: every labour line gets its own task (they can differ). extraFields.allocations = { '<SR No.>': 'Task' }.
  // extraFields.taskName (one task for all lines) is also accepted. WO Request Entry's Task Name lists the distinct tasks, comma separated.
  var allocation = null;
  if (stageKey === 'task') {
    var lines = woAppLabourRows_(woId);
    if (!lines.length) throw new Error('Add labour entries before Task Allocation.');
    var tasks = woAppMaster_(WOAPP_SHEET.TASKS), given = (extraFields || {}).allocations || {}, one = (extraFields || {}).taskName;
    allocation = {};
    var distinct = [];
    lines.forEach(function (l) {
      var sr = String(l['SR No.']);
      // The task chosen at Labour Entry is the default; the approver may change it here.
      var wanted = given[sr] !== undefined && String(given[sr]).trim() !== '' ? given[sr] : (one || l['Task Allocation']);
      var name = woAppPick_(tasks, wanted);
      if (!name) throw new Error('Labour line ' + sr + ' (' + (l['Final Labour Name'] || l['Labour']) + '): pick a Task Name from the Task Master.');
      allocation[sr] = name;
      if (distinct.indexOf(name) === -1) distinct.push(name);
    });
    rec.taskName = distinct.join(', ');
  }

  var now = new Date();
  rec[stageKey + '.status'] = def.done;
  rec[stageKey + '.actual'] = now;
  rec[stageKey + '.approvedBy'] = user.email;
  var planned = rec[stageKey + '.planned'];
  if (planned instanceof Date) {
    var day = function (d) { var x = new Date(d.getTime()); x.setHours(0, 0, 0, 0); return x; };
    rec[stageKey + '.delay'] = Math.round((day(planned) - day(now)) / 86400000);
  }
  if (stageKey === 'sbCheck') woAppPlanAfterSb_(rec, now);
  if (WOAPP_STAGE_DEFS.every(function (s) { return !woAppApplicable_(rec, s.key) || woAppDone_(rec, s.key); })) {
    rec.status = 'Done';
  }
  if (allocation) woAppWriteTask_(rec.woId, allocation);
  woAppSave_(found.t, found.row, rec, found.raw);
}

function woAppWriteTask_(woId, allocation) {
  var sheet = woAppSheet_(WOAPP_SHEET.LABOUR);
  var values = sheet.getDataRange().getValues();
  var col = values[0].indexOf('Task Allocation') + 1;
  if (!col) throw new Error('Column "Task Allocation" is missing in Labour Entry.');
  for (var i = 1; i < values.length; i++) {
    if (String(values[i][2]) !== String(woId)) continue;
    var name = allocation[String(values[i][1])];
    if (name) sheet.getRange(i + 1, col).setValue(woAppSafe_(name));
  }
}

/** payload: { items: [{ woId, stageKey }], extraFields, asEmail } - used for single and bulk approval. */
function woAppActOnStages(payload) {
  var items = (payload && payload.items) || [];
  if (!items.length) throw new Error('No requests selected.');
  if (items.length > 50) throw new Error('Select 50 or fewer requests at a time.');
  return woAppLocked_(function () {
    var user = woAppUser_(payload.asEmail);
    var results = items.map(function (item) {
      try {
        woAppActOnStage_(item.woId, item.stageKey, item.extraFields || payload.extraFields, user);
        SpreadsheetApp.flush();
        return { woId: item.woId, success: true };
      } catch (err) {
        return { woId: item.woId, success: false, error: err.message };
      }
    });
    return { results: results };
  });
}

function woAppCancelRequest(payload) {
  return woAppLocked_(function () {
    var user = woAppUser_(payload.asEmail);
    var ctx = woAppContext_();
    var reason = String(payload.reason || '').trim();
    if (!reason) throw new Error('Cancel Reason is required.');
    var found = woAppFind_(payload.woId);
    var rec = found.rec;
    if (rec.cancelled === 'Yes') throw new Error('This WO has already been cancelled.');
    if (rec.status === 'Done') throw new Error('A completed WO cannot be cancelled.');
    if (!user.isAdmin && !woAppCanCancel_(rec.project, user.email, ctx)) {
      throw new Error('Only an admin or a user with Cancel Permission can cancel this WO.');
    }
    var date = payload.cancelDate ? new Date(payload.cancelDate + 'T12:00:00') : new Date();
    rec.cancelled = 'Yes';
    rec.cancelledBy = user.email;
    rec.cancelledAt = isNaN(date.getTime()) ? new Date() : date;
    rec.cancelReason = reason;
    woAppSave_(found.t, found.row, rec, found.raw);
    return true;
  });
}

/* ---------------- Labour entry ---------------- */

function woAppLabourRows_(woId) {
  return woAppObjects_(WOAPP_SHEET.LABOUR).filter(function (r) { return String(r['WO ID No.']) === String(woId); });
}

/** Labour lines of several WOs at once (for the Task Allocation template and upload). payload: { woIds: [...] } -> { '<woId>': [lines] } */
function woAppGetLabourMany(payload) {
  var ids = {};
  (payload.woIds || []).slice(0, 3000).forEach(function (id) { ids[String(id)] = []; });
  woAppObjects_(WOAPP_SHEET.LABOUR).forEach(function (r) {
    var w = String(r['WO ID No.']);
    if (!ids[w]) return;
    ids[w].push({ id: String(r['SR No.']), labour: r['Final Labour Name'] || r['Labour'], uom: r['UOM'], qty: r['Qty'], rate: r['Proposed Rate'], taskAllocation: r['Task Allocation'] });
  });
  return ids;
}

function woAppGetLabour(woId) {
  return woAppLabourRows_(woId).map(function (r) {
    return { id: String(r['SR No.']), labourId: r['ID'], labour: r['Final Labour Name'] || r['Labour'], uom: r['UOM'], qty: r['Qty'], rate: r['Proposed Rate'],
      base: r['Base Amount'], gst: Math.round(Number(r['GST']) * 10000) / 100, tax: r['Tax Amount'],
      total: r['Total Amount'],
      newLabour: r['New Labour Creation'] !== undefined ? r['New Labour Creation'] : r['Remarks OR New Labour Creation'],
      taskAllocation: r['Task Allocation'], finalName: r['Final Labour Name'] };
  });
}

/** Labour can be changed by the requester or New Entry users until Highrise is done. Admins: any time. */
function woAppCheckLabour_(user, rec, ctx) {
  if (rec.cancelled === 'Yes') throw new Error('This WO has been cancelled.');
  if (rec.entryDone === 'Yes') throw new Error('WO Entry is marked Done. No more labour can be added or removed for this WO.');
  if (user.isAdmin) return;
  if (rec.userEmail !== user.email && !woAppHasAccess_(WOAPP_ACCESS.newEntry, rec.project, 'ALL', user.email, ctx)) {
    throw new Error('You do not have New Entry Permission for ' + rec.project + '.');
  }
  if (woAppDone_(rec, 'task') || woAppDone_(rec, 'highrise')) throw new Error('Task Allocation or WO preparation is already done. Only an admin can change labour.');
}

function woAppAddLabour(payload) {
  return woAppLocked_(function () {
    var user = woAppUser_(payload.asEmail);
    var found = woAppFind_(payload.woId);
    woAppCheckLabour_(user, found.rec, woAppContext_());
    var lines = payload.lines || [];
    if (!lines.length) throw new Error('No labour lines to save.');
    var sheet = woAppSheet_(WOAPP_SHEET.LABOUR);
    var values = sheet.getDataRange().getValues();
    var lastSr = values.slice(1).reduce(function (m, r) { return Math.max(m, Number(r[1]) || 0); }, 0);
    var now = new Date();
    // Labour comes from the Labour Master. If the name is not there, the user types it in "New Labour Creation"
    // and it is added to the Labour Master so everyone can pick it next time.
    var labourList = woAppMaster_(WOAPP_SHEET.LABOURS), taskList = woAppMaster_(WOAPP_SHEET.TASKS), newNames = [];
    lines = lines.map(function (l, i) {
      var sel = String(l.labour || '').trim(), typed = String(l.newLabour || '').trim(), uom = woAppPick_(WOAPP_UOMS, l.uom);
      if (!uom || !(Number(l.qty) > 0) || !(Number(l.rate) >= 0) || !(Number(l.gst || 0) >= 0)) {
        throw new Error('Line ' + (i + 1) + ': Labour, UOM, Qty and Rate are required (UOM must be from the list).');
      }
      // The task is chosen here, at Labour Entry. The Task Allocation stage only re-verifies it (and may change it).
      var task = woAppPick_(taskList, l.task);
      if (!task) throw new Error('Line ' + (i + 1) + ': pick a Task from the Task Master (use Add Task in the Task Master page if it is new).');
      var finalName;
      if (sel) {
        finalName = woAppPick_(labourList, sel);
        if (!finalName) throw new Error('Line ' + (i + 1) + ': "' + sel + '" is not in the Labour Master. Leave Labour empty and type the new name in New Labour Creation.');
        sel = finalName;
      } else {
        if (!typed) throw new Error('Line ' + (i + 1) + ': pick a Labour, or type a new name in New Labour Creation.');
        finalName = woAppPick_(labourList, typed) || typed;
        if (!woAppPick_(labourList, finalName)) { labourList.push(finalName); newNames.push(finalName); }
      }
      return { labour: sel, uom: uom, qty: l.qty, rate: l.rate, gst: l.gst, newLabour: typed, task: task, finalName: finalName };
    });
    // One Labour ID per WO, given with its first labour line and shared by every line of that WO (1,1,1...). It never changes.
    var labourId = Number(found.rec.labourId) || 0;
    if (!labourId) {
      var mine = values.slice(1).filter(function (r) { return String(r[2]) === String(found.rec.woId); })[0];
      labourId = mine ? Number(mine[0]) : woAppNextId_('NEXT_LABOUR_ID', 1);
      found.rec.labourId = labourId;
    }
    // Each value goes under its own column header, so the order of the sheet's columns does not matter.
    var header = values[0].map(function (h) { return String(h).trim(); });
    var rows = lines.map(function (l, i) {
      var qty = Number(l.qty), rate = Number(l.rate), gst = Number(l.gst || 0) / 100;
      var base = woAppMoney_(qty * rate), tax = woAppMoney_(base * gst);
      var byHeader = {
        'ID': labourId, 'SR No.': lastSr + i + 1, 'WO ID No.': found.rec.woId, 'Labour': woAppSafe_(l.labour), 'UOM': woAppSafe_(l.uom),
        'Qty': qty, 'New Labour Creation': woAppSafe_(l.newLabour), 'Proposed Rate': rate, 'Base Amount': base,
        'GST': gst, 'Tax Amount': tax, 'Total Amount': woAppMoney_(base + tax), 'Task Allocation': woAppSafe_(l.task),
        'Final Labour Name': woAppSafe_(l.finalName), 'Entered By': user.email, 'Entry Date': now
      };
      return header.map(function (h) { return byHeader.hasOwnProperty(h) ? byHeader[h] : ''; });
    });
    sheet.getRange(values.length + 1, 1, rows.length, rows[0].length).setValues(rows);
    woAppAppendMaster_(WOAPP_SHEET.LABOURS, newNames, user.email);
    woAppUpdateAmount_(found);
    return woAppGetLabour(payload.woId);
  });
}

/** WO Entry Done: locks the labour list of this WO for everyone. It cannot be undone from the app. */
function woAppMarkEntryDone(payload) {
  return woAppLocked_(function () {
    var user = woAppUser_(payload.asEmail);
    var found = woAppFind_(payload.woId);
    woAppCheckLabour_(user, found.rec, woAppContext_());
    if (!woAppGetLabour(payload.woId).length) throw new Error('Add at least one labour line before marking the WO Entry as Done.');
    found.rec.entryDone = 'Yes';
    found.rec.entryDoneBy = user.email;
    found.rec.entryDoneAt = new Date();
    woAppSave_(found.t, found.row, found.rec, found.raw);
    return true;
  });
}

function woAppDeleteLabour(payload) {
  return woAppLocked_(function () {
    var user = woAppUser_(payload.asEmail);
    var found = woAppFind_(payload.woId);
    woAppCheckLabour_(user, found.rec, woAppContext_());
    var sheet = woAppSheet_(WOAPP_SHEET.LABOUR);
    var values = sheet.getDataRange().getValues();
    for (var i = 1; i < values.length; i++) {
      if (String(values[i][1]) === String(payload.lineId) && String(values[i][2]) === String(payload.woId)) {
        sheet.deleteRow(i + 1);
        woAppUpdateAmount_(found);
        return woAppGetLabour(payload.woId);
      }
    }
    throw new Error('Labour line not found.');
  });
}

function woAppUpdateAmount_(found) {
  SpreadsheetApp.flush();
  found.rec.amount = woAppMoney_(woAppLabourRows_(found.rec.woId).reduce(function (s, r) { return s + Number(r['Total Amount'] || 0); }, 0));
  woAppSave_(found.t, found.row, found.rec, found.raw);
}

/* ---------------- Helpers ---------------- */

/** Reserves "count" numbers and returns the first one. Numbers are never reused. */
function woAppNextId_(key, count) {
  var sheet = woAppSheet_(WOAPP_SHEET.SETTINGS);
  var values = sheet.getDataRange().getValues();
  for (var i = 1; i < values.length; i++) {
    if (values[i][0] === key) {
      var id = Number(values[i][1]);
      sheet.getRange(i + 1, 2).setValue(id + count);
      return id;
    }
  }
  throw new Error(key + ' is missing in the Settings tab.');
}

function woAppObjects_(name) {
  var values = woAppSheet_(name).getDataRange().getValues();
  var head = values.shift();
  return values.map(function (row) {
    var o = {};
    head.forEach(function (h, i) { o[h] = row[i]; });
    return o;
  });
}

function woAppSheet_(name) {
  var sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(name);
  if (!sheet) throw new Error('Tab "' + name + '" not found. Run WO_setup first.');
  return sheet;
}

// Stops typed text from being run as a sheet formula.
function woAppSafe_(v) {
  var s = String(v === undefined || v === null ? '' : v).trim();
  return /^[=+\-@]/.test(s) && isNaN(Number(s)) ? "'" + s : s;
}

function woAppMoney_(n) { return Math.round(n * 100) / 100; }

function woAppLocked_(fn) {
  var lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    var result = fn();
    SpreadsheetApp.flush();
    return result;
  } finally {
    lock.releaseLock();
  }
}
