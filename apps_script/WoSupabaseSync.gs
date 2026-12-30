/**
 * WoSupabaseSync.gs - live Google Sheet <-> Supabase sync for the WO Approval Tracker.
 *
 * Add this file to the SAME Apps Script project as Code.gs / Setup.gs (it re-uses woAppFields_(),
 * WOAPP_SHEET, WOAPP_LABOUR_HEADERS ...). Run schema.sql and schema_sync.sql in Supabase first.
 * The project's time zone must be Asia/Kolkata (Project Settings > Time zone).
 *
 *   Web app (Vercel)   -> Supabase      immediately (the hosted app writes to Supabase)
 *   Supabase -> Sheet  : a Database Webhook pings doPost() right after every change, plus a 1-minute
 *                        safety trigger. Changed WOs are written into "WO Request Entry" (matched by WO ID),
 *                        their labour lines into "Labour Entry" (matched by SR No.), and names added in the
 *                        app into "Master Additions".
 *   Sheet -> Supabase  : masters (People, Contractor/Task/Labour Master, Stage Config, Access Control) are
 *                        pushed by a trigger (within about a minute of an edit, and hourly for IMPORTRANGE
 *                        tabs). Backend edits of a WO row (planned dates, approvers ...) are pushed from the
 *                        "WO Sync" menu: "Push edited rows".
 *
 * Safety rules
 *   - Only the app's own columns (the headers of woAppFields_) are ever written. Your own extra columns are never touched.
 *   - Cells that contain a formula are never overwritten.
 *   - "Push edited rows" sends ONLY the cells you changed since the last sync (SYNC_STATE tab keeps what was
 *     last in sync), so it can never overwrite newer data from the web app with an old sheet value.
 *
 * Setup (once): WoSync_setup()  - then see README step 6.
 */

var WoSync_TRACKER = 'WO Request Entry';
var WoSync_LABOUR = 'Labour Entry';
var WoSync_LOG_TAB = 'SYNC_LOG';
var WoSync_STATE_TAB = 'SYNC_STATE';
var WoSync_LOG_MAX_ROWS = 1000;
var WoSync_MASTER_TABS = { contractor: 'Contractor Master', task: 'Task Master', labour: 'Labour Master' };
var WoSync_PULL_PAGE = 100;

// Request columns that may be edited in the sheet and pushed back. Everything else is owned by the app.
var WoSync_PUSH_REQUEST_KEYS = ['project', 'materialType', 'variety', 'contractor', 'pointOfUsage', 'leadTime',
  'taskName', 'paymentTerms', 'validTill', 'tds', 'remarks', 'raisedBy', 'cancelled', 'cancelledBy', 'cancelledAt',
  'cancelReason', 'entryDone', 'entryDoneBy', 'entryDoneAt'];
var WoSync_STAGE_FIELDS = ['approver', 'planned', 'actual', 'delay', 'status', 'approvedBy'];
var WoSync_DATETIME_KEYS = { entryDoneAt: 1, cancelledAt: 1, entryTimestamp: 1 };
var WoSync_NUMBER_KEYS = { srNo: 1, woId: 1, labourId: 1, amount: 1 };
var WoSync_PERCENT_KEYS = { tds: 1, advancePct: 1 };

// Labour Entry: flat key (Supabase) -> sheet header
var WoSync_LABOUR_MAP = {
  labourId: 'ID', srNo: 'SR No.', woId: 'WO ID No.', labour: 'Labour', uom: 'UOM', qty: 'Qty',
  newLabour: 'New Labour Creation', remarks: 'Remarks', rate: 'Proposed Rate', base: 'Base Amount', gst: 'GST',
  tax: 'Tax Amount', total: 'Total Amount', taskAllocation: 'Task Allocation', finalName: 'Final Labour Name',
  enteredBy: 'Entered By', entryDate: 'Entry Date'
};

// ---------------------------------------------------------------------------
// Supabase access
// ---------------------------------------------------------------------------

function WoSync_prop_(name) {
  var v = PropertiesService.getScriptProperties().getProperty(name);
  if (!v) throw new Error('Script property ' + name + ' is not set (Project Settings > Script properties).');
  return v;
}

/** Calls a Supabase function (PostgREST /rpc). Throws on any HTTP error. */
function WoSync_rpc_(fn, args) {
  var base = WoSync_prop_('SUPABASE_URL').replace(/\/+$/, '');
  var key = WoSync_prop_('SUPABASE_SERVICE_KEY');
  var res = UrlFetchApp.fetch(base + '/rest/v1/rpc/' + fn, {
    method: 'post', contentType: 'application/json', muteHttpExceptions: true,
    headers: { apikey: key, Authorization: 'Bearer ' + key },
    payload: JSON.stringify(args || {})
  });
  var code = res.getResponseCode(), text = res.getContentText();
  if (code < 200 || code >= 300) throw new Error('Supabase ' + fn + ' failed (' + code + '): ' + text.substring(0, 300));
  return text ? JSON.parse(text) : null;
}

function WoSync_log_(level, message) {
  try {
    var ss = SpreadsheetApp.getActiveSpreadsheet();
    var sh = ss.getSheetByName(WoSync_LOG_TAB);
    if (!sh) {
      sh = ss.insertSheet(WoSync_LOG_TAB);
      sh.getRange(1, 1, 1, 3).setValues([['Time', 'Level', 'Message']]).setFontWeight('bold');
      sh.setFrozenRows(1);
    }
    sh.appendRow([new Date(), level, String(message).substring(0, 2000)]);
    var extra = sh.getLastRow() - WoSync_LOG_MAX_ROWS;
    if (extra > 50) sh.deleteRows(2, extra);
  } catch (e) { /* logging must never break a sync */ }
}

function WoSync_lock_(fn) {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(25000)) throw new Error('Another sync is running. Try again in a minute.');
  try { return fn(); } finally { lock.releaseLock(); }
}

// ---------------------------------------------------------------------------
// Cell <-> text conversion
// ---------------------------------------------------------------------------

function WoSync_pad_(n) { return (n < 10 ? '0' : '') + n; }

function WoSync_fmtDate_(d, withTime) {
  return Utilities.formatDate(d, Session.getScriptTimeZone(), withTime ? 'yyyy-MM-dd HH:mm:ss' : 'yyyy-MM-dd');
}

function WoSync_isDateKey_(key) { return key === 'validTill' || /\.(planned|actual)$/.test(key) || WoSync_DATETIME_KEYS[key] === 1; }

/** A sheet cell as the plain text Supabase understands. */
function WoSync_cellStr_(key, v) {
  if (v === null || v === undefined || v === '') return '';
  if (v instanceof Date) return WoSync_fmtDate_(v, key !== 'validTill');
  if (WoSync_PERCENT_KEYS[key] === 1 && typeof v === 'number' && v <= 1) return (Math.round(v * 10000) / 100) + '%';
  return String(v).trim();
}

/** Supabase text as a value for a sheet cell. */
function WoSync_toCell_(key, v) {
  if (v === null || v === undefined || v === '') return '';
  if (WoSync_isDateKey_(key)) {
    var m = String(v).match(/^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2}):(\d{2}))?/);
    return m ? new Date(+m[1], +m[2] - 1, +m[3], +(m[4] || 0), +(m[5] || 0), +(m[6] || 0)) : String(v);
  }
  if (/\.delay$/.test(key) || WoSync_NUMBER_KEYS[key] === 1) {
    var n = Number(v);
    return isNaN(n) ? String(v) : n;
  }
  return WoSync_safe_(v);
}

// Stops typed text from being run as a sheet formula.
function WoSync_safe_(v) {
  var s = String(v === undefined || v === null ? '' : v).trim();
  return /^[=+\-@]/.test(s) && isNaN(Number(s)) ? "'" + s : s;
}

/** Same value for the "is it different from the last sync" check, whatever type the cell has. */
function WoSync_same_(a, b) {
  if (a instanceof Date) a = a.getTime();
  if (b instanceof Date) b = b.getTime();
  return String(a === null || a === undefined ? '' : a) === String(b === null || b === undefined ? '' : b);
}

// ---------------------------------------------------------------------------
// Sheet layout helpers
// ---------------------------------------------------------------------------

/** { sheet, headers, data (values), formulas, col: {header: index}, byKey: {key: index} } for the tracker. */
function WoSync_readTracker_() {
  var sheet = woAppSheet_(WoSync_TRACKER);
  var lastRow = Math.max(sheet.getLastRow(), 1), lastCol = sheet.getLastColumn();
  var range = sheet.getRange(1, 1, lastRow, lastCol);
  var values = range.getValues(), formulas = range.getFormulas();
  var headers = values.shift().map(function (h) { return String(h).trim(); });
  formulas.shift();
  var col = {};
  headers.forEach(function (h, i) { if (h && col[h] === undefined) col[h] = i; });
  var byKey = {}, keys = [];
  woAppFields_().forEach(function (f) {
    if (col[f.header] !== undefined) { byKey[f.key] = col[f.header]; keys.push(f.key); }
  });
  if (byKey.woId === undefined) throw new Error('The "WO ID No." column is missing in ' + WoSync_TRACKER + '. Run WO_setup.');
  return { sheet: sheet, headers: headers, data: values, formulas: formulas, col: col, byKey: byKey, keys: keys };
}

function WoSync_pushKeys_(t) {
  var keys = WoSync_PUSH_REQUEST_KEYS.slice();
  WOAPP_STAGE_DEFS.forEach(function (s) {
    WoSync_STAGE_FIELDS.forEach(function (f) { keys.push(s.key + '.' + f); });
    (s.extra || []).forEach(function (ex) { keys.push(s.key + '.' + ex.key); });
  });
  return keys.filter(function (k) { return t.byKey[k] !== undefined; });
}

// ---- SYNC_STATE: what each WO row looked like when it was last in sync (one JSON per WO) ----

function WoSync_stateSheet_() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sh = ss.getSheetByName(WoSync_STATE_TAB);
  if (!sh) {
    sh = ss.insertSheet(WoSync_STATE_TAB);
    sh.getRange(1, 1, 1, 2).setValues([['WO ID', 'Last synced values (JSON) - do not edit']]).setFontWeight('bold');
    sh.hideSheet();
  }
  return sh;
}

function WoSync_loadState_() {
  var sh = WoSync_stateSheet_(), state = {}, rowOf = {};
  if (sh.getLastRow() >= 2) {
    sh.getRange(2, 1, sh.getLastRow() - 1, 2).getValues().forEach(function (r, i) {
      if (r[0] === '') return;
      try { state[String(r[0])] = JSON.parse(r[1]); } catch (e) { state[String(r[0])] = {}; }
      rowOf[String(r[0])] = i + 2;
    });
  }
  return { sheet: sh, state: state, rowOf: rowOf };
}

function WoSync_saveState_(st, changed) {
  var sh = st.sheet, add = [];
  Object.keys(changed).forEach(function (wo) {
    var json = JSON.stringify(changed[wo]);
    if (st.rowOf[wo]) sh.getRange(st.rowOf[wo], 1, 1, 2).setValues([[Number(wo), json]]);
    else add.push([Number(wo), json]);
    st.state[wo] = changed[wo];
  });
  if (add.length) {
    var start = sh.getLastRow() + 1;
    sh.getRange(start, 1, add.length, 2).setValues(add);
    add.forEach(function (r, i) { st.rowOf[String(r[0])] = start + i; });
  }
}

function WoSync_snapshot_(t, row, keys) {
  var snap = {};
  keys.forEach(function (k) { snap[k] = WoSync_cellStr_(k, row[t.byKey[k]]); });
  return snap;
}

// ---------------------------------------------------------------------------
// Supabase -> Sheet
// ---------------------------------------------------------------------------

/** Menu / trigger entry points */
function WoSync_pullNow() { WoSync_runPull_(false); }
function WoSync_pullAllNow() { WoSync_runPull_(true); SpreadsheetApp.getActive().toast('Pulled everything from Supabase.', 'WO Sync', 5); }
function WoSync_pullTrigger() { try { WoSync_runPull_(false); } catch (e) { WoSync_log_('ERROR', 'pull: ' + e.message); } }

function WoSync_runPull_(forceFull) {
  return WoSync_lock_(function () {
    try {
      WoSync_flushMastersIfDirty_();
      return WoSync_pull_(forceFull);
    } catch (e) {
      WoSync_log_('ERROR', 'pull: ' + e.message);
      throw e;
    }
  });
}

function WoSync_pull_(forceFull) {
  var props = PropertiesService.getScriptProperties();
  var since = forceFull ? '' : (props.getProperty('WO_SYNC_SINCE') || '');
  var after = 0, firstNow = '', total = { requests: 0, labourLines: 0, masters: 0 };
  for (var page = 0; page < 200; page++) {
    var res = WoSync_rpc_('wo_changes_since', { p_since: since || null, p_after: after, p_limit: WoSync_PULL_PAGE });
    if (!firstNow) firstNow = res.now;
    if (res.requests.length) {
      var t = WoSync_applyRequests_(res.requests);
      total.requests += res.requests.length;
      total.labourLines += WoSync_applyLabour_(res.requests, res.labour);
    }
    total.masters += WoSync_applyMasters_(res.masters || []);
    if (since || !res.more) break;
    after = res.last_wo;
  }
  props.setProperty('WO_SYNC_SINCE', firstNow);
  if (total.requests || total.masters) WoSync_log_('INFO', 'pull: ' + total.requests + ' WO(s), ' + total.labourLines + ' labour line(s), ' + total.masters + ' master name(s)');
  return total;
}

/** Writes changed WOs into the tracker tab (matched by WO ID). New WOs are appended. */
function WoSync_applyRequests_(requests) {
  var t = WoSync_readTracker_();
  var woCol = t.byKey.woId, rowOf = {};
  t.data.forEach(function (r, i) { if (r[woCol] !== '') rowOf[String(r[woCol])] = i; });
  var pk = WoSync_pushKeys_(t);
  var st = WoSync_loadState_(), newState = {};
  var changedRows = {}, appended = [];

  requests.forEach(function (flat) {
    var idx = rowOf[String(flat.woId)], row, isNew = false;
    if (idx === undefined) {
      row = t.headers.map(function () { return ''; });
      isNew = true;
    } else {
      row = t.data[idx];
    }
    var changed = isNew;
    Object.keys(flat).forEach(function (key) {
      var ci = t.byKey[key];
      if (ci === undefined) return;                                  // not a column of this sheet
      if (!isNew && t.formulas[idx][ci]) return;                     // never overwrite a formula
      var val = WoSync_toCell_(key, flat[key]);
      if (!WoSync_same_(row[ci], val)) { row[ci] = val; changed = true; }
    });
    if (isNew) { appended.push(row); rowOf[String(flat.woId)] = t.data.length + appended.length - 1; }
    else if (changed) changedRows[idx] = true;
    newState[String(flat.woId)] = WoSync_snapshot_(t, row, pk);
  });

  var idxs = Object.keys(changedRows).map(Number).sort(function (a, b) { return a - b; });
  if (idxs.length > 30) {
    // many rows changed: one write of the whole body (formulas are kept as formulas)
    var body = t.data.map(function (r, i) { return r.map(function (v, c) { return t.formulas[i][c] || v; }); });
    t.sheet.getRange(2, 1, body.length, t.headers.length).setValues(body);
  } else {
    idxs.forEach(function (i) {
      var out = t.data[i].map(function (v, c) { return t.formulas[i][c] || v; });
      t.sheet.getRange(i + 2, 1, 1, t.headers.length).setValues([out]);
    });
  }
  if (appended.length) {
    t.sheet.getRange(t.data.length + 2, 1, appended.length, t.headers.length).setValues(appended);
  }
  WoSync_saveState_(st, newState);
  return { updated: idxs.length, added: appended.length };
}

/** Labour lines of the given WOs: update, append, and remove lines that no longer exist in Supabase. */
function WoSync_applyLabour_(requests, labourByWo) {
  var sheet = woAppSheet_(WoSync_LABOUR);
  var lastRow = Math.max(sheet.getLastRow(), 1), lastCol = sheet.getLastColumn();
  var range = sheet.getRange(1, 1, lastRow, lastCol);
  var values = range.getValues(), formulas = range.getFormulas();
  var headers = values.shift().map(function (h) { return String(h).trim(); });
  formulas.shift();
  var col = {};
  headers.forEach(function (h, i) { if (h && col[h] === undefined) col[h] = i; });
  var keyCol = {};
  Object.keys(WoSync_LABOUR_MAP).forEach(function (k) { if (col[WoSync_LABOUR_MAP[k]] !== undefined) keyCol[k] = col[WoSync_LABOUR_MAP[k]]; });
  if (keyCol.srNo === undefined || keyCol.woId === undefined) throw new Error('"SR No." / "WO ID No." columns are missing in ' + WoSync_LABOUR);

  var wanted = {};                       // woId -> { srNo: line }
  requests.forEach(function (r) {
    var w = String(r.woId);
    wanted[w] = {};
    (labourByWo[w] || []).forEach(function (l) { wanted[w][String(l.srNo)] = l; });
  });

  var toDelete = [], appended = [], touched = 0, rowBySr = {};
  values.forEach(function (r, i) {
    var w = String(r[keyCol.woId]);
    if (!wanted[w]) return;                                           // a WO that did not change
    var sr = String(r[keyCol.srNo]);
    var line = wanted[w][sr];
    if (!line) { toDelete.push(i + 2); return; }                      // deleted in the app
    rowBySr[sr] = true;
    var changed = false, out = r.slice();
    Object.keys(keyCol).forEach(function (k) {
      if (formulas[i][keyCol[k]]) return;
      var val = k === 'entryDate' ? WoSync_toCell_('entryDoneAt', line[k]) : WoSync_labourCell_(k, line[k]);
      if (!WoSync_same_(out[keyCol[k]], val)) { out[keyCol[k]] = val; changed = true; }
    });
    if (changed) {
      sheet.getRange(i + 2, 1, 1, headers.length).setValues([out.map(function (v, c) { return formulas[i][c] || v; })]);
      touched++;
    }
  });
  Object.keys(wanted).forEach(function (w) {
    Object.keys(wanted[w]).forEach(function (sr) {
      if (rowBySr[sr]) return;
      var line = wanted[w][sr], out = headers.map(function () { return ''; });
      Object.keys(keyCol).forEach(function (k) {
        out[keyCol[k]] = k === 'entryDate' ? WoSync_toCell_('entryDoneAt', line[k]) : WoSync_labourCell_(k, line[k]);
      });
      appended.push(out);
    });
  });
  if (appended.length) sheet.getRange(sheet.getLastRow() + 1, 1, appended.length, headers.length).setValues(appended);
  toDelete.sort(function (a, b) { return b - a; }).forEach(function (rn) { sheet.deleteRow(rn); });
  return touched + appended.length + toDelete.length;
}

function WoSync_labourCell_(key, v) {
  if (v === null || v === undefined || v === '') return '';
  if (['labourId', 'srNo', 'woId', 'qty', 'rate', 'base', 'gst', 'tax', 'total'].indexOf(key) !== -1) return Number(v);
  return WoSync_safe_(v);
}

/** Names added in the app -> "Master Additions" tab (Master, Name, Added By, Added At). */
function WoSync_applyMasters_(masters) {
  if (!masters.length) return 0;
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sh = ss.getSheetByName(WOAPP_SHEET.ADDITIONS);
  if (!sh) {
    sh = ss.insertSheet(WOAPP_SHEET.ADDITIONS);
    sh.getRange(1, 1, 1, 4).setValues([['Master', 'Name', 'Added By', 'Added At']]).setFontWeight('bold');
    sh.setFrozenRows(1);
  }
  var have = {};
  if (sh.getLastRow() >= 2) {
    sh.getRange(2, 1, sh.getLastRow() - 1, 2).getValues().forEach(function (r) { have[String(r[0]) + '|' + String(r[1]).trim().toUpperCase()] = true; });
  }
  var rows = [];
  masters.forEach(function (m) {
    var tab = WoSync_MASTER_TABS[m.master];
    if (!tab) return;
    var key = tab + '|' + String(m.name).trim().toUpperCase();
    if (have[key]) return;
    have[key] = true;
    rows.push([tab, WoSync_safe_(m.name), m.added_by || '', WoSync_toCell_('entryDoneAt', m.added_at)]);
  });
  if (rows.length) sh.getRange(sh.getLastRow() + 1, 1, rows.length, 4).setValues(rows);
  return rows.length;
}

// ---------------------------------------------------------------------------
// Supabase webhook (instant pull)
// ---------------------------------------------------------------------------

function WoSync_createWebhookToken() {
  var props = PropertiesService.getScriptProperties();
  var token = props.getProperty('WO_SYNC_WEBHOOK_TOKEN');
  if (!token) {
    token = Utilities.getUuid().replace(/-/g, '') + Utilities.getUuid().replace(/-/g, '');
    props.setProperty('WO_SYNC_WEBHOOK_TOKEN', token);
  }
  Logger.log('Webhook token: ' + token);
  return token;
}

/** Supabase POSTs here after every change. The payload is never used; only the token is checked. */
function doPost(e) {
  var expected = PropertiesService.getScriptProperties().getProperty('WO_SYNC_WEBHOOK_TOKEN');
  var given = e && e.parameter ? e.parameter.token : '';
  if (!expected || given !== expected) return ContentService.createTextOutput('forbidden');
  try { WoSync_runPull_(false); } catch (err) { return ContentService.createTextOutput('error'); }
  return ContentService.createTextOutput('ok');
}

// ---------------------------------------------------------------------------
// Sheet -> Supabase: masters (People, masters, Stage Config, Access Control)
// ---------------------------------------------------------------------------

function WoSync_pushMastersNow() {
  WoSync_lock_(function () { WoSync_pushMasters_(); });
  SpreadsheetApp.getActive().toast('Masters pushed to Supabase.', 'WO Sync', 5);
}

function WoSync_mastersTrigger() { try { WoSync_lock_(WoSync_pushMasters_); } catch (e) { WoSync_log_('ERROR', 'masters: ' + e.message); } }

function WoSync_firstColumn_(name) {
  var ss = SpreadsheetApp.getActiveSpreadsheet(), sh = ss.getSheetByName(name);
  if (!sh || sh.getLastRow() < 2) return [];
  return sh.getRange(2, 1, sh.getLastRow() - 1, 1).getValues().map(function (r) { return String(r[0]).trim(); }).filter(String);
}

function WoSync_objects_(name) {
  var ss = SpreadsheetApp.getActiveSpreadsheet(), sh = ss.getSheetByName(name);
  if (!sh || sh.getLastRow() < 2) return { headers: [], rows: [] };
  var v = sh.getDataRange().getValues();
  var headers = v.shift().map(function (h) { return String(h).trim(); });
  return { headers: headers, rows: v };
}

function WoSync_pushMasters_() {
  var people = [], p = WoSync_objects_(WOAPP_SHEET.PEOPLE), ni = p.headers.indexOf('Name'), ei = p.headers.indexOf('Email');
  if (ni !== -1 && ei !== -1) p.rows.forEach(function (r) { if (String(r[ni]).trim()) people.push({ name: String(r[ni]).trim(), email: String(r[ei]).trim() }); });

  var cfg = WoSync_objects_(WOAPP_SHEET.CONFIG), stage = [];
  cfg.rows.forEach(function (r) {
    var o = {}, projects = {};
    cfg.headers.forEach(function (h, i) {
      var v = String(r[i] === null || r[i] === undefined ? '' : r[i]).trim();
      if (h === 'Stage Order') o.stage_order = v;
      else if (h === 'Stage Key') o.stage_key = v;
      else if (h === 'Stage Name') o.stage_name = v;
      else if (h === 'Type(s)') o.types = v;
      else if (h === 'All Projects') o.all_projects = v;
      else if (h && v) projects[h] = v;                       // every other column is a project
    });
    if (o.stage_key) { o.projects = projects; stage.push(o); }
  });

  var acc = WoSync_objects_(WOAPP_SHEET.ACCESS), access = [], H = WOAPP_ACCESS_HEADERS;
  acc.rows.forEach(function (r) {
    var get = function (h) { var i = acc.headers.indexOf(h); return i === -1 ? '' : String(r[i]).trim(); };
    var o = { access_types: get(H[0]), projects: get(H[1]), stage_keys: get(H[2]), types: get(H[3]), notes: get(H[4]), names_emails: get(H[5]) };
    if (o.access_types) access.push(o);
  });

  var res = WoSync_rpc_('wo_sync_masters', { p: {
    people: people,
    contractors: WoSync_firstColumn_(WoSync_MASTER_TABS.contractor),
    tasks: WoSync_firstColumn_(WoSync_MASTER_TABS.task),
    labours: WoSync_firstColumn_(WoSync_MASTER_TABS.labour),
    stage_config: stage,
    access_control: access
  } });
  PropertiesService.getScriptProperties().deleteProperty('WO_SYNC_MASTERS_DIRTY');
  WoSync_log_('INFO', 'masters pushed: ' + JSON.stringify(res));
  return res;
}

/** Installable onEdit trigger: remembers that a master / config tab was edited; the 1-minute trigger pushes it. */
function WoSync_onEdit(e) {
  try {
    var name = e.range.getSheet().getName();
    if ((name === WoSync_MASTER_TABS.contractor || name === WoSync_MASTER_TABS.task) &&
        e.range.getColumn() <= 1 && e.range.getLastColumn() >= 1 && e.range.getLastRow() >= 2) {
      WoSync_capsMasterNames_(e);
    }
    var watched = [WOAPP_SHEET.PEOPLE, WOAPP_SHEET.CONFIG, WOAPP_SHEET.ACCESS].concat(Object.keys(WoSync_MASTER_TABS).map(function (k) { return WoSync_MASTER_TABS[k]; }));
    if (watched.indexOf(name) !== -1) PropertiesService.getScriptProperties().setProperty('WO_SYNC_MASTERS_DIRTY', '1');
  } catch (err) { /* ignore */ }
}

/**
 * Contractor Master and Task Master: names are kept in CAPITAL letters with single spaces.
 * Only the cells that were just edited (column A) are changed; formula cells are never touched.
 * A name that already exists elsewhere in the tab is reported with a toast and left as it is.
 */
function WoSync_capsMasterNames_(e) {
  var sh = e.range.getSheet();
  var r1 = Math.max(e.range.getRow(), 2), r2 = Math.min(e.range.getLastRow(), r1 + 499);
  var rng = sh.getRange(r1, 1, r2 - r1 + 1, 1);
  var values = rng.getValues(), formulas = rng.getFormulas();
  var all = sh.getRange(2, 1, Math.max(sh.getLastRow() - 1, 1), 1).getValues();
  var count = {};
  all.forEach(function (r) {
    var k = String(r[0]).replace(/\s+/g, ' ').trim().toUpperCase();
    if (k) count[k] = (count[k] || 0) + 1;
  });
  var duplicates = [];
  for (var i = 0; i < values.length; i++) {
    if (formulas[i][0] || typeof values[i][0] !== 'string') continue;
    var fixed = values[i][0].replace(/\s+/g, ' ').trim().toUpperCase();
    if (fixed !== values[i][0]) sh.getRange(r1 + i, 1).setValue(fixed);
    if (fixed && count[fixed] > 1) duplicates.push(fixed);
  }
  if (duplicates.length && e.source) {
    e.source.toast('Already in this master: ' + duplicates.slice(0, 3).join(', ') + (duplicates.length > 3 ? ' ...' : '') + '. Duplicates are ignored by the app.', 'Duplicate name', 10);
  }
}

function WoSync_flushMastersIfDirty_() {
  if (PropertiesService.getScriptProperties().getProperty('WO_SYNC_MASTERS_DIRTY')) WoSync_pushMasters_();
}

// ---------------------------------------------------------------------------
// Sheet -> Supabase: backend edits of WO rows
// ---------------------------------------------------------------------------

/** Menu: pushes the cells edited since the last sync in the selected rows (or every row when one cell is selected: no). */
function WoSync_pushSelectedRows() {
  var sheet = SpreadsheetApp.getActiveSheet();
  if (sheet.getName() !== WoSync_TRACKER) { SpreadsheetApp.getUi().alert('Select rows on the "' + WoSync_TRACKER + '" tab first.'); return; }
  var rng = sheet.getActiveRange();
  var r1 = Math.max(rng.getRow(), 2), r2 = rng.getLastRow();
  var msg = WoSync_lock_(function () { return WoSync_pushRows_(r1, r2); });
  SpreadsheetApp.getUi().alert(msg);
}

/** Menu: pushes every WO row that has cells edited since the last sync. */
function WoSync_pushEditedRows() {
  var msg = WoSync_lock_(function () { return WoSync_pushRows_(2, SpreadsheetApp.getActive().getSheetByName(WoSync_TRACKER).getLastRow()); });
  SpreadsheetApp.getUi().alert(msg);
}

function WoSync_pushRows_(r1, r2) {
  var t = WoSync_readTracker_(), pk = WoSync_pushKeys_(t), st = WoSync_loadState_();
  var started = new Date().getTime(), pushed = 0, noChange = 0, noState = [], failed = [], newState = {};
  for (var rn = r1; rn <= r2 && rn - 2 < t.data.length; rn++) {
    if (new Date().getTime() - started > 270000) { failed.push('Stopped after 4.5 minutes at row ' + rn + ' - run it again to continue.'); break; }
    var row = t.data[rn - 2], wo = String(row[t.byKey.woId]);
    if (wo === '') continue;
    var snap = st.state[wo];
    if (!snap) { noState.push(wo); continue; }
    var cur = WoSync_snapshot_(t, row, pk), changes = {};
    pk.forEach(function (k) {
      if (!WoSync_same_(cur[k], snap[k]) && !t.formulas[rn - 2][t.byKey[k]]) changes[k] = cur[k];
    });
    if (!Object.keys(changes).length) { noChange++; continue; }
    var res = WoSync_rpc_('wo_push_row', { p_wo_id: Number(wo), p_changes: changes });
    var keep = {};
    Object.keys(snap).forEach(function (k) { keep[k] = snap[k]; });
    (res.applied || []).forEach(function (k) { keep[k] = cur[k]; });
    newState[wo] = keep;
    pushed++;
    if (res.errors && res.errors.length) {
      failed.push('WO ' + wo + ': ' + res.errors.map(function (e) { return e.key + ' - ' + e.message; }).join('; '));
      // put the Supabase value back so the sheet does not show something the database refused
    }
  }
  WoSync_saveState_(st, newState);
  var out = pushed + ' WO row(s) pushed, ' + noChange + ' had no edits.';
  if (noState.length) out += '\n' + noState.length + ' row(s) were never synced (WO ' + noState.slice(0, 10).join(', ') + (noState.length > 10 ? ' ...' : '') + '). Run "Import existing WOs from this sheet" or "Pull everything".';
  if (failed.length) { out += '\nSome cells were NOT accepted (they are put back by the next pull):\n' + failed.slice(0, 10).join('\n'); WoSync_log_('WARN', failed.join(' | ')); }
  WoSync_log_('INFO', 'push: ' + out.replace(/\n/g, ' '));
  // refresh the rows that had problems with the database version right away
  if (failed.length) { try { WoSync_pull_(true); } catch (e) { /* next pull fixes it */ } }
  return out;
}

// ---------------------------------------------------------------------------
// One-time import of WOs that already exist in this sheet (never overwrites Supabase)
// ---------------------------------------------------------------------------

function WoSync_importExistingNow() {
  var msg = WoSync_lock_(WoSync_import_);
  SpreadsheetApp.getUi().alert(msg);
}

function WoSync_import_() {
  var t = WoSync_readTracker_(), started = new Date().getTime();
  var lab = woAppObjects_(WoSync_LABOUR), byWo = {};
  lab.forEach(function (r) {
    var l = {};
    Object.keys(WoSync_LABOUR_MAP).forEach(function (k) {
      var v = r[WoSync_LABOUR_MAP[k]];
      l[k] = k === 'entryDate' ? WoSync_cellStr_('entryDoneAt', v) : (v === '' || v === null ? '' : String(v));
    });
    (byWo[String(l.woId)] = byWo[String(l.woId)] || []).push(l);
  });
  var done = 0, skipped = 0, stopped = false;
  for (var i = 0; i < t.data.length; i++) {
    if (new Date().getTime() - started > 270000) { stopped = true; break; }
    var row = t.data[i], wo = String(row[t.byKey.woId]);
    if (wo === '') continue;
    var flat = {};
    t.keys.forEach(function (k) { flat[k] = WoSync_cellStr_(k, row[t.byKey[k]]); });
    var res = WoSync_rpc_('wo_import_row', { p: { request: flat, labour: byWo[wo] || [] } });
    if (res.ok && !res.skipped) done++; else if (res.skipped) skipped++;
    else WoSync_log_('WARN', 'import WO ' + wo + ': ' + (res.error || 'failed'));
  }
  WoSync_rpc_('wo_reseed_sequences', {});
  WoSync_pull_(true);                              // writes the normalised values back and creates SYNC_STATE
  var out = done + ' WO(s) imported, ' + skipped + ' were already in Supabase.';
  if (stopped) out += '\nStopped after 4.5 minutes. Run it again to continue.';
  WoSync_log_('INFO', 'import: ' + out.replace(/\n/g, ' '));
  return out;
}

// ---------------------------------------------------------------------------
// Setup, menu, triggers
// ---------------------------------------------------------------------------

/** Run once. Checks the connection, installs the triggers, pushes the masters and pulls everything. */
function WoSync_setup() {
  WoSync_prop_('SUPABASE_URL'); WoSync_prop_('SUPABASE_SERVICE_KEY');
  WoSync_rpc_('wo_changes_since', { p_since: null, p_after: 0, p_limit: 1 });      // connection + schema check
  WoSync_stateSheet_();
  WoSync_installTriggers();
  WoSync_lock_(function () { WoSync_pushMasters_(); });
  WoSync_runPull_(true);
  var token = WoSync_createWebhookToken();
  Logger.log('Setup done. Next: Deploy > New deployment > Web app (Execute as: Me, Access: Anyone), then put the /exec URL + "?token=' + token + '" into webhook_triggers.sql.');
}

function WoSync_installTriggers() {
  var wanted = { WoSync_pullTrigger: true, WoSync_mastersTrigger: true, WoSync_onOpen: true, WoSync_onEdit: true };
  ScriptApp.getProjectTriggers().forEach(function (t) { if (wanted[t.getHandlerFunction()]) ScriptApp.deleteTrigger(t); });
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  ScriptApp.newTrigger('WoSync_pullTrigger').timeBased().everyMinutes(1).create();
  ScriptApp.newTrigger('WoSync_mastersTrigger').timeBased().everyHours(1).create();
  ScriptApp.newTrigger('WoSync_onOpen').forSpreadsheet(ss).onOpen().create();
  ScriptApp.newTrigger('WoSync_onEdit').forSpreadsheet(ss).onEdit().create();
}

function WoSync_onOpen() {
  SpreadsheetApp.getUi().createMenu('WO Sync')
    .addItem('Pull from Supabase now', 'WoSync_pullNow')
    .addItem('Pull everything (full refresh)', 'WoSync_pullAllNow')
    .addSeparator()
    .addItem('Push edited rows (selected rows)', 'WoSync_pushSelectedRows')
    .addItem('Push edited rows (all rows)', 'WoSync_pushEditedRows')
    .addItem('Push masters now (People, masters, Stage Config, Access)', 'WoSync_pushMastersNow')
    .addSeparator()
    .addItem('Import existing WOs from this sheet (one time)', 'WoSync_importExistingNow')
    .addItem('Set up sync (triggers + first pull)', 'WoSync_setup')
    .addToUi();
}
