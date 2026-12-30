/**
 * Setup.gs - run WO_setup() from the Apps Script editor.
 * Safe to run again: it only creates missing tabs/columns and fills empty tabs. Nothing is cleared.
 */
function WO_setup() {
  woAppEnsure_(WOAPP_SHEET.TRACKER, woAppFields_().map(function (f) { return f.header; }));
  woAppEnsure_(WOAPP_SHEET.LABOUR, WOAPP_LABOUR_HEADERS);
  woAppEnsure_(WOAPP_SHEET.CONTRACTORS, ['Contractor Name']);
  woAppEnsure_(WOAPP_SHEET.TASKS, ['Task Name']);
  woAppEnsure_(WOAPP_SHEET.LABOURS, ['Labour Name']);
  woAppEnsure_(WOAPP_SHEET.ADDITIONS, ['Master', 'Name', 'Added By', 'Added At']);
  woAppEnsure_(WOAPP_SHEET.SETTINGS, ['Key', 'Value'], [['NEXT_WO_ID', 1], ['NEXT_LABOUR_ID', 1]]);

  var all = WOAPP_PROJECTS.join(', ');
  woAppEnsure_(WOAPP_SHEET.ACCESS, WOAPP_ACCESS_HEADERS, [
    [WOAPP_ACCESS.newEntry, all, '', '', 'Stage and Type not needed', ''],
    [WOAPP_ACCESS.cancel, all, '', '', 'Stage and Type not needed', ''],
    [WOAPP_ACCESS.backup, all, 'ALL', 'ALL', 'All stages, all types. Copy this row and set Type(s) (e.g. ACCOUNTS) for a type-wise backup.', '']
  ]);

  // Defaults taken from who handled these stages in the old sheet. Edit them in the sheet.
  var byStage = {
    approval: 'Bikash Haldar', approval2: 'Somnath Mondal', task: 'Somnath Mondal', wbs: 'Atanu Jana',
    highrise: 'Pradip Acharya', siteVer: 'Sourav Mondal', acsVer: 'Amar Sharma', mmVer: 'Priyanka Agarwal',
    itaVer: 'Deepan Mukherjee', sbCheck: 'SB', finalVer: 'Rishabh Prajapati', advance: 'Pradip Acharya',
    print: 'Rishabh Prajapati', sentSite: 'Moumita Sasmal', sentCon: 'Moumita Sasmal',
    returned: 'Pradip Acharya', file: 'Rishabh Prajapati'
  };
  // Final Stage Config (as maintained by the team). Type(s) = ALL or a list of types; an empty project cell
  // falls back to the "All Projects" cell of the same row.
  var headers = WOAPP_CONFIG_FIXED.concat(WOAPP_PROJECTS);
  var rows = [
    [1, "approval", "Approval Stage", "SITE", "Bikash Haldar", "", "", "", "", "", ""],
    [1, "approval", "Approval Stage", "ACCOUNTS", "Sandip Das", "", "", "", "", "", ""],
    [1, "approval", "Approval Stage", "SALES", "Sutapa Roy", "", "", "", "", "", ""],
    [1, "approval", "Approval Stage", "MARKETING", "Priyanka Agarwal", "", "", "", "", "", ""],
    [1, "approval", "Approval Stage", "IT", "Deepan Mukherjee", "", "", "", "", "", ""],
    [1, "approval", "Approval Stage", "ADMIN", "Bondita Phukon", "", "", "", "", "", ""],
    [1, "approval", "Approval Stage", "LEGAL", "Abhradeep Sinha", "", "", "", "", "", ""],
    [2, "approval2", "2nd Approval Stage", "SITE", "Somnath Mondal", "", "", "", "", "", ""],
    [3, "task", "Task Allocation Stage", "ALL", "", "Somnath Mondal", "Sourav Mondal", "Somnath Mondal", "Sourav Mondal", "Somnath Mondal", "Sourav Mondal"],
    [4, "wbs", "WBS Stage", "ALL", "", "Atanu Jana", "Atanu Jana", "Atanu Jana", "Sourav Mondal", "Atanu Jana", "Atanu Jana"],
    [5, "highrise", "WO Prepare in Highrise Stage", "SITE", "", "Pradip Acharya", "Atanu Jana", "Atanu Jana", "Subhodip Neogi", "Atanu Jana", ""],
    [5, "highrise", "WO Prepare in Highrise Stage", "ACCOUNTS", "", "Moumita Sasmal", "Tulika Saha", "Tulika Saha", "Moumita Sasmal", "Moumita Sasmal", "Tulika Saha"],
    [5, "highrise", "WO Prepare in Highrise Stage", "MARKETING", "", "Moumita Sasmal", "Tulika Saha", "Tulika Saha", "Moumita Sasmal", "Moumita Sasmal", "Tulika Saha"],
    [5, "highrise", "WO Prepare in Highrise Stage", "SALES", "", "Moumita Sasmal", "Tulika Saha", "Tulika Saha", "Moumita Sasmal", "Moumita Sasmal", "Tulika Saha"],
    [5, "highrise", "WO Prepare in Highrise Stage", "IT", "", "Moumita Sasmal", "Tulika Saha", "Tulika Saha", "Moumita Sasmal", "Moumita Sasmal", "Tulika Saha"],
    [5, "highrise", "WO Prepare in Highrise Stage", "ADMIN", "", "Moumita Sasmal", "Tulika Saha", "Tulika Saha", "Moumita Sasmal", "Moumita Sasmal", "Tulika Saha"],
    [5, "highrise", "WO Prepare in Highrise Stage", "LEGAL", "", "Moumita Sasmal", "Tulika Saha", "Tulika Saha", "Moumita Sasmal", "Moumita Sasmal", "Tulika Saha"],
    [5, "highrise", "WO Prepare in Highrise Stage", "PURCHASE", "", "Moumita Sasmal", "Tulika Saha", "Tulika Saha", "Moumita Sasmal", "Moumita Sasmal", "Tulika Saha"],
    [6, "siteVer", "Site Verification Stage", "SITE", "Sourav Mondal", "", "", "", "", "", ""],
    [7, "acsVer", "Accounts Verification Stage", "ACCOUNTS", "Amar Sharma", "", "", "", "", "", ""],
    [8, "mmVer", "Marketing Or Maintenance Verification Stage", "MARKETING", "Priyanka Agarwal", "", "", "", "", "", ""],
    [8, "mmVer", "Marketing Or Maintenance Verification Stage", "SALES", "Sutapa Roy", "", "", "", "", "", ""],
    [9, "itaVer", "IT/Admin Verification Stage", "IT", "Deepan Mukherjee", "", "", "", "", "", ""],
    [9, "itaVer", "IT/Admin Verification Stage", "ADMIN", "Bondita Phukon", "", "", "", "", "", ""],
    [10, "sbCheck", "WO Check by SB Stage", "ALL", "", "SB", "SB", "SB", "SB", "SB", "SB"],
    [11, "finalVer", "Final Verification Stage", "ALL", "", "Rishabh Prajapati", "Rishabh Prajapati", "Rishabh Prajapati", "Rishabh Prajapati", "Rishabh Prajapati", "Rishabh Prajapati"],
    [12, "advance", "Advance Payment in ERP Stage", "SITE", "", "Pradip Acharya", "Subhodip Neogi", "Chinmoy Sit", "Subhodip Neogi", "Pritam Hazra", ""],
    [12, "advance", "Advance Payment in ERP Stage", "ACCOUNTS", "", "Moumita Sasmal", "Tulika Saha", "Tulika Saha", "Moumita Sasmal", "Moumita Sasmal", "Tulika Saha"],
    [12, "advance", "Advance Payment in ERP Stage", "MARKETING", "", "Moumita Sasmal", "Tulika Saha", "Tulika Saha", "Moumita Sasmal", "Moumita Sasmal", "Tulika Saha"],
    [12, "advance", "Advance Payment in ERP Stage", "SALES", "", "Moumita Sasmal", "Tulika Saha", "Tulika Saha", "Moumita Sasmal", "Moumita Sasmal", "Tulika Saha"],
    [12, "advance", "Advance Payment in ERP Stage", "IT", "", "Moumita Sasmal", "Tulika Saha", "Tulika Saha", "Moumita Sasmal", "Moumita Sasmal", "Tulika Saha"],
    [12, "advance", "Advance Payment in ERP Stage", "ADMIN", "", "Moumita Sasmal", "Tulika Saha", "Tulika Saha", "Moumita Sasmal", "Moumita Sasmal", "Tulika Saha"],
    [12, "advance", "Advance Payment in ERP Stage", "LEGAL", "", "Moumita Sasmal", "Tulika Saha", "Tulika Saha", "Moumita Sasmal", "Moumita Sasmal", "Tulika Saha"],
    [12, "advance", "Advance Payment in ERP Stage", "PURCHASE", "", "Moumita Sasmal", "Tulika Saha", "Tulika Saha", "Moumita Sasmal", "Moumita Sasmal", "Tulika Saha"],
    [13, "print", "WO Print & Signed Stage", "ALL", "", "Rishabh Prajapati", "Rishabh Prajapati", "Rishabh Prajapati", "Rishabh Prajapati", "Rishabh Prajapati", "Rishabh Prajapati"],
    [14, "sentSite", "WO Sent to Site Stage", "SITE", "", "Somnath Mondal", "Atanu Jana", "Somnath Mondal", "Sourav Mondal", "Atanu Jana", ""],
    [14, "sentSite", "WO Sent to Site Stage", "ACCOUNTS", "", "Moumita Sasmal", "Tulika Saha", "Tulika Saha", "Moumita Sasmal", "Moumita Sasmal", "Tulika Saha"],
    [14, "sentSite", "WO Sent to Site Stage", "MARKETING", "", "Moumita Sasmal", "Tulika Saha", "Tulika Saha", "Moumita Sasmal", "Moumita Sasmal", "Tulika Saha"],
    [14, "sentSite", "WO Sent to Site Stage", "SALES", "", "Moumita Sasmal", "Tulika Saha", "Tulika Saha", "Moumita Sasmal", "Moumita Sasmal", "Tulika Saha"],
    [14, "sentSite", "WO Sent to Site Stage", "IT", "", "Moumita Sasmal", "Tulika Saha", "Tulika Saha", "Moumita Sasmal", "Moumita Sasmal", "Tulika Saha"],
    [14, "sentSite", "WO Sent to Site Stage", "ADMIN", "", "Moumita Sasmal", "Tulika Saha", "Tulika Saha", "Moumita Sasmal", "Moumita Sasmal", "Tulika Saha"],
    [14, "sentSite", "WO Sent to Site Stage", "LEGAL", "", "Moumita Sasmal", "Tulika Saha", "Tulika Saha", "Moumita Sasmal", "Moumita Sasmal", "Tulika Saha"],
    [14, "sentSite", "WO Sent to Site Stage", "PURCHASE", "", "Moumita Sasmal", "Tulika Saha", "Tulika Saha", "Moumita Sasmal", "Moumita Sasmal", "Tulika Saha"],
    [15, "sentCon", "WO Sent to Contractor Stage", "ACCOUNTS", "", "Moumita Sasmal", "Tulika Saha", "Tulika Saha", "Moumita Sasmal", "Moumita Sasmal", "Tulika Saha"],
    [15, "sentCon", "WO Sent to Contractor Stage", "MARKETING", "", "Moumita Sasmal", "Tulika Saha", "Tulika Saha", "Moumita Sasmal", "Moumita Sasmal", "Tulika Saha"],
    [15, "sentCon", "WO Sent to Contractor Stage", "SALES", "", "Moumita Sasmal", "Tulika Saha", "Tulika Saha", "Moumita Sasmal", "Moumita Sasmal", "Tulika Saha"],
    [15, "sentCon", "WO Sent to Contractor Stage", "IT", "", "Moumita Sasmal", "Tulika Saha", "Tulika Saha", "Moumita Sasmal", "Moumita Sasmal", "Tulika Saha"],
    [15, "sentCon", "WO Sent to Contractor Stage", "ADMIN", "", "Moumita Sasmal", "Tulika Saha", "Tulika Saha", "Moumita Sasmal", "Moumita Sasmal", "Tulika Saha"],
    [15, "sentCon", "WO Sent to Contractor Stage", "LEGAL", "", "Moumita Sasmal", "Tulika Saha", "Tulika Saha", "Moumita Sasmal", "Moumita Sasmal", "Tulika Saha"],
    [15, "sentCon", "WO Sent to Contractor Stage", "PURCHASE", "", "Moumita Sasmal", "Tulika Saha", "Tulika Saha", "Moumita Sasmal", "Moumita Sasmal", "Tulika Saha"],
    [16, "returned", "WO Return to Purchase Dept. Stage", "SITE", "", "Pradip Acharya", "Somnath Mondal", "Atanu Jana", "Subhodip Neogi", "Somnath Mondal", ""],
    [16, "returned", "WO Return to Purchase Dept. Stage", "ACCOUNTS", "Sandip Das", "", "", "", "", "", ""],
    [16, "returned", "WO Return to Purchase Dept. Stage", "MARKETING", "Priyanka Agarwal", "", "", "", "", "", ""],
    [16, "returned", "WO Return to Purchase Dept. Stage", "IT", "Deepan Mukherjee", "", "", "", "", "", ""],
    [16, "returned", "WO Return to Purchase Dept. Stage", "ADMIN", "Manjarika Datta", "", "", "", "", "", ""],
    [16, "returned", "WO Return to Purchase Dept. Stage", "SALES", "Sutapa Roy", "", "", "", "", "", ""],
    [16, "returned", "WO Return to Purchase Dept. Stage", "LEGAL", "Abhradeep Sinha", "", "", "", "", "", ""],
    [16, "returned", "WO Return to Purchase Dept. Stage", "PURCHASE", "Rishabh Prajapati", "", "", "", "", "", ""],
    [17, "file", "WO File Stage", "ALL", "", "Rishabh Prajapati", "Rishabh Prajapati", "Rishabh Prajapati", "Rishabh Prajapati", "Rishabh Prajapati", "Rishabh Prajapati"],
    ["—", "cancelPermission", "Cancel Permission (not a workflow stage)", "ALL", "", "Somnath Mondal", "Somnath Mondal", "Somnath Mondal", "Somnath Mondal", "Somnath Mondal", "Somnath Mondal"]
  ];
  // Projects that copy another project (WOAPP_PROJECT_LIKE) get the same approvers as it.
  var baseProjects = WOAPP_PROJECTS.filter(function (p) { return !WOAPP_PROJECT_LIKE[p]; });
  rows = rows.map(function (r) {
    var out = r.slice(0, WOAPP_CONFIG_FIXED.length + baseProjects.length);
    WOAPP_PROJECTS.forEach(function (p) {
      if (WOAPP_PROJECT_LIKE[p]) out.push(out[WOAPP_CONFIG_FIXED.length + baseProjects.indexOf(WOAPP_PROJECT_LIKE[p])]);
    });
    return out;
  });
  woAppEnsure_(WOAPP_SHEET.CONFIG, headers, rows);
  woAppSyncProjects_();



  var names = {};
  rows.forEach(function (r) { r.slice(3).forEach(function (n) { if (n) names[n] = true; }); });
  woAppEnsure_(WOAPP_SHEET.PEOPLE, ['Name', 'Email'], Object.keys(names).sort().map(function (n) { return [n, '']; }));
  WO_format();
}

/** Renames old headers (WOAPP_HEADER_RENAMES) in place, so the data of that column stays where it is. */
function woAppRenameHeaders_(sheet) {
  if (sheet.getLastRow() < 1 || sheet.getLastColumn() < 1) return 0;
  var head = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0].map(function (h) { return String(h).trim(); }), n = 0;
  Object.keys(WOAPP_HEADER_RENAMES).forEach(function (oldName) {
    var at = head.indexOf(oldName), newName = WOAPP_HEADER_RENAMES[oldName];
    if (at !== -1 && head.indexOf(newName) === -1) { sheet.getRange(1, at + 1).setValue(newName); head[at] = newName; n++; }
  });
  return n;
}

function woAppEnsure_(name, headers, rows) {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sheet = ss.getSheetByName(name) || ss.insertSheet(name);
  if (sheet.getLastRow() === 0) {
    sheet.getRange(1, 1, 1, headers.length).setValues([headers]).setFontWeight('bold');
    sheet.setFrozenRows(1);
    if (rows && rows.length) sheet.getRange(2, 1, rows.length, rows[0].length).setValues(rows);
    return;
  }
  woAppRenameHeaders_(sheet);
  var existing = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0];
  var missing = headers.filter(function (h) { return existing.indexOf(h) === -1; });
  if (missing.length) sheet.getRange(1, existing.length + 1, 1, missing.length).setValues([missing]).setFontWeight('bold');
}

function onOpen() {
  SpreadsheetApp.getUi().createMenu('WO App')
    .addItem('Run Setup', 'WO_setup')
    .addItem('Sync Columns (after adding a field)', 'WO_syncColumns')
    .addItem('Format Sheets', 'WO_format')
    .addToUi();
}

/**
 * Formatting only: colours, frozen panes, date/number formats, widths, dropdowns, filters, tab order.
 * Never changes or clears a cell value. Safe to run as often as you like.
 */
function WO_format() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var NAVY = '#0b1f44', PALETTE = ['#1d4ed8', '#047857', '#b45309', '#7c3aed', '#be123c', '#0e7490'];
  var DATE_TIME = 'dd-mmm-yyyy hh:mm', DATE = 'dd-mmm-yyyy';

  var headerMap = function (sheet) {
    var map = {};
    if (sheet.getLastColumn() < 1) return map;
    sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0].forEach(function (h, i) { map[h] = i + 1; });
    return map;
  };
  var style = function (sheet, col, color, width) {
    sheet.getRange(1, col).setBackground(color).setFontColor('#ffffff').setFontWeight('bold')
      .setWrap(true).setVerticalAlignment('middle').setHorizontalAlignment('center');
    if (width) sheet.setColumnWidth(col, width);
  };
  var finish = function (sheet, frozenCols, tabColor) {
    sheet.setFrozenRows(1);
    sheet.setFrozenColumns(frozenCols || 0);
    sheet.setRowHeight(1, 48);
    sheet.setTabColor(tabColor);
    if (!sheet.getFilter() && sheet.getLastColumn() > 0) {
      sheet.getRange(1, 1, Math.max(sheet.getLastRow(), 2), sheet.getLastColumn()).createFilter();
    }
  };
  var format = function (sheet, header, pattern, width) {
    var col = headerMap(sheet)[header];
    if (!col) return;
    sheet.getRange(2, col, Math.max(sheet.getMaxRows() - 1, 1), 1).setNumberFormat(pattern);
    if (width) sheet.setColumnWidth(col, width);
  };
  var dropdown = function (sheet, header, list) {
    var col = headerMap(sheet)[header];
    if (!col) return;
    var rule = SpreadsheetApp.newDataValidation().requireValueInList(list, true).setAllowInvalid(true).build();
    sheet.getRange(2, col, Math.max(sheet.getMaxRows() - 1, 1), 1).setDataValidation(rule);
  };

  // --- WO Request Entry: base columns navy, each stage block its own colour ---
  var t = ss.getSheetByName(WOAPP_SHEET.TRACKER);
  if (t) {
    var map = headerMap(t);
    WOAPP_BASE.forEach(function (f) { if (map[f[1]]) style(t, map[f[1]], NAVY, 120); });
    WOAPP_STAGE_DEFS.forEach(function (stage, i) {
      var color = PALETTE[i % PALETTE.length];
      WOAPP_SUBCOLS.forEach(function (c) {
        var header = stage.name + ' - ' + c[1];
        if (map[header]) style(t, map[header], color, c[0] === 'approver' || c[0] === 'approvedBy' ? 150 : 125);
      });
      (stage.extra || []).forEach(function (ex) { if (map[ex.label]) style(t, map[ex.label], color, 150); });
    });
    ['Sr No', 'WO ID No.'].forEach(function (h) { if (map[h]) t.setColumnWidth(map[h], 70); });
    ['Contractors', 'Point of Usage', 'Task Name', 'Payment Terms', 'Remarks'].forEach(function (h) { if (map[h]) t.setColumnWidth(map[h], 220); });
    Object.keys(map).forEach(function (h) {
      if (/ - (Planned|Actual) Date$/.test(h)) format(t, h, DATE_TIME);
      if (/ - Delay \(days\)$/.test(h)) format(t, h, '0');
    });
    format(t, 'Entry Timestamp', DATE_TIME, 150);
    format(t, 'Cancelled At', DATE, 120);
    format(t, 'WO Valid Till', DATE, 120);
    format(t, 'WO Amount', '#,##0.00', 120);
    dropdown(t, 'Project', WOAPP_PROJECTS);
    dropdown(t, 'Type', WOAPP_TYPES);
    dropdown(t, 'Material Type', WOAPP_MATERIAL_TYPES);
    dropdown(t, 'Variety', WOAPP_VARIETIES);
    dropdown(t, 'Cancelled', ['Yes', 'No']);
    dropdown(t, 'Advance Payment Required', ['Yes', 'No']);
    dropdown(t, 'Status', ['Not Done', 'Done']);
    finish(t, 2, '#0b1f44');
  }

  // --- Labour Entry ---
  var l = ss.getSheetByName(WOAPP_SHEET.LABOUR);
  if (l) {
    var lm = headerMap(l);
    Object.keys(lm).forEach(function (h) { style(l, lm[h], '#047857', 110); });
    ['ID', 'SR No.', 'WO ID No.'].forEach(function (h) { if (lm[h]) l.setColumnWidth(lm[h], 70); });
    ['Labour', 'New Labour Creation', 'Remarks', 'Task Allocation', 'Final Labour Name'].forEach(function (h) { if (lm[h]) l.setColumnWidth(lm[h], 240); });
    ['Proposed Rate', 'Base Amount', 'Tax Amount', 'Total Amount'].forEach(function (h) { format(l, h, '#,##0.00'); });
    format(l, 'GST', '0%');
    format(l, 'Entry Date', DATE_TIME, 150);
    finish(l, 3, '#047857');
  }

  // --- Supporting tabs ---
  var simple = function (name, color, frozen, widths) {
    var sheet = ss.getSheetByName(name);
    if (!sheet) return;
    var m = headerMap(sheet);
    Object.keys(m).forEach(function (h) { if (h !== '') style(sheet, m[h], color, widths && widths[h] ? widths[h] : 180); });
    finish(sheet, frozen, color);
  };
  [WOAPP_SHEET.CONTRACTORS, WOAPP_SHEET.TASKS, WOAPP_SHEET.LABOURS].forEach(function (n) { simple(n, '#475569', 1, { 'Contractor Name': 460, 'Task Name': 460, 'Labour Name': 460 }); });
  simple(WOAPP_SHEET.ADDITIONS, '#475569', 1, { Master: 190, Name: 460, 'Added By': 280, 'Added At': 170 });
  var addSh = ss.getSheetByName(WOAPP_SHEET.ADDITIONS);
  if (addSh && addSh.getMaxRows() > 1) {
    var addMap = headerMap(addSh);
    if (addMap['Added At'] !== undefined) addSh.getRange(2, addMap['Added At'] + 1, addSh.getMaxRows() - 1, 1).setNumberFormat(DATE_TIME).setHorizontalAlignment('left');
  }
  simple(WOAPP_SHEET.PEOPLE, '#0e7490', 1, { Name: 220, Email: 300 });
  simple(WOAPP_SHEET.ACCESS, '#b45309', 0, { 'Names / Emails (comma-separated)': 420, Notes: 300, 'Type(s) (backup only)': 190 });
  simple(WOAPP_SHEET.SETTINGS, '#7c3aed', 0, null);

  var c = ss.getSheetByName(WOAPP_SHEET.CONFIG);
  if (c) {
    var cm = headerMap(c);
    Object.keys(cm).forEach(function (h) {
      var fixed = WOAPP_CONFIG_FIXED.indexOf(h) !== -1;
      var color = h === 'Type(s)' || h === 'All Projects' ? '#7c3aed' : (fixed ? NAVY : '#1d4ed8');
      style(c, cm[h], color, h === 'Stage Name' ? 260 : (h === 'Type(s)' ? 170 : (fixed ? 100 : 150)));
    });
    // The cells people edit are shaded yellow, like Purchase IMS.
    if (c.getLastRow() > 1 && c.getLastColumn() > 3) {
      c.getRange(2, 4, c.getLastRow() - 1, c.getLastColumn() - 3).setBackground('#fffde7');
    }
    dropdown(c, 'Type(s)', ['ALL'].concat(WOAPP_TYPES));
    var vals = c.getDataRange().getValues();
    for (var r = 1; r < vals.length; r++) {
      if (String(vals[r][1]) === 'cancelPermission') {
        c.getRange(r + 1, 1, 1, c.getLastColumn()).setBackground('#ff0000').setFontColor('#ffffff').setFontStyle('italic');
      } else if (String(vals[r][3]).toUpperCase() !== 'ALL' && String(vals[r][3]) !== '') {
        // Exception row: shaded purple so it is easy to tell from the default row of the stage.
        c.getRange(r + 1, 1, 1, 5).setBackground('#ede9fe');
      }
    }
    finish(c, 3, NAVY);
  }
  var a = ss.getSheetByName(WOAPP_SHEET.ACCESS);
  if (a && a.getLastRow() > 1) {
    var am = headerMap(a);
    a.getRange(2, am['Names / Emails (comma-separated)'], a.getLastRow() - 1, 1).setBackground('#fffde7');
    dropdown(a, 'Access Type(s)', [WOAPP_ACCESS.newEntry, WOAPP_ACCESS.cancel, WOAPP_ACCESS.backup]);
  }

  // Tab order
  [WOAPP_SHEET.TRACKER, WOAPP_SHEET.LABOUR, WOAPP_SHEET.CONFIG, WOAPP_SHEET.ACCESS, WOAPP_SHEET.PEOPLE,
    WOAPP_SHEET.CONTRACTORS, WOAPP_SHEET.TASKS, WOAPP_SHEET.LABOURS, WOAPP_SHEET.ADDITIONS, WOAPP_SHEET.SETTINGS].forEach(function (name, i) {
    var sheet = ss.getSheetByName(name);
    if (!sheet) return;
    ss.setActiveSheet(sheet);
    ss.moveActiveSheet(i + 1);
  });
  ss.setActiveSheet(ss.getSheetByName(WOAPP_SHEET.TRACKER));
}


/**
 * Run this after a new field/column was added to the app (new code version) or to the sheet by hand.
 * For WO Request Entry and Labour Entry it:
 *   1. adds any missing app column (at the end, empty),
 *   2. moves the app's columns into the standard order, with the app's own columns first,
 *   3. leaves every extra column you added yourself after them, in the same order.
 * Data is never deleted or rewritten: columns are MOVED (values, formulas, formats go with them).
 * If anything has to change, a backup copy of the tab is made first (tab name starts with "Backup ").
 * Rows are never touched. Duplicate header names stop the run for that tab with a clear message.
 */
function WO_syncColumns() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var plans = [
    { name: WOAPP_SHEET.TRACKER, headers: woAppFields_().map(function (f) { return f.header; }) },
    { name: WOAPP_SHEET.LABOUR, headers: WOAPP_LABOUR_HEADERS.slice() }
  ];
  var report = [];
  plans.forEach(function (plan) {
    var sheet = ss.getSheetByName(plan.name);
    if (!sheet) { report.push(plan.name + ': tab not found (run WO_setup).'); return; }
    var res = woAppSyncSheetColumns_(sheet, plan.headers, function () {
      var stamp = Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'ddMMM HHmm');
      var copy = sheet.copyTo(ss).setName(('Backup ' + plan.name + ' ' + stamp).slice(0, 99));
      copy.hideSheet();
      return copy.getName();
    });
    report.push(plan.name + ': ' + res);
  });
  report = report.concat(woAppSyncProjects_());
  WO_format();
  try { SpreadsheetApp.getUi().alert('Sync Columns\n\n' + report.join('\n')); } catch (e) { Logger.log(report.join('\n')); }
  return report;
}

/** Pure column logic for one sheet. Returns a short text of what was done. */
function woAppSyncSheetColumns_(sheet, wanted, makeBackup) {
  var renamed = woAppRenameHeaders_(sheet);
  var lastCol = Math.max(sheet.getLastColumn(), 1);
  var cur = sheet.getRange(1, 1, 1, lastCol).getValues()[0].map(function (h) { return String(h).trim(); });
  if (cur.every(function (h) { return !h; })) return 'empty tab (run WO_setup).';
  var seen = {};
  for (var i = 0; i < cur.length; i++) {
    if (!cur[i]) continue;
    if (seen[cur[i]]) return 'STOPPED - the header "' + cur[i] + '" appears twice. Rename one of them and run again.';
    seen[cur[i]] = true;
  }
  var missing = wanted.filter(function (h) { return cur.indexOf(h) === -1; });
  // Final order = app columns in standard order, then the user's own columns in their current order.
  var extras = cur.filter(function (h) { return h && wanted.indexOf(h) === -1; });
  var target = wanted.concat(extras);
  var sim = cur.filter(function (h) { return h; }).concat(missing);
  var needsMove = target.some(function (h, idx) { return sim[idx] !== h; });
  if (cur.some(function (h) { return !h; }) && cur.indexOf('') < cur.filter(function (h) { return h; }).length) {
    return 'STOPPED - there is an empty header cell between columns. Fill or remove it and run again.';
  }
  if (!missing.length && !needsMove) return renamed ? 'renamed ' + renamed + ' header(s); already in order.' : 'already in order, nothing changed.';
  var backup = makeBackup ? makeBackup() : '';
  if (missing.length) {
    sheet.getRange(1, cur.length + 1, 1, missing.length).setValues([missing]).setFontWeight('bold');
  }
  var order = cur.concat(missing), moved = 0;
  for (var p = 0; p < target.length; p++) {
    var at = order.indexOf(target[p]);
    if (at !== p) {
      sheet.moveColumns(sheet.getRange(1, at + 1, 1, 1), p + 1);
      order.splice(p, 0, order.splice(at, 1)[0]);
      moved++;
    }
  }
  return (renamed ? 'renamed ' + renamed + ' header(s); ' : '') + (missing.length ? 'added ' + missing.length + ' column(s) (' + missing.join(', ') + '); ' : '') +
    (moved ? 'moved ' + moved + ' column(s) into order; ' : '') + 'no data lost' + (backup ? '. Backup tab: "' + backup + '" (hidden).' : '.');
}


/**
 * Makes every project in WOAPP_PROJECT_LIKE behave exactly like the project it copies:
 *  - Stage Config: adds its column (if missing) and copies the source project's approvers into it when it is empty.
 *  - Access Control: wherever the source project is listed in "Project(s)", the new project is added too.
 * Existing values are never overwritten or removed. Safe to run again. Run by WO_setup.
 */
function woAppSyncProjects_() {
  var ss = SpreadsheetApp.getActiveSpreadsheet(), report = [];
  Object.keys(WOAPP_PROJECT_LIKE).forEach(function (proj) {
    var src = WOAPP_PROJECT_LIKE[proj];
    var cfg = ss.getSheetByName(WOAPP_SHEET.CONFIG);
    if (cfg && cfg.getLastRow() >= 1) {
      var head = cfg.getRange(1, 1, 1, cfg.getLastColumn()).getValues()[0].map(function (h) { return String(h).trim(); });
      var to = head.indexOf(proj), from = head.indexOf(src);
      if (to === -1) { cfg.getRange(1, head.length + 1).setValue(proj).setFontWeight('bold'); to = head.length; }
      if (from !== -1 && cfg.getLastRow() >= 2) {
        var n = cfg.getLastRow() - 1;
        var cur = cfg.getRange(2, to + 1, n, 1).getValues(), srcVals = cfg.getRange(2, from + 1, n, 1).getValues();
        var empty = cur.every(function (r) { return String(r[0]).trim() === ''; });
        if (empty) { cfg.getRange(2, to + 1, n, 1).setValues(srcVals); report.push('Stage Config: ' + proj + ' now has the same approvers as ' + src + '.'); }
      }
    }
    var acc = ss.getSheetByName(WOAPP_SHEET.ACCESS);
    if (acc && acc.getLastRow() >= 2) {
      var ah = acc.getRange(1, 1, 1, acc.getLastColumn()).getValues()[0].map(function (h) { return String(h).trim(); });
      var pc = ah.indexOf(WOAPP_ACCESS_HEADERS[1]);
      if (pc !== -1) {
        var rng = acc.getRange(2, pc + 1, acc.getLastRow() - 1, 1), vals = rng.getValues(), changed = 0;
        vals.forEach(function (r) {
          var toks = String(r[0]).split(',').map(function (t) { return t.trim(); }).filter(String);
          if (toks.indexOf(src) !== -1 && toks.indexOf(proj) === -1) { toks.push(proj); r[0] = toks.join(', '); changed++; }
        });
        if (changed) { rng.setValues(vals); report.push('Access Control: ' + proj + ' added to ' + changed + ' row(s) where ' + src + ' is listed.'); }
      }
    }
  });
  return report;
}
