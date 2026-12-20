/**
 * Performance OS — data access layer.
 * Google Sheets is the database. One spreadsheet handle and one timezone
 * lookup per execution (v0.4 reopened the spreadsheet on every date
 * comparison, which made submissions slow enough to time out on phones).
 */
const DB_ID = '1tAaOp2xI5fjUP9Jbw_lDHFNURrhqAKuHuwSzwidIUn0';
const APP_VERSION = '0.7.25';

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
  const t = dt.getTime();
  if (isNaN(t)) return '';
  // Sheet dates repeat (every check-in on a day shares one): format each moment once per request.
  const hit = DAY_MEMO_[t];
  if (hit) return hit;
  return (DAY_MEMO_[t] = Utilities.formatDate(dt, tz_(), 'yyyy-MM-dd'));
}
const DAY_MEMO_ = {};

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
      notes: String(r[11] || ''),
      late: r[12] === 'Late'
    }));
}

function rpeRows_() {
  return rows_(SHEETS.rpe)
    .filter(r => r[2] !== '' && r[1] !== '')
    .map(r => ({ time: r[0] instanceof Date ? r[0].getTime() : null, date: day_(r[1]), id: String(r[2]), rpe: num_(r[3]), late: r[4] === 'Late' }));
}

/* ---------- Day plan ----------
 * Each date has a type (training/rest) and RPE timing. Sources, in order:
 *   1. a row in the Days sheet (set from the dashboard or the plan),
 *   2. the weekly default plan (Script Properties 'weekPlan', Mon..Sun),
 *   3. training day, no scheduled times.
 * RPE status is worked out at read time from the staff's manual action and the
 * scheduled open/close times, so no background timers are needed.
 */
const DAY_HEADERS = ['Date', 'Day type', 'RPE status', 'Updated', 'Updated by', 'RPE opens', 'RPE closes', 'Wellness opens', 'Wellness closes'];
const HM = /^([01]\d|2[0-3]):[0-5]\d$/;

function hm_(v) {
  if (v instanceof Date) return Utilities.formatDate(v, tz_(), 'HH:mm');
  v = String(v || '').trim();
  const m = v.match(/^(\d{1,2}):(\d{2})/);
  if (!m) return '';
  const out = ('0' + m[1]).slice(-2) + ':' + m[2];
  return HM.test(out) ? out : '';
}
function nowHm_() { return Utilities.formatDate(new Date(), tz_(), 'HH:mm'); }

function defaultWeek_() { return [0, 1, 2, 3, 4, 5, 6].map(() => ({ type: 'training', openAt: '', closeAt: '', wOpen: '', wClose: '' })); }
function weekPlan_() {
  try {
    const w = JSON.parse(PropertiesService.getScriptProperties().getProperty('weekPlan') || 'null');
    if (Array.isArray(w) && w.length === 7) return w.map(x => ({ type: x.type === 'rest' ? 'rest' : 'training', openAt: hm_(x.openAt), closeAt: hm_(x.closeAt), wOpen: hm_(x.wOpen), wClose: hm_(x.wClose) }));
  } catch (e) { }
  return defaultWeek_();
}
/** 0 = Monday … 6 = Sunday */
function weekday_(date) { const p = date.split('-').map(Number); return (new Date(Date.UTC(p[0], p[1] - 1, p[2])).getUTCDay() + 6) % 7; }

/** Raw day records keyed by date (only dates with a Days row or legacy setting). */
const GRACE_MIN = 30; // minutes players may still answer after a scheduled close

function days_() {
  const m = {};
  const c = config_();
  const cd = c['Control date'];
  const legacyDate = cd instanceof Date ? day_(cd) : String(cd || '').slice(0, 10);
  const mode = String(c['Day mode'] || 'training');
  if (/^\d{4}-\d{2}-\d{2}$/.test(legacyDate) && (mode === 'rpe' || mode === 'rest')) {
    m[legacyDate] = { type: mode === 'rest' ? 'rest' : 'training', manual: mode === 'rpe' ? 'open' : '', openAt: '', closeAt: '', wOpen: '', wClose: '', updated: null, by: 'v0.4', legacy: true };
  }
  rows_(SHEETS.days).forEach(r => {
    const d = day_(r[0]);
    if (!d) return;
    m[d] = {
      type: r[1] === 'rest' ? 'rest' : 'training',
      manual: r[2] === 'open' || r[2] === 'closed' ? r[2] : '',
      openAt: hm_(r[5]), closeAt: hm_(r[6]), wOpen: hm_(r[7]), wClose: hm_(r[8]),
      updated: r[3] instanceof Date ? r[3].getTime() : null,
      by: String(r[4] || '')
    };
  });
  Object.defineProperty(m, '__week', { value: weekPlan_(), enumerable: false });
  Object.defineProperty(m, '__today', { value: day_(), enumerable: false });
  Object.defineProperty(m, '__now', { value: nowHm_(), enumerable: false });
  return m;
}

function rawDay_(date, map) {
  if (map[date]) return Object.assign({ source: map[date].legacy ? 'legacy' : 'custom' }, map[date]);
  const w = (map.__week || weekPlan_())[weekday_(date)];
  const off = w.type === 'rest';
  return { type: w.type, manual: '', openAt: off ? '' : w.openAt, closeAt: off ? '' : w.closeAt, wOpen: off ? '' : (w.wOpen || ''), wClose: off ? '' : (w.wClose || ''), updated: null, by: '', source: 'default' };
}

/** Effective day: {type, rpe:'not_released'|'open'|'closed', manual, openAt, closeAt, source, next} */
function dayInfo_(date, map) {
  map = map || days_();
  const r = rawDay_(date, map), today = map.__today || day_(), now = map.__now || nowHm_();
  let rpe = 'not_released';
  if (r.type === 'training') {
    if (date < today) rpe = r.manual || r.openAt ? 'closed' : 'not_released';
    else if (date === today) {
      if (r.manual === 'closed' || (r.closeAt && now >= r.closeAt && (r.manual === 'open' || (r.openAt && now >= r.openAt)))) rpe = 'closed';
      else if (r.manual === 'open' || (r.openAt && now >= r.openAt)) rpe = 'open';
    }
  }
  // Wellness: open from wOpen (or midnight) until wClose, and always ends once RPE is released.
  let wellness = 'closed';
  if (r.type === 'training') {
    if (date > today) wellness = 'not_open';
    else if (date === today && rpe === 'not_released') {
      if (r.wClose && now >= r.wClose) wellness = 'closed';
      else if (r.wOpen && now < r.wOpen) wellness = 'not_open';
      else wellness = 'open';
    }
  }
  // Extra time: after a scheduled close, players can still send their answer for GRACE_MIN minutes.
  // Not after staff close RPE by hand, and not once RPE is released (that ends the morning check-in).
  const wLate = r.type === 'training' && date === today && rpe === 'not_released' && wellness === 'closed'
    && !!r.wClose && now >= r.wClose && now < hmAdd_(r.wClose, GRACE_MIN);
  const rLate = r.type === 'training' && date === today && rpe === 'closed' && r.manual !== 'closed'
    && !!r.closeAt && now >= r.closeAt && now < hmAdd_(r.closeAt, GRACE_MIN);
  return {
    type: r.type, rpe: rpe, manual: r.manual, openAt: r.openAt, closeAt: r.closeAt, source: r.source, updated: r.updated, by: r.by,
    wOpen: r.wOpen || '', wClose: r.wClose || '', wellness: wellness,
    wLate: wLate, rLate: rLate, wLateUntil: wLate ? hmAdd_(r.wClose, GRACE_MIN) : '', rLateUntil: rLate ? hmAdd_(r.closeAt, GRACE_MIN) : '',
    // what happens next today, for "opens automatically at 12:30" hints
    next: date === today && r.type === 'training'
      ? (rpe === 'not_released' && r.openAt && now < r.openAt ? { action: 'open', at: r.openAt }
        : rpe === 'open' && r.closeAt && now < r.closeAt ? { action: 'close', at: r.closeAt } : null)
      : null
  };
}

/** Save a day's plan/controls. patch: {type, manual, openAt, closeAt}. Caller must hold the script lock. */
function writeDay_(date, patch, by) {
  const s = ensureSheet_(SHEETS.days, DAY_HEADERS);
  if (s.getLastColumn() < DAY_HEADERS.length) s.getRange(1, 1, 1, DAY_HEADERS.length).setValues([DAY_HEADERS]);
  const map = days_();
  const base = rawDay_(date, map);
  const cur = {
    type: patch.type !== undefined ? patch.type : base.type,
    manual: patch.manual !== undefined ? patch.manual : (base.source === 'legacy' ? base.manual : base.manual || ''),
    openAt: patch.openAt !== undefined ? hm_(patch.openAt) : base.openAt,
    closeAt: patch.closeAt !== undefined ? hm_(patch.closeAt) : base.closeAt,
    wOpen: patch.wOpen !== undefined ? hm_(patch.wOpen) : (base.wOpen || ''),
    wClose: patch.wClose !== undefined ? hm_(patch.wClose) : (base.wClose || '')
  };
  if (cur.type === 'rest') { cur.manual = ''; }
  const vals = s.getDataRange().getValues();
  const i = vals.findIndex((r, k) => k > 0 && day_(r[0]) === date);
  const row = i < 0 ? Math.max(s.getLastRow(), 1) + 1 : i + 1;
  s.getRange(row, 1).setNumberFormat('@');
  s.getRange(row, 6, 1, 4).setNumberFormat('@');
  s.getRange(row, 1, 1, 9).setValues([[date, cur.type, cur.manual, new Date(), by || '', cur.openAt, cur.closeAt, cur.wOpen, cur.wClose]]);
  const eff = dayInfo_(date, days_());
  // Keep v0.4 Settings in step for today so a rollback to v0.4 behaves the same.
  if (date === day_()) {
    setSetting_('Control date', date, true);
    setSetting_('Day mode', eff.type === 'rest' ? 'rest' : eff.rpe === 'open' ? 'rpe' : 'training');
  }
  return eff;
}

function deleteDay_(date) {
  const s = db_().getSheetByName(SHEETS.days);
  if (!s) return;
  const vals = s.getDataRange().getValues();
  for (let k = vals.length - 1; k > 0; k--) if (day_(vals[k][0]) === date) s.deleteRow(k + 1);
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
