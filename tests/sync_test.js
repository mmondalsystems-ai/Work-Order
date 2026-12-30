/*
 * Runs the REAL Apps Script files (Code.gs + apps_script/WoSupabaseSync.gs) in Node against an in-memory
 * spreadsheet and the local test database (through tests/rpc_bridge.py).
 *   1. python tests/smoke_test.py            (fills the test database with WOs)
 *   2. python tests/rpc_bridge.py 8799 &
 *   3. TZ=Asia/Kolkata node tests/sync_test.js
 */
const fs = require('fs'), vm = require('vm'), cp = require('child_process'), path = require('path');
const ROOT = path.join(__dirname, '..');
const BRIDGE = 'http://127.0.0.1:8799';
let failed = 0;
const check = (c, m) => { console.log((c ? 'PASS  ' : 'FAIL  ') + m); if (!c) failed++; };

// ---------- in-memory spreadsheet ----------
const looksNum = s => /^-?\d+(\.\d+)?$/.test(s);
class Sheet {
  constructor(name) { this.name = name; this.g = []; this.f = {}; this.hidden = false; }
  _get(r, c) { const row = this.g[r - 1]; return row && row[c - 1] !== undefined ? row[c - 1] : ''; }
  _set(r, c, v) {
    while (this.g.length < r) this.g.push([]);
    const row = this.g[r - 1]; while (row.length < c) row.push('');
    delete this.f[r + ',' + c];
    if (typeof v === 'string') {
      if (v.startsWith('=')) { this.f[r + ',' + c] = v; v = 'CALC'; }
      else if (v.startsWith("'")) v = v.slice(1);
      else if (looksNum(v)) v = Number(v);
      else if (/^-?\d+(\.\d+)?%$/.test(v)) v = Number(v.slice(0, -1)) / 100;
    }
    row[c - 1] = v;
  }
  getName() { return this.name; }
  getLastRow() { let n = 0; this.g.forEach((r, i) => { if (r.some(x => x !== '')) n = i + 1; }); return n; }
  getLastColumn() { let n = 0; this.g.forEach(r => r.forEach((x, i) => { if (x !== '' && i + 1 > n) n = i + 1; })); return n; }
  getRange(r, c, nr = 1, nc = 1) {
    const s = this;
    const rg = {
      getRow: () => r, getLastRow: () => r + nr - 1, getColumn: () => c, getSheet: () => s,
      getValues: () => Array.from({ length: nr }, (_, i) => Array.from({ length: nc }, (_, j) => s._get(r + i, c + j))),
      getFormulas: () => Array.from({ length: nr }, (_, i) => Array.from({ length: nc }, (_, j) => s.f[(r + i) + ',' + (c + j)] || '')),
      setValues: vals => { vals.forEach((row, i) => row.forEach((v, j) => s._set(r + i, c + j, v))); return rg; },
      setValue: v => { s._set(r, c, v); return rg; },
      setFontWeight() { return rg; },
    };
    return rg;
  }
  getDataRange() { return this.getRange(1, 1, Math.max(this.getLastRow(), 1), Math.max(this.getLastColumn(), 1)); }
  appendRow(a) { this.getRange(this.getLastRow() + 1, 1, 1, a.length).setValues([a]); }
  deleteRow(n) { this.g.splice(n - 1, 1); const nf = {}; Object.keys(this.f).forEach(k => { const [r, c] = k.split(',').map(Number); if (r < n) nf[k] = this.f[k]; else if (r > n) nf[(r - 1) + ',' + c] = this.f[k]; }); this.f = nf; }
  deleteRows(n, k) { for (let i = 0; i < k; i++) this.deleteRow(n); }
  hideSheet() { this.hidden = true; } setFrozenRows() {}
}
const sheets = {};
const ss = {
  getSheetByName: n => sheets[n] || null,
  insertSheet: n => (sheets[n] = new Sheet(n)),
};
const alerts = [];
const props = { SUPABASE_URL: BRIDGE, SUPABASE_SERVICE_KEY: 'test' };
const tzFmt = (d, tz, p) => {
  const parts = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kolkata', hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' }).formatToParts(d).reduce((o, x) => (o[x.type] = x.value, o), {});
  return p.replace('yyyy', parts.year).replace('MM', parts.month).replace('dd', parts.day).replace('HH', parts.hour).replace('mm', parts.minute).replace('ss', parts.second);
};
const ctx = {
  console, Date, Math, JSON, Number, String, Object, Array, RegExp, isNaN, Error, parseInt,
  SpreadsheetApp: { getActiveSpreadsheet: () => ss, getActive: () => ({ toast() {} }), getUi: () => ({ alert: m => alerts.push(m), createMenu: () => ({ addItem() { return this; }, addSeparator() { return this; }, addToUi() {} }) }), flush() {} },
  PropertiesService: { getScriptProperties: () => ({ getProperty: k => props[k] === undefined ? null : props[k], setProperty: (k, v) => { props[k] = String(v); }, deleteProperty: k => { delete props[k]; } }) },
  LockService: { getScriptLock: () => ({ tryLock: () => true, waitLock() {}, releaseLock() {} }) },
  Utilities: { formatDate: tzFmt, getUuid: () => Math.random().toString(16).slice(2).padEnd(32, '0').slice(0, 8) + '-0000-0000-0000-000000000000' },
  Session: { getScriptTimeZone: () => 'Asia/Kolkata', getActiveUser: () => ({ getEmail: () => 'x@y.z' }) },
  Logger: { log() {} },
  ContentService: { createTextOutput: t => ({ text: t }) },
  ScriptApp: { getProjectTriggers: () => [], newTrigger: () => ({ timeBased: () => ({ everyMinutes: () => ({ create() {} }), everyHours: () => ({ create() {} }) }), forSpreadsheet: () => ({ onOpen: () => ({ create() {} }), onEdit: () => ({ create() {} }) }) }), deleteTrigger() {} },
  UrlFetchApp: {
    fetch: (url, o) => {
      const out = cp.execFileSync('curl', ['-s', '-X', 'POST', '-H', 'Content-Type: application/json', '-d', o.payload || '{}', '-w', '\n%{http_code}', url], { maxBuffer: 1 << 28 }).toString();
      const i = out.lastIndexOf('\n');
      return { getResponseCode: () => Number(out.slice(i + 1)), getContentText: () => out.slice(0, i) };
    },
  },
};
vm.createContext(ctx);
const codePath = fs.existsSync(path.join(ROOT, 'gas_source', 'Code.gs')) ? path.join(ROOT, 'gas_source', 'Code.gs') : path.join(ROOT, '..', 'wo2', 'Code.gs');
vm.runInContext(fs.readFileSync(codePath, 'utf8') + '\n' + fs.readFileSync(path.join(ROOT, 'apps_script', 'WoSupabaseSync.gs'), 'utf8'), ctx);
const run = c => vm.runInContext(c, ctx);
const sql = q => JSON.parse(cp.execFileSync('curl', ['-s', '-X', 'POST', '-d', JSON.stringify({ sql: q }), BRIDGE + '/__sql']).toString());
const rpc = (fn, a) => JSON.parse(cp.execFileSync('curl', ['-s', '-X', 'POST', '-d', JSON.stringify(a), BRIDGE + '/rest/v1/rpc/' + fn]).toString());

// ---------- the sheet ----------
const trackerHeaders = run('woAppFields_().map(function (f) { return f.header; })').concat(['My Notes']);
const T = sheets['WO Request Entry'] = new Sheet('WO Request Entry'); T.getRange(1, 1, 1, trackerHeaders.length).setValues([trackerHeaders]);
const LB = sheets['Labour Entry'] = new Sheet('Labour Entry'); const LH = run('WOAPP_LABOUR_HEADERS'); LB.getRange(1, 1, 1, LH.length).setValues([LH]);
const putTab = (n, rows) => { const s = sheets[n] = new Sheet(n); rows.forEach((r, i) => s.getRange(i + 1, 1, 1, r.length).setValues([r])); return s; };
putTab('Contractor Master', [['Contractor Name'], ['ABC Constructions'], ['XYZ Works'], ['Sheet Only Con']]);
putTab('Task Master', [['Task Name'], ['Plastering'], ['Brick Work'], ['Tiling']]);
putTab('Labour Master', [['Labour Name'], ['Mason'], ['Helper']]);
putTab('People', [['Name', 'Email'], ['Bikash Haldar', 'bikash.haldar@oswalgroup.net'], ['Req User', 'req@oswalgroup.net']]);
putTab('Stage Config', [['Stage Order', 'Stage Key', 'Stage Name', 'Type(s)', 'All Projects', 'Orchard Amritaya', 'HO', 'Newtown - HO'], [1, 'approval', 'Approval Stage', 'SITE', 'Bikash Haldar', '', '', ''], [3, 'task', 'Task Allocation Stage', 'ALL', '', 'Somnath Mondal', 'Sourav Mondal', 'Sourav Mondal']]);
putTab('Access Control', [run('WOAPP_ACCESS_HEADERS'), ['New Entry Permission', 'HO, Newtown - HO', '', '', 'n', 'Req User']]);

const dbCount = Number(sql('select count(*) c from wo_requests')[0].c);
const dbLabour = Number(sql('select count(*) c from wo_labour')[0].c);
const col = h => trackerHeaders.indexOf(h);
const rowOf = wo => { for (let r = 2; r <= T.getLastRow(); r++) if (Number(T._get(r, col('WO ID No.') + 1)) === wo) return r; return 0; };
const cell = (wo, h) => T._get(rowOf(wo), col(h) + 1);

// ---------- 1. full pull ----------
run('WoSync_pull_(true)');
check(T.getLastRow() - 1 === dbCount, 'full pull wrote every WO (' + dbCount + ') into the tracker');
check(LB.getLastRow() - 1 === dbLabour, 'full pull wrote every labour line (' + dbLabour + ')');
check(cell(1, 'Status') === 'Done' && cell(1, 'Project') === 'Orchard Amritaya', 'WO 1 values are in the right columns');
check(cell(1, 'Approval Stage - Planned Date') instanceof Date && tzFmt(cell(1, 'Approval Stage - Planned Date'), 0, 'yyyy-MM-dd') === '2026-12-22', 'planned date is a real date (22-Dec-2026)');
check(cell(1, 'WO Valid Till') instanceof Date && cell(1, 'TDS') === 0.02, 'valid-till is a date, TDS 2% became 0.02 like the sheet does');
check(cell(1, 'My Notes') === '', 'your own extra column is untouched');
check(cell(1, 'WO Prepare in Highrise Stage - Planned Date') instanceof Date && cell(1, 'WO No.(ERP)') === 'ERP-77', 'stage extra field (WO No.) written');
check(cell(1, 'WO Sent to Contractor Stage - Planned Date') === '', 'a stage that does not apply stays empty');
check(Number(cell(1, 'Labour ID')) === 1 && Number(cell(1, 'WO Amount')) === 1280, 'Labour ID and amount written');
check(sheets['SYNC_STATE'].getLastRow() - 1 === dbCount, 'SYNC_STATE has one snapshot per WO');
const lr = []; for (let r = 2; r <= LB.getLastRow(); r++) if (Number(LB._get(r, 3)) === 1) lr.push(r);
check(lr.length === 2 && LB._get(lr[0], 4) === 'Mason' && LB._get(lr[0], LH.indexOf('Task Allocation') + 1) === 'PLASTERING' && Number(LB._get(lr[0], LH.indexOf('Total Amount') + 1)) === 1180 && LB._get(lr[0], LH.indexOf('Remarks') + 1) === 'Site A', 'labour lines of WO 1 (task allocation, totals)');
check(sheets['Master Additions'] && sheets['Master Additions'].getLastRow() >= 3, 'names added in the app are on the Master Additions tab');
const adds = sheets['Master Additions'].g.slice(1).map(r => r[0] + '|' + r[1]);
check(adds.indexOf('Contractor Master|NEW CON') !== -1 && adds.indexOf('Task Master|NEW TASK') !== -1 && adds.indexOf('Labour Master|Welder') !== -1, 'Master Additions lists the contractor, task and labour added in the app');
const addsBefore = sheets['Master Additions'].getLastRow();
run('WoSync_pull_(true)');
check(sheets['Master Additions'].getLastRow() === addsBefore && T.getLastRow() - 1 === dbCount, 'pulling again does not duplicate rows');

// ---------- 2. web change comes in; formulas are protected ----------
T._set(rowOf(3), col('Remarks') + 1, '=1+1');
rpc('wo_push_row', { p_wo_id: 3, p_changes: { remarks: 'web edit', pointOfUsage: 'Tower Z' } });   // another writer
run('WoSync_pull_(false)');
check(T.f[rowOf(3) + ',' + (col('Remarks') + 1)] === '=1+1', 'a formula cell is never overwritten');
check(cell(3, 'Point of Usage') === 'Tower Z', 'a change made in the web app arrives in the sheet');

// ---------- 3. sheet edit is pushed (only the edited cells) ----------
const r3 = rowOf(3), r4 = rowOf(4);
T._set(r3, col('Approval Stage - Planned Date') + 1, new Date(2027, 0, 5, 10, 30, 0));
T._set(r3, col('Approval Stage - Approver') + 1, 'Somebody Else');
rpc('wo_push_row', { p_wo_id: 4, p_changes: { taskName: 'changed on web' } });        // newer data in Supabase, not pulled yet
T._set(r4, col('Remarks') + 1, 'edited in sheet');
const msg = run('WoSync_pushRows_(2, 200)');
check(/2 WO row\(s\) pushed/.test(msg), 'push edited rows: only the 2 edited rows were pushed (' + msg.split('\n')[0] + ')');
let f3 = rpc('wo_flat_request', { p_wo_id: 3 }), f4 = rpc('wo_flat_request', { p_wo_id: 4 });
check(f3['approval.planned'] === '2027-01-05 10:30:00' && f3['approval.approver'] === 'Somebody Else', 'planned date and approver edits reached Supabase');
check(f3.pointOfUsage === 'Tower Z', 'cells that were not edited are not sent');
check(f4.remarks === 'edited in sheet' && f4.taskName === 'changed on web', 'an old sheet value never overwrites newer web data (task name kept)');
const msg2 = run('WoSync_pushRows_(2, 200)');
check(/0 WO row\(s\) pushed/.test(msg2), 'pushing again sends nothing (state remembered)');

// rejected edit is reported and put back
T._set(r3, col('Type') + 1, 'IT');
T._set(r3, col('Remarks') + 1, 'x');   // formula cell replaced by a value
T._set(r3, col('Approval Stage - Status') + 1, 'Maybe');
const msg3 = run('WoSync_pushRows_(2, 200)');
check(/NOT accepted/.test(msg3) && /Status must be/.test(msg3), 'a refused edit is reported');
check(cell(3, 'Approval Stage - Status') === 'Not Done' || cell(3, 'Approval Stage - Status') === 'Approved', 'the refused value was replaced by the database value on the next pull');

// ---------- 4. labour deleted in the app disappears from the sheet ----------
const before = LB.getLastRow();
sql("delete from wo_labour where sr_no = (select max(sr_no) from wo_labour where wo_id = 1)");
run('WoSync_pull_(false)');
check(LB.getLastRow() === before - 1, 'a labour line deleted in the app is removed from Labour Entry');

// ---------- 5. masters pushed to Supabase ----------
const mres = run('WoSync_pushMasters_()');
check(mres.people === 2 && mres.stage_config === 2 && mres.access_control === 1, 'masters pushed: ' + JSON.stringify(mres));
const cfg = sql("select stage_key, types, all_projects, projects from wo_stage_config order by sort_order");
check(cfg.length === 2 && cfg[1].projects['Newtown - HO'] === 'Sourav Mondal' && cfg[0].all_projects === 'Bikash Haldar', 'Stage Config: fixed columns + every other column as a project');
check(Number(sql("select count(*) c from wo_masters where master='contractor' and lower(name)='sheet only con'")[0].c) === 1, 'new Contractor Master name reached Supabase');
check(Number(sql("select count(*) c from wo_masters where source='app'")[0].c) >= 3, 'names added in the app are not removed by a masters push');
props.WO_SYNC_MASTERS_DIRTY = '1';
run('WoSync_flushMastersIfDirty_()');
check(props.WO_SYNC_MASTERS_DIRTY === undefined, 'an edited master tab is pushed by the next trigger run');

// ---------- 6. import of WOs that exist only in the sheet ----------
const newRow = trackerHeaders.map(() => '');
const set = (h, v) => { newRow[col(h)] = v; };
set('Sr No', 900); set('WO ID No.', 900); set('Labour ID', 77); set('Project', 'HO'); set('Type', 'ACCOUNTS'); set('Contractors', 'ABC Constructions');
set('Advance Percentage', 0); set('WO Valid Till', new Date(2027, 1, 1)); set('Status', 'Not Done'); set('Cancelled', 'No'); set('UserEmail', 'req@oswalgroup.net');
set('Entry Timestamp', new Date(2026, 11, 20, 9, 0, 0)); set('Approval Stage - Approver', 'Sandip Das'); set('Approval Stage - Status', 'Approved');
set('Approval Stage - Planned Date', new Date(2026, 11, 21, 9, 0, 0)); set('WO Amount', 118);
T.getRange(T.getLastRow() + 1, 1, 1, newRow.length).setValues([newRow]);
LB.getRange(LB.getLastRow() + 1, 1, 1, LH.length).setValues([[77, 5000, 900, 'Mason', 'NOS', 1, '', '', 100, 100, 0.18, 18, 118, '', 'Mason', 'req@oswalgroup.net', new Date(2026, 11, 20, 9, 5, 0)]]);
const imsg = run('WoSync_import_()');
check(/1 WO\(s\) imported/.test(imsg), 'import: ' + imsg.split('\n')[0]);
const f900 = rpc('wo_flat_request', { p_wo_id: 900 });
check(f900.project === 'HO' && f900['approval.status'] === 'Approved' && f900.advanceRequired === 'No', 'imported WO is in Supabase with its stage');
check(Number(sql('select count(*) c from wo_labour where wo_id = 900')[0].c) === 1 && Number(sql('select sr_no from wo_labour where wo_id = 900')[0].sr_no) === 5000, 'its labour line was imported with its number');
check(/0 WO\(s\) imported/.test(run('WoSync_import_()')), 'a second import skips WOs that are already in Supabase');
check(Number(sql("select last_value v from wo_labour_sr_no_seq")[0].v) >= 5000, 'sequences moved past the imported numbers');

// ---------- 7. webhook ----------
props.WO_SYNC_WEBHOOK_TOKEN = 'tok';
check(run("doPost({ parameter: { token: 'bad' } })").text === 'forbidden', 'webhook with a wrong token is refused');
check(run("doPost({ parameter: { token: 'tok' } })").text === 'ok', 'webhook with the right token pulls');

// ---------- 8. Contractor / Task Master: capitals on edit, duplicates reported ----------
(function () {
  const CM = sheets['Contractor Master'];
  const edit = (row, toasts) => ctx.WoSync_onEdit({
    range: { getSheet: () => CM, getRow: () => row, getLastRow: () => row, getColumn: () => 1, getLastColumn: () => 1 },
    source: { toast: m => toasts.push(m) },
  });
  const toasts = [];
  const row = CM.getLastRow() + 1;
  CM._set(row, 1, '  fresh   contractor ');
  edit(row, toasts);
  check(CM._get(row, 1) === 'FRESH CONTRACTOR', 'edit in Contractor Master becomes capitals with single spaces');
  CM._set(row + 1, 1, 'fresh contractor');
  edit(row + 1, toasts);
  check(CM._get(row + 1, 1) === 'FRESH CONTRACTOR' && toasts.length === 1 && /FRESH CONTRACTOR/.test(toasts[0]), 'a duplicate name is reported with a message');
  CM._set(row + 2, 1, '=A2');
  edit(row + 2, []);
  check(CM.f[(row + 2) + ',1'] === '=A2', 'formula cells in the master are never changed');
})();

console.log(failed ? '\nFAILED: ' + failed : '\nALL PASSED');
process.exit(failed ? 1 : 0);
