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
  try {
    const patch = { type: type };
    if (type === 'rest') patch.rpe = 'not_released';
    writeDay_(day_(), patch, me.email);
  } finally { lock.releaseLock(); }
  audit_(me.email, type === 'rest' ? 'Set rest day' : 'Set training day', day_());
  return getDashboard(session, day_());
}

/** Public (staff): release / close / reset RPE for today. */
function setRpeStatus(session, status) {
  const me = requireStaff_(session);
  if (['open', 'closed', 'not_released'].indexOf(status) < 0) throw Error('Invalid RPE status');
  const lock = LockService.getScriptLock(); lock.waitLock(20000);
  try {
    const date = day_();
    if (dayInfo_(date).type === 'rest' && status === 'open') throw Error('Switch to a training day before releasing RPE.');
    writeDay_(date, { rpe: status }, me.email);
  } finally { lock.releaseLock(); }
  audit_(me.email, { open: 'Released RPE', closed: 'Closed RPE', not_released: 'Reset RPE' }[status], day_());
  return getDashboard(session, day_());
}

/** Public (staff): private player links. Staff-only because links are credentials. */
function getPlayerLinks(session) {
  const me = requireStaff_(session);
  const url = ScriptApp.getService().getUrl();
  audit_(me.email, 'Viewed player links', '');
  return players_().filter(p => p.active).map(p => ({ id: p.id, name: p.name, url: url + '?token=' + encodeURIComponent(p.token) }));
}

/** Public (staff): read-only health check of the database. */
function getSystemInfo(session) {
  requireStaff_(session);
  const ps = players_();
  return {
    version: APP_VERSION,
    timezone: tz_(),
    players: ps.length,
    activePlayers: ps.filter(p => p.active).length,
    weakTokens: ps.filter(p => p.active && p.token.length < 20).length,
    wellbeingRows: Math.max(sheet_(SHEETS.wellbeing).getLastRow() - 1, 0),
    rpeRows: Math.max(sheet_(SHEETS.rpe).getLastRow() - 1, 0)
  };
}
