/**
 * Performance OS — data access layer.
 * Google Sheets is the database. One spreadsheet handle and one timezone
 * lookup per execution (v0.4 reopened the spreadsheet on every date
 * comparison, which made submissions slow enough to time out on phones).
 */
const DB_ID = '1tAaOp2xI5fjUP9Jbw_lDHFNURrhqAKuHuwSzwidIUn0';
const APP_VERSION = '0.5.1';

const SHEETS = {
  players: 'Players',       // ID | Name | Active | Token
  wellbeing: 'Wellbeing',   // Timestamp | Date | ID | Sleep | Hours | Stress | Pain | Loc1 | Loc2 | Fatigue | Ready | Notes
  rpe: 'RPE',               // Timestamp | Date | ID | RPE
  settings: 'Settings',     // Key | Value
  days: 'Days',             // Date | Day type | RPE status | Updated | Updated by   (new in v0.5)
  audit: 'Audit',           // Timestamp | User | Action | Detail                   (new in v0.5)
  overview: 'Daily Overview',
  trends: 'Historical Trends',
  links: 'Player Links'
};

let ss__ = null, tz__ = null;

function db_() { return ss__ || (ss__ = SpreadsheetApp.openById(DB_ID)); }
function tz_() { return tz__ || (tz__ = db_().getSpreadsheetTimeZone() || Session.getScriptTimeZone()); }

function sheet_(name) {
  const s = db_().getSheetByName(name);
  if (!s) throw Error('Database sheet missing: ' + name);
  return s;
}

function ensureSheet_(name, headers) {
  const ss = db_();
  let s = ss.getSheetByName(name);
  if (!s) {
    s = ss.insertSheet(name);
    s.getRange(1, 1, 1, headers.length).setValues([headers])
      .setBackground('#17352e').setFontColor('#ffffff').setFontWeight('bold');
    s.setFrozenRows(1);
  }
  return s;
}

function rows_(name) {
  const s = db_().getSheetByName(name);
  if (!s || s.getLastRow() < 2) return [];
  return s.getDataRange().getValues().slice(1);
}

/** yyyy-MM-dd in the spreadsheet timezone. Accepts Date, timestamp or yyyy-MM-dd string. */
function day_(d) {
  if (d === undefined || d === null) d = new Date();
  if (typeof d === 'string' && /^\d{4}-\d{2}-\d{2}/.test(d)) return d.slice(0, 10);
  if (d === '') return '';
  const dt = d instanceof Date ? d : new Date(d);
  if (isNaN(dt.getTime())) return '';
  return Utilities.formatDate(dt, tz_(), 'yyyy-MM-dd');
}

function num_(v) {
  if (v === '' || v === null || v === undefined) return null;
  const n = Number(v);
  return isFinite(n) ? n : null;
}

function config_() {
  const o = {};
  rows_(SHEETS.settings).forEach(r => { if (r[0] !== '') o[String(r[0])] = r[1]; });
  return o;
}

function setSetting_(key, value, asText) {
  const t = sheet_(SHEETS.settings);
  const vals = t.getDataRange().getValues();
  const i = vals.findIndex(x => x[0] === key);
  const row = i < 0 ? t.getLastRow() + 1 : i + 1;
  if (i < 0) t.getRange(row, 1).setValue(key);
  const cell = t.getRange(row, 2);
  if (asText) cell.setNumberFormat('@');
  cell.setValue(value);
}

function deleteSetting_(key) {
  const t = db_().getSheetByName(SHEETS.settings);
  if (!t) return;
  const i = t.getDataRange().getValues().findIndex(x => x[0] === key);
  if (i > 0) t.deleteRow(i + 1);
}

/* ---------- Typed records ---------- */

function players_() {
  return rows_(SHEETS.players)
    .filter(r => r[0] !== '' && r[0] !== null)
    .map(r => ({ id: String(r[0]), name: String(r[1] || r[0]), active: r[2] === true, token: String(r[3] || '') }));
}

function wellbeingRows_() {
  return rows_(SHEETS.wellbeing)
    .filter(r => r[2] !== '' && r[1] !== '')
    .map(r => ({
      time: r[0] instanceof Date ? r[0].getTime() : null,
      date: day_(r[1]),
      id: String(r[2]),
      sleep: num_(r[3]),
      hours: num_(r[4]),
      stress: String(r[5]),
      pain: String(r[6]),
      loc1: String(r[7] || ''),
      loc2: String(r[8] || ''),
      fatigue: num_(r[9]),
      ready: String(r[10]),
      notes: String(r[11] || '')
    }));
}

function rpeRows_() {
  return rows_(SHEETS.rpe)
    .filter(r => r[2] !== '' && r[1] !== '')
    .map(r => ({ time: r[0] instanceof Date ? r[0].getTime() : null, date: day_(r[1]), id: String(r[2]), rpe: num_(r[3]) }));
}

/** date -> {type:'training'|'rest', rpe:'not_released'|'open'|'closed', updated, by} */
function days_() {
  const m = {};
  // Legacy v0.4 control (Settings: Control date + Day mode) — used only if Days has no row.
  const c = config_();
  const cd = c['Control date'];
  const legacyDate = cd instanceof Date ? day_(cd) : String(cd || '').slice(0, 10);
  if (/^\d{4}-\d{2}-\d{2}$/.test(legacyDate)) {
    const mode = String(c['Day mode'] || 'training');
    m[legacyDate] = { type: mode === 'rest' ? 'rest' : 'training', rpe: mode === 'rpe' ? 'open' : 'not_released', updated: null, by: 'v0.4' };
  }
  rows_(SHEETS.days).forEach(r => {
    const d = day_(r[0]);
    if (!d) return;
    m[d] = {
      type: r[1] === 'rest' ? 'rest' : 'training',
      rpe: r[2] === 'open' || r[2] === 'closed' ? r[2] : 'not_released',
      updated: r[3] instanceof Date ? r[3].getTime() : null,
      by: String(r[4] || '')
    };
  });
  return m;
}

function dayInfo_(date, map) {
  return (map || days_())[date] || { type: 'training', rpe: 'not_released', updated: null, by: '' };
}

/** Update a day's controls. Caller must hold the script lock. */
function writeDay_(date, patch, by) {
  const s = ensureSheet_(SHEETS.days, ['Date', 'Day type', 'RPE status', 'Updated', 'Updated by']);
  const cur = Object.assign({}, dayInfo_(date), patch);
  const vals = s.getDataRange().getValues();
  const i = vals.findIndex((r, k) => k > 0 && day_(r[0]) === date);
  const row = i < 0 ? Math.max(s.getLastRow(), 1) + 1 : i + 1;
  s.getRange(row, 1).setNumberFormat('@');
  s.getRange(row, 1, 1, 5).setValues([[date, cur.type, cur.rpe, new Date(), by || '']]);
  // Keep v0.4 Settings in step for today so a rollback to v0.4 behaves the same.
  if (date === day_()) {
    setSetting_('Control date', date, true);
    setSetting_('Day mode', cur.type === 'rest' ? 'rest' : cur.rpe === 'open' ? 'rpe' : 'training');
  }
  return cur;
}

function audit_(user, action, detail) {
  try {
    const s = ensureSheet_(SHEETS.audit, ['Timestamp', 'User', 'Action', 'Detail']);
    s.appendRow([new Date(), safeText_(String(user || '')), action, safeText_(String(detail || ''))]);
  } catch (e) { console.error('audit failed', e); }
}

/** Neutralise spreadsheet formula injection. */
function safeText_(v) {
  v = String(v);
  return /^[=+@\-\s]/.test(v) ? "'" + v : v;
}
