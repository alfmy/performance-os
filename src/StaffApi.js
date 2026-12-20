/**
 * Practitioner API. Every public function starts with requireStaff_(session).
 */

function loadAll_() {
  const players = players_().filter(p => p.active);
  return { players: players, W: index_(wellbeingRows_()), R: index_(rpeRows_()), days: days_() };
}

function validDate_(d) {
  if (d === undefined || d === null || d === '') return day_();
  if (typeof d !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(d)) throw Error('Invalid date');
  return d > day_() ? day_() : d;
}

/** Public (staff): everything the dashboard needs for one date. */
function getDashboard(session, date) {
  const me = requireStaff_(session);
  return dashView_(me, validDate_(date), loadAll_(), day_());
}

/** Public (staff): several past days in one go (one read of the sheets), so moving back through days is instant. */
function getDashboards(session, dates) {
  const me = requireStaff_(session);
  if (!Array.isArray(dates) || dates.length > 14) throw Error('Ask for at most 14 days.');
  const a = loadAll_(), today = day_();
  return dates.map(d => dashView_(me, validDate_(d), a, today));
}

function dashView_(me, date, a, today) {
  const view = buildDay_(date, a.players, a.W, a.R, a.days);
  const prev7 = squadSeries_(addDays_(date, -1), 7, a.players, a.W, a.R, a.days);
  view.summary.avgRpe7 = round1_(mean_(prev7.map(x => x.avgRpe)));
  view.series = squadSeries_(date, 28, a.players, a.W, a.R, a.days);
  view.grid = squadGrid_(date, 14, a.players, a.W, a.R, a.days);
  view.today = today;
  view.isToday = date === today;
  let first = today;
  a.W.forEach(w => { if (w.date < first) first = w.date; });
  view.firstDate = first;
  view.user = publicUser_(me);
  view.version = APP_VERSION;
  return view;
}

/** Public (staff): the 7 days up to `date`, every player's answers, for the weekly CSV and printed report. */
function exportWeek(session, date) {
  const me = requireStaff_(session);
  date = validDate_(date);
  const a = loadAll_(), out = { from: addDays_(date, -6), to: date, days: [], rows: [] };
  out.grid = squadGrid_(date, 7, a.players, a.W, a.R, a.days);
  for (let i = 6; i >= 0; i--) {
    const d = addDays_(date, -i), v = buildDay_(d, a.players, a.W, a.R, a.days), type = out.grid.types[6 - i];
    out.days.push({ date: d, type: type, summary: v.summary });
    v.rows.forEach(r => {
      if (!r.w && r.rpe === null && (!r.missingW || type === 'rest')) return; // a day off: nothing to report
      out.rows.push({ date: d, id: r.id, name: r.name, w: r.w, rpe: r.rpe, z: r.z.total, missing: !r.w && r.missingW,
        late: [r.lateW ? 'Wellbeing' : '', r.lateR ? 'RPE' : ''].filter(Boolean),
        status: !r.w && r.rpe === null ? 'miss' : status_(r.flags), flags: r.flags.filter(f => f.sev >= 2 && f.code !== 'unable').map(f => f.label) });
    });
  }
  audit_(me.email, 'Exported week', out.from + ' to ' + out.to);
  return out;
}

/** Public (staff): individual player profile. */
function getPlayerProfile(session, id, date) {
  requireStaff_(session);
  date = validDate_(date);
  const a = loadAll_();
  const p = players_().find(x => x.id === String(id));
  if (!p) throw Error('Player not found');
  return buildProfile_(p, date, a.W, a.R, a.days);
}

/** Public (staff): training / rest for today. */
function setDayType(session, type) {
  const me = requireStaff_(session);
  if (type !== 'training' && type !== 'rest') throw Error('Invalid day type');
  const lock = LockService.getScriptLock(); lock.waitLock(20000);
  try { writeDay_(day_(), { type: type }, me.email); } finally { lock.releaseLock(); }
  audit_(me.email, type === 'rest' ? 'Set rest day' : 'Set training day', day_());
  return getDashboard(session, day_());
}

/** Public (staff): read-only. Today's dashboard as it would look with the other day type,
 *  so the Training / Rest switch can show the result at once while the real change saves. */
function previewDayType(session, type) {
  const me = requireStaff_(session);
  if (type !== 'training' && type !== 'rest') throw Error('Invalid day type');
  const a = loadAll_(), today = day_();
  const cur = rawDay_(today, a.days);
  a.days[today] = { type: type, manual: type === 'rest' ? '' : cur.manual, openAt: cur.openAt, closeAt: cur.closeAt, wOpen: cur.wOpen || '', wClose: cur.wClose || '', updated: cur.updated, by: cur.by };
  return dashView_(me, today, a, today);
}

/** Public (staff): release / close / reset RPE for today (overrides the schedule). */
function setRpeStatus(session, status) {
  const me = requireStaff_(session);
  if (['open', 'closed', 'not_released'].indexOf(status) < 0) throw Error('Invalid RPE status');
  const lock = LockService.getScriptLock(); lock.waitLock(20000);
  try {
    const date = day_(), info = dayInfo_(date), now = nowHm_();
    if (info.type === 'rest' && status === 'open') throw Error('Switch to a training day before releasing RPE.');
    const patch = { manual: status === 'not_released' ? '' : status };
    // Reopening after the scheduled close time: drop today's close time so it stays open.
    if (status === 'open' && info.closeAt && now >= info.closeAt) patch.closeAt = '';
    // Reset: clear any scheduled time that has already passed.
    if (status === 'not_released') { if (info.openAt && now >= info.openAt) patch.openAt = ''; if (info.closeAt && now >= info.closeAt) patch.closeAt = ''; }
    writeDay_(date, patch, me.email);
  } finally { lock.releaseLock(); }
  audit_(me.email, { open: 'Released RPE', closed: 'Closed RPE', not_released: 'Reset RPE' }[status], day_());
  // Tell players straight away rather than at the next 5-minute check. Never block the release on it.
  if (status === 'open') { try { pushReminders(); } catch (e) { audit_('system', 'Reminder error', String(e.message || e).slice(0, 200)); } }
  return getDashboard(session, day_());
}

/* ---------- Planning ---------- */

function cleanPlanDay_(d) {
  d = d || {};
  const type = d.type === 'rest' ? 'rest' : 'training';
  const t = k => type === 'rest' ? '' : hm_(d[k]);
  const openAt = t('openAt'), closeAt = t('closeAt'), wOpen = t('wOpen'), wClose = t('wClose');
  if ([['openAt', openAt], ['closeAt', closeAt], ['wOpen', wOpen], ['wClose', wClose]].some(([k, v]) => type !== 'rest' && d[k] && !v)) throw Error('Use times like 12:30.');
  if (openAt && closeAt && closeAt <= openAt) throw Error('RPE must close after it opens.');
  if (wOpen && wClose && wClose <= wOpen) throw Error('Wellness must close after it opens.');
  if (wOpen && openAt && openAt <= wOpen) throw Error('Wellness must open before RPE opens.');
  return { type: type, openAt: openAt, closeAt: closeAt, wOpen: wOpen, wClose: wClose };
}

/** Public (staff): weekly default + the next `days` days. */
const PLAN_DAYS_ = 366; // the Plan calendar looks a year ahead
function getPlan(session, days) {
  requireStaff_(session);
  days = Math.min(Math.max(Number(days) || 28, 7), 400);
  const map = days_(), today = day_(), out = [];
  for (let i = 0; i < days; i++) {
    const d = addDays_(today, i), info = dayInfo_(d, map);
    out.push({ date: d, type: info.type, openAt: info.openAt, closeAt: info.closeAt, wOpen: info.wOpen, wClose: info.wClose, wellness: info.wellness, source: info.source, rpe: info.rpe, manual: info.manual });
  }
  return { week: weekPlan_(), days: out, today: today, now: nowHm_() };
}

/** Public (staff): set the weekly default (index 0 = Monday). */
function saveWeekPlan(session, week) {
  const me = requireStaff_(session);
  if (!Array.isArray(week) || week.length !== 7) throw Error('Invalid weekly plan');
  const clean = week.map(cleanPlanDay_);
  PropertiesService.getScriptProperties().setProperty('weekPlan', JSON.stringify(clean));
  try { rearmReminders_(); } catch (e) { console.error(e); }
  audit_(me.email, 'Updated weekly plan', clean.map(x => x.type === 'rest' ? 'Rest' : 'W ' + (x.wOpen || '-') + '/' + (x.wClose || '-') + ' RPE ' + (x.openAt || '-') + '/' + (x.closeAt || '-')).join(' | '));
  return getPlan(session, PLAN_DAYS_);
}

/** Public (staff): plan one day (today or later). Passing null resets it to the weekly default. */
function savePlanDay(session, date, plan) {
  const me = requireStaff_(session);
  if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date) || date < day_()) throw Error('Choose today or a future date.');
  const lock = LockService.getScriptLock(); lock.waitLock(20000);
  try {
    if (plan === null) {
      if (date === day_()) writeDay_(date, cleanPlanDay_(weekPlan_()[weekday_(date)]), me.email);
      else deleteDay_(date);
    } else {
      writeDay_(date, cleanPlanDay_(plan), me.email);
    }
  } finally { lock.releaseLock(); }
  if (date === day_()) { try { rearmReminders_(); } catch (e) { console.error(e); } }
  audit_(me.email, 'Planned day', date + ' ' + JSON.stringify(plan));
  return getPlan(session, PLAN_DAYS_);
}

/** Where player links point: the standalone app if configured, otherwise this script. */
function appUrl_() {
  const u = String(PropertiesService.getScriptProperties().getProperty('appUrl') || '');
  return /^https:\/\/[^\s"<>]+$/.test(u) ? u.replace(/[?#].*$/, '') : '';
}
function playerUrl_(p) {
  const app = appUrl_();
  return app ? app + '?p=' + encodeURIComponent(p.token) : ScriptApp.getService().getUrl() + '?token=' + encodeURIComponent(p.token);
}

/** Public (staff): private player links. Staff-only because links are credentials. */
function getPlayerLinks(session) {
  const me = requireStaff_(session);
  audit_(me.email, 'Viewed player links', '');
  return players_().filter(p => p.active).map(p => ({ id: p.id, name: p.name, url: playerUrl_(p) }));
}

/* ---------- Squad management ---------- */

function newPlayerToken_() { return Utilities.base64EncodeWebSafe(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, randomToken_())).replace(/=+$/, '').slice(0, 32); }

function nextPlayerId_(ps) {
  let prefix = 'P', width = 2, max = 0;
  ps.forEach(p => { const m = p.id.match(/^(\D*)(\d+)$/); if (m) { prefix = m[1]; width = Math.max(width, m[2].length); max = Math.max(max, Number(m[2])); } });
  let id;
  do { max++; id = prefix + String(max).padStart(width, '0'); } while (ps.some(p => p.id === id));
  return id;
}

/** Public (staff): every player, active or not, with their link. */
function listPlayers(session) {
  const me = requireStaff_(session);
  audit_(me.email, 'Viewed player links', '');
  const push = pushCounts_();
  return players_().map(p => ({ id: p.id, name: p.name, active: p.active, url: p.active ? playerUrl_(p) : '', reminders: push[p.id] || 0 }));
}

/** Public (staff): add a player with a fresh private link. */
function addPlayer(session, name) {
  const me = requireStaff_(session);
  name = String(name || '').replace(/\s+/g, ' ').trim().slice(0, 60);
  if (!name) throw Error('Enter the player\u2019s name.');
  const lock = LockService.getScriptLock(); lock.waitLock(20000);
  let id;
  try {
    const ps = players_();
    if (ps.some(p => p.name.toLowerCase() === name.toLowerCase())) throw Error('A player with that name already exists.');
    id = nextPlayerId_(ps);
    sheet_(SHEETS.players).appendRow([id, safeText_(name), true, newPlayerToken_()]);
  } finally { lock.releaseLock(); }
  audit_(me.email, 'Player added', id + ' ' + name);
  return listPlayers(session);
}

// Paste a squad list: one name per line (from Excel, a team sheet or WhatsApp). Leading numbers,
// bullets and anything after a tab (e.g. shirt number columns) are stripped. Existing names are skipped.
function cleanNames_(list) {
  const seen = {}, out = [];
  (Array.isArray(list) ? list : String(list || '').split(/\r?\n/)).forEach(l => {
    const n = String(l || '').split('\t').filter(x => /[a-z]/i.test(x))[0] || '';
    const name = n.replace(/^[\s\d.)#*\-\u2022]+/, '').replace(/\s+/g, ' ').trim().slice(0, 60);
    if (name && !seen[name.toLowerCase()]) { seen[name.toLowerCase()] = 1; out.push(name); }
  });
  return out;
}

function addPlayers(session, list) {
  const me = requireStaff_(session);
  const names = cleanNames_(list);
  if (!names.length) throw Error('Paste at least one name.');
  if (names.length > 60) throw Error('Paste up to 60 names at a time.');
  const lock = LockService.getScriptLock(); lock.waitLock(20000);
  const added = [], skipped = [];
  try {
    const ps = players_(), have = {};
    ps.forEach(p => have[p.name.toLowerCase()] = 1);
    const rows = [];
    names.forEach(name => {
      if (have[name.toLowerCase()]) { skipped.push(name); return; }
      const id = nextPlayerId_(ps);
      ps.push({ id: id, name: name, active: true });
      rows.push([id, safeText_(name), true, newPlayerToken_()]);
      added.push(name); have[name.toLowerCase()] = 1;
    });
    if (rows.length) { const t = sheet_(SHEETS.players); t.getRange(t.getLastRow() + 1, 1, rows.length, 4).setValues(rows); }
  } finally { lock.releaseLock(); }
  if (added.length) audit_(me.email, 'Players imported', added.length + ': ' + added.join(', ').slice(0, 400));
  return { players: listPlayers(session), added: added, skipped: skipped };
}

function playerRow_(id) {
  const t = sheet_(SHEETS.players), vals = t.getDataRange().getValues();
  const i = vals.findIndex((r, k) => k > 0 && String(r[0]) === String(id));
  if (i < 0) throw Error('Player not found');
  return { t: t, row: i + 1, name: String(vals[i][1]) };
}

/** Public (staff): rename / switch a player on or off. History is always kept. */
function updatePlayer(session, id, patch) {
  const me = requireStaff_(session);
  patch = patch || {};
  const lock = LockService.getScriptLock(); lock.waitLock(20000);
  try {
    const r = playerRow_(id);
    if (patch.name !== undefined) {
      const name = String(patch.name || '').replace(/\s+/g, ' ').trim().slice(0, 60);
      if (!name) throw Error('Enter the player\u2019s name.');
      r.t.getRange(r.row, 2).setValue(safeText_(name));
    }
    if (patch.active !== undefined) r.t.getRange(r.row, 3).setValue(patch.active === true);
  } finally { lock.releaseLock(); }
  audit_(me.email, 'Player updated', id + ' ' + JSON.stringify(patch));
  return listPlayers(session);
}

/** Public (staff): switch several players on or off in one go (e.g. clearing test players). History is kept. */
function setPlayersActive(session, ids, active) {
  const me = requireStaff_(session);
  ids = (Array.isArray(ids) ? ids : []).map(String);
  if (!ids.length) throw Error('Select at least one player.');
  if (ids.length > 100) throw Error('Select up to 100 players at a time.');
  const want = {}; ids.forEach(id => want[id] = 1);
  const on = active === true, changed = [];
  const lock = LockService.getScriptLock(); lock.waitLock(20000);
  try {
    const t = sheet_(SHEETS.players), vals = t.getDataRange().getValues();
    const col = vals.map((r, k) => {
      if (k > 0 && want[String(r[0])] && (r[2] === true) !== on) { changed.push(String(r[1] || r[0])); return [on]; }
      return [r[2]];
    });
    if (changed.length) t.getRange(1, 3, col.length, 1).setValues(col);
  } finally { lock.releaseLock(); }
  if (changed.length) audit_(me.email, on ? 'Players switched on' : 'Players switched off', changed.join(', '));
  return { players: listPlayers(session), changed: changed.length };
}

/** Public (staff): cancel a player's link and issue a new one (e.g. a link was forwarded). */
function resetPlayerLink(session, id) {
  const me = requireStaff_(session);
  const lock = LockService.getScriptLock(); lock.waitLock(20000);
  try { const r = playerRow_(id); r.t.getRange(r.row, 4).setValue(newPlayerToken_()); } finally { lock.releaseLock(); }
  audit_(me.email, 'Player link reset', id);
  return listPlayers(session);
}

/** Public (owner): point player links at the standalone app ('' = back to the script URL). */
function setAppUrl(session, url) {
  const me = requireStaff_(session, true);
  url = String(url || '').trim();
  if (url && !/^https:\/\/[^\s"<>]+$/.test(url)) throw Error('Enter a full https:// address.');
  PropertiesService.getScriptProperties().setProperty('appUrl', url);
  audit_(me.email, 'Set app URL', url);
  return appUrl_();
}

/** Public (staff): read-only health check of the database. */
function getSystemInfo(session) {
  requireStaff_(session);
  const ps = players_();
  return {
    version: APP_VERSION,
    appUrl: appUrl_(),
    timezone: tz_(),
    players: ps.length,
    activePlayers: ps.filter(p => p.active).length,
    weakTokens: ps.filter(p => p.active && p.token.length < 20).length,
    wellbeingRows: Math.max(sheet_(SHEETS.wellbeing).getLastRow() - 1, 0),
    rpeRows: Math.max(sheet_(SHEETS.rpe).getLastRow() - 1, 0)
  };
}

/* ---------- Corrections (owner and admins) ----------
   A player tapped the wrong button. Every change is written to the Audit log with the old answer. */

/** Public (admin): change a player's RPE for a day. */
function correctRpe(session, id, date, rpe) {
  const me = requireStaff_(session, 'admin');
  date = validDate_(date);
  if (!Number.isInteger(rpe) || rpe < 1 || rpe > 10) throw Error('Choose a score from 1 to 10.');
  const lock = LockService.getScriptLock(); lock.waitLock(20000);
  let old;
  try {
    const s = sheet_(SHEETS.rpe), vals = s.getDataRange().getValues();
    let row = -1;
    for (let k = vals.length - 1; k > 0; k--) if (String(vals[k][2]) === String(id) && day_(vals[k][1]) === date) { row = k; break; }
    if (row < 0) throw Error('No RPE from this player on that day.');
    old = vals[row][3];
    s.getRange(row + 1, 4).setValue(rpe);
    SpreadsheetApp.flush();
  } finally { lock.releaseLock(); }
  audit_(me.email, 'Corrected RPE', id + ' ' + date + ': ' + old + ' \u2192 ' + rpe);
  try { props_().setProperty('overview_dirty', '1'); } catch (e) {}
  return getPlayerProfile(session, id, date);
}

/** Public (admin): clear a player's wellbeing for today so they can fill it in again. The old answer goes to the Audit log. */
function redoWellbeing(session, id) {
  const me = requireStaff_(session, 'admin');
  const date = day_();
  const lock = LockService.getScriptLock(); lock.waitLock(20000);
  let old;
  try {
    const s = sheet_(SHEETS.wellbeing), vals = s.getDataRange().getValues();
    let row = -1;
    for (let k = vals.length - 1; k > 0; k--) if (String(vals[k][2]) === String(id) && day_(vals[k][1]) === date) { row = k; break; }
    if (row < 0) throw Error('No check-in from this player today.');
    old = vals[row].map(v => v instanceof Date ? Utilities.formatDate(v, tz_(), 'yyyy-MM-dd HH:mm') : v);
    s.deleteRow(row + 1);
    SpreadsheetApp.flush();
  } finally { lock.releaseLock(); }
  audit_(me.email, 'Cleared wellbeing so the player can redo it', id + ' ' + date + ' old answer: ' + JSON.stringify(old));
  try { props_().setProperty('overview_dirty', '1'); } catch (e) {}
  return getPlayerProfile(session, id, date);
}

/**
 * Public (owner or admin): add past check-ins from an export of the old system, a chunk at a time.
 * rows: [{ id, date: 'yyyy-MM-dd', sleep, hours, fatigue, rpe }] (any of the four may be empty).
 * Only days before today; a day the player already has an answer for is left alone (no duplicates).
 * Stress, pain and "able to train" weren't in the old export, so they stay empty and never raise flags.
 */
function importHistory(session, rows) {
  const me = requireStaff_(session, 'admin');
  if (!Array.isArray(rows) || rows.length > 250) throw Error('Send at most 250 rows at a time.');
  const today = day_(), ids = new Set(players_().map(p => String(p.id)));
  const n = (v, lo, hi, step) => { if (v === '' || v === null || v === undefined) return ''; const x = Number(v); return isFinite(x) && x >= lo && x <= hi && Math.round(x / step) * step === x ? x : null; };
  const out = { wellbeing: 0, rpe: 0, skipped: 0 };
  const lock = LockService.getScriptLock(); lock.waitLock(30000);
  try {
    const W = new Set(wellbeingRows_().map(r => r.id + '|' + r.date)), R = new Set(rpeRows_().map(r => r.id + '|' + r.date));
    const addW = [], addR = [];
    rows.forEach(r => {
      const id = String(r && r.id || ''), date = String(r && r.date || '');
      if (!ids.has(id) || !/^\d{4}-\d{2}-\d{2}$/.test(date) || date >= today || day_(date) !== date) { out.skipped++; return; }
      const sleep = n(r.sleep, 1, 5, 1), hours = n(r.hours, 0, 16, 0.25), fatigue = n(r.fatigue, 1, 5, 1), rpe = n(r.rpe, 1, 10, 0.5);
      if ([sleep, hours, fatigue, rpe].some(x => x === null)) { out.skipped++; return; }
      const [y, m, d] = date.split('-').map(Number), at = new Date(y, m - 1, d, 8, 0);
      if (sleep !== '' || hours !== '' || fatigue !== '') {
        if (W.has(id + '|' + date)) out.skipped++;
        else { W.add(id + '|' + date); addW.push([at, date, id, sleep, hours, '', '', '', '', fatigue, '', '', '', 'Imported']); }
      }
      if (rpe !== '') {
        if (R.has(id + '|' + date)) out.skipped++;
        else { R.add(id + '|' + date); addR.push([at, date, id, rpe, '', 'Imported']); }
      }
    });
    const put = (name, add, srcCol) => {
      if (!add.length) return;
      const s = sheet_(name);
      if (s.getRange(1, srcCol).getValue() !== 'Source') s.getRange(1, srcCol).setValue('Source');
      s.getRange(s.getLastRow() + 1, 1, add.length, add[0].length).setValues(add);
    };
    put(SHEETS.wellbeing, addW, 14); put(SHEETS.rpe, addR, 6);
    out.wellbeing = addW.length; out.rpe = addR.length;
    SpreadsheetApp.flush();
  } finally { lock.releaseLock(); }
  if (out.wellbeing || out.rpe) {
    audit_(me.email, 'Imported past check-ins', out.wellbeing + ' wellbeing, ' + out.rpe + ' RPE, ' + out.skipped + ' skipped');
    try { props_().setProperty('overview_dirty', '1'); } catch (e) {}
  }
  return out;
}
