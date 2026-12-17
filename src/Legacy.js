/**
 * Spreadsheet-side features carried over from v0.4 (menu, sheet views, daily
 * email). The web dashboard replaces these as the main interface, but they
 * keep working so nothing existing breaks.
 */

function onOpen() {
  SpreadsheetApp.getUi().createMenu('Performance OS')
    .addItem('Open practitioner dashboard', 'openDashboard_')
    .addSeparator()
    .addItem('Release RPE today', 'releaseRpe_')
    .addItem('Close RPE today', 'closeRpe_')
    .addItem('Rest day today', 'restDay_')
    .addItem('Training day today', 'trainingDay_')
    .addSeparator()
    .addItem('Refresh dashboard', 'refreshDashboard_')
    .addItem('Refresh historical trends', 'refreshTrends_')
    .addItem('Generate player links', 'playerLinks_')
    .addToUi();
}

function openDashboard_() {
  const url = ScriptApp.getService().getUrl();
  const html = HtmlService.createHtmlOutput('<p style="font:14px system-ui">Open the dashboard: <a target="_blank" href="' + url + '">' + url + '</a></p>').setWidth(460).setHeight(90);
  SpreadsheetApp.getUi().showModalDialog(html, 'Performance OS');
}

function menuDay_(patch, label) {
  const lock = LockService.getScriptLock(); lock.waitLock(20000);
  // No Session.getActiveUser(): it would add a new OAuth scope and force re-authorisation.
  try { writeDay_(day_(), patch, 'Sheet menu'); } finally { lock.releaseLock(); }
  audit_('Sheet menu', label, day_());
}
function releaseRpe_() { menuDay_({ type: 'training', rpe: 'open' }, 'Released RPE'); }
function closeRpe_() { menuDay_({ rpe: 'closed' }, 'Closed RPE'); }
function restDay_() { menuDay_({ type: 'rest', rpe: 'not_released' }, 'Set rest day'); }
function trainingDay_() { menuDay_({ type: 'training' }, 'Set training day'); }
function upgradeV04_() { refreshDashboard_(); refreshTrends_(); }

/** Writes today's squad to the 'Daily Overview' sheet (same layout as v0.4). */
function refreshDashboard_() {
  const today = day_();
  const players = players_().filter(p => p.active);
  const W = index_(wellbeingRows_()), R = index_(rpeRows_());
  let count = 0;
  const data = players.map(p => {
    const x = W.get(today + '|' + p.id);
    if (x) count++;
    const r = R.get(today + '|' + p.id);
    const flags = x ? [
      x.ready === 'No' ? 'Unable to train' : '',
      x.pain === 'Yes' ? 'Pain' : '',
      x.sleep !== null && x.sleep <= 2 ? 'Poor sleep' : '',
      x.fatigue !== null && x.fatigue <= 2 ? 'Fatigue' : '',
      x.stress === 'Yes' ? 'Stress' : ''
    ].filter(Boolean).join('; ') : 'Missing';
    return [
      p.name,
      ...(x ? [x.sleep, x.hours, x.stress, x.pain, x.loc1, x.loc2, x.fatigue, x.ready, x.notes].map(v => v === null ? '' : v) : Array(9).fill('')),
      r ? r.rpe : '',
      flags || 'No flags'
    ];
  });
  const t = db_().getSheetByName(SHEETS.overview);
  if (!t) return count + ' / ' + data.length;
  if (t.getLastRow() > 1) t.getRange(2, 1, t.getLastRow() - 1, 12).clearContent();
  if (data.length) t.getRange(2, 1, data.length, 12).setValues(data.map(r => r.map(v => typeof v === 'string' ? safeText_(v) : v)));
  const scores = data.map(x => x[10]).filter(x => typeof x === 'number' && x >= 1 && x <= 10);
  t.getRange('N1:O4').setValues([
    ['Metric', 'Today'],
    ['Wellbeing compliance', count + ' / ' + data.length],
    ['RPE compliance', scores.length + ' / ' + data.length],
    ['Average RPE', scores.length ? scores.reduce((a, b) => a + b, 0) / scores.length : '']
  ]);
  return count + ' / ' + data.length;
}

function refreshTrends_() {
  const s = db_(), t = s.getSheetByName(SHEETS.trends) || s.insertSheet(SHEETS.trends);
  const names = new Map(players_().map(p => [p.id, p.name]));
  const map = new Map();
  const get = (date, id) => {
    const key = date + '|' + id;
    if (!map.has(key)) map.set(key, [date, names.get(id) || id, id, '', '', '', '']);
    return map.get(key);
  };
  wellbeingRows_().forEach(x => { const a = get(x.date, x.id); a[3] = x.sleep ?? ''; a[4] = x.hours ?? ''; a[5] = x.fatigue ?? ''; });
  rpeRows_().forEach(x => { get(x.date, x.id)[6] = x.rpe ?? ''; });
  const data = [...map.values()].sort((a, b) => b[0].localeCompare(a[0]) || String(a[1]).localeCompare(String(b[1])));
  t.clearContents();
  t.getRange(1, 1, 1, 7).setValues([['Date', 'Player', 'ID', 'Sleep quality', 'Sleep hours', 'Fatigue', 'RPE']])
    .setBackground('#17352e').setFontColor('white').setFontWeight('bold');
  if (data.length) {
    if (t.getMaxRows() < data.length + 1) t.insertRowsAfter(t.getMaxRows(), data.length + 1 - t.getMaxRows());
    t.getRange(2, 1, data.length, 7).setValues(data);
  }
  t.setFrozenRows(1);
}

function dailyReport_() {
  refreshTrends_();
  const compliance = refreshDashboard_(), email = config_()['Reminder email'];
  if (email) MailApp.sendEmail(String(email), 'Performance OS daily report',
    'Wellbeing compliance: ' + compliance + '\nDashboard: ' + ScriptApp.getService().getUrl());
}

function playerLinks_() {
  const url = ScriptApp.getService().getUrl();
  if (!url) throw Error('Deploy as web app first');
  const s = db_();
  const t = s.getSheetByName(SHEETS.links) || s.insertSheet(SHEETS.links);
  t.clearContents();
  t.appendRow(['Player', 'Private link']);
  const p = players_().filter(x => x.active);
  if (p.length) t.getRange(2, 1, p.length, 2).setValues(p.map(x => [x.name, url + '?token=' + encodeURIComponent(x.token)]));
}
