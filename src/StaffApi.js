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
  date = validDate_(date);
  const a = loadAll_();
  const today = day_();
  const view = buildDay_(date, a.players, a.W, a.R, a.days);
  const prev7 = squadSeries_(addDays_(date, -1), 7, a.players, a.W, a.R, a.days);
  view.summary.avgRpe7 = round1_(mean_(prev7.map(x => x.avgRpe)));
  view.series = squadSeries_(date, 28, a.players, a.W, a.R, a.days);
  view.today = today;
  view.isToday = date === today;
  let first = today;
  a.W.forEach(w => { if (w.date < first) first = w.date; });
  view.firstDate = first;
  view.user = publicUser_(me);
  view.version = APP_VERSION;
  return view;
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
  return getDashboard(session, day_());
}

/* ---------- Planning ---------- */

function cleanPlanDay_(d) {
  d = d || {};
  const type = d.type === 'rest' ? 'rest' : 'training';
  const openAt = type === 'rest' ? '' : hm_(d.openAt), closeAt = type === 'rest' ? '' : hm_(d.closeAt);
  if ((d.openAt && !openAt) || (d.closeAt && !closeAt)) throw Error('Use times like 12:30.');
  if (openAt && closeAt && closeAt <= openAt) throw Error('RPE must close after it opens.');
  return { type: type, openAt: openAt, closeAt: closeAt };
}

/** Public (staff): weekly default + the next `days` days. */
function getPlan(session, days) {
  requireStaff_(session);
  days = Math.min(Math.max(Number(days) || 28, 7), 70);
  const map = days_(), today = day_(), out = [];
  for (let i = 0; i < days; i++) {
    const d = addDays_(today, i), info = dayInfo_(d, map);
    out.push({ date: d, type: info.type, openAt: info.openAt, closeAt: info.closeAt, source: info.source, rpe: info.rpe, manual: info.manual });
  }
  return { week: weekPlan_(), days: out, today: today, now: nowHm_() };
}

/** Public (staff): set the weekly default (index 0 = Monday). */
function saveWeekPlan(session, week) {
  const me = requireStaff_(session);
  if (!Array.isArray(week) || week.length !== 7) throw Error('Invalid weekly plan');
  const clean = week.map(cleanPlanDay_);
  PropertiesService.getScriptProperties().setProperty('weekPlan', JSON.stringify(clean));
  audit_(me.email, 'Updated weekly plan', clean.map(x => x.type === 'rest' ? 'Rest' : (x.openAt || '-') + '/' + (x.closeAt || '-')).join(' '));
  return getPlan(session);
}

/** Public (staff): plan one day (today or later). Passing null resets it to the weekly default. */
function savePlanDay(session, date, plan) {
  const me = requireStaff_(session);
  if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date) || date < day_()) throw Error('Choose today or a future date.');
  const lock = LockService.getScriptLock(); lock.waitLock(20000);
  try {
    if (plan === null) {
      if (date === day_()) { const p = cleanPlanDay_(weekPlan_()[weekday_(date)]); writeDay_(date, { type: p.type, openAt: p.openAt, closeAt: p.closeAt }, me.email); }
      else deleteDay_(date);
    } else {
      const p = cleanPlanDay_(plan);
      writeDay_(date, { type: p.type, openAt: p.openAt, closeAt: p.closeAt }, me.email);
    }
  } finally { lock.releaseLock(); }
  audit_(me.email, 'Planned day', date + ' ' + JSON.stringify(plan));
  return getPlan(session);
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
