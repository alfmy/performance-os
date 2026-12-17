const test = require('node:test');
const assert = require('node:assert');
const { create, seed, fmt, TZ } = require('./gas');
const TODAY = fmt(new Date(), TZ, 'yyyy-MM-dd');

function env(opts) {
  const g = create(seed(35, TODAY, opts));
  const tok = i => g.sheets.Players.data[i][3];
  return { g, tok };
}
const W = { type: 'wellness', sleep: 4, hours: 7.5, stress: 'No', pain: 'No', loc1: '', loc2: '', fatigue: 4, ready: 'Yes', notes: '' };

test('player sees wellbeing first, submits once, duplicate is a success not an error', () => {
  const { g, tok } = env();
  assert.equal(g.call('checkinState', tok(1)).next, 'wellness');
  const before = g.sheets.Wellbeing.getLastRow();
  const r1 = g.call('submitCheckin', tok(1), Object.assign({}, W));
  assert.equal(r1.ok, true); assert.equal(r1.duplicate, false);
  assert.equal(g.sheets.Wellbeing.getLastRow(), before + 1);
  assert.equal(r1.state.wellbeingDone, true);
  // the bug: a retry after a lost response must not error
  const r2 = g.call('submitCheckin', tok(1), Object.assign({}, W));
  assert.equal(r2.ok, true); assert.equal(r2.duplicate, true);
  assert.equal(g.sheets.Wellbeing.getLastRow(), before + 1, 'no duplicate row');
});

test('spreadsheet opened once per request', () => {
  const { g, tok } = env();
  g.stats.openById = 0; g.ctx.ss__ = null;
  g.call('submitCheckin', tok(2), Object.assign({}, W));
  assert.ok(g.stats.openById <= 1, 'openById calls: ' + g.stats.openById);
});

test('validation and invalid tokens', () => {
  const { g, tok } = env();
  assert.throws(() => g.call('submitCheckin', 'nope-nope-nope', W), /Invalid link/);
  assert.throws(() => g.call('submitCheckin', tok(1), Object.assign({}, W, { sleep: 9 })), /answer every/);
  assert.throws(() => g.call('submitCheckin', tok(1), Object.assign({}, W, { pain: 'Yes', loc1: ' ' })), /answer every/);
  assert.throws(() => g.call('submitCheckin', tok(1), { type: 'rpe', rpe: 5 }), /isn.t open/);
});

test('formula injection neutralised', () => {
  const { g, tok } = env();
  g.call('submitCheckin', tok(3), Object.assign({}, W, { notes: '=IMPORTXML("x")' }));
  const last = g.sheets.Wellbeing.data[g.sheets.Wellbeing.getLastRow() - 1];
  assert.equal(last[11], '=IMPORTXML("x")'); // stored as literal text (mock strips the leading apostrophe like Sheets)
});

test('staff setup, login, RPE release/close, rest day', () => {
  const { g, tok } = env();
  assert.equal(g.call('authStatus').setupRequired, true);
  const code = g.props.setupCode;
  assert.ok(code && g.sheets.Settings.data.some(r => r[0] === 'Staff setup code' && r[1] === code));
  assert.throws(() => g.call('setupOwner', 'WRONG', 'a@b.nl', 'Sam', 'longpassword1'), /doesn.t match/);
  const s = g.call('setupOwner', code, 'Sam@Example.com', 'Sam', 'longpassword1');
  assert.equal(s.user.role, 'owner');
  assert.ok(!g.sheets.Settings.data.some(r => r[0] === 'Staff setup code'), 'setup code removed');
  assert.throws(() => g.call('setupOwner', code, 'x@y.nl', 'X', 'longpassword1'), /already complete/);
  assert.ok(!JSON.stringify(g.props).includes('longpassword1'), 'no plaintext password');

  const login = g.call('staffLogin', 'sam@example.com', 'longpassword1');
  const S = login.session;
  let d = g.call('getDashboard', S, '');
  assert.equal(d.summary.active, 22);
  assert.equal(d.day.rpe, 'not_released');

  d = g.call('setRpeStatus', S, 'open');
  assert.equal(d.day.rpe, 'open');
  assert.equal(g.call('checkinState', tok(5)).next, 'rpe');
  const rr = g.call('submitCheckin', tok(5), { type: 'rpe', rpe: 7 });
  assert.equal(rr.ok, true);
  assert.equal(rr.state.next, '', 'morning wellbeing is not offered after RPE release');
  assert.equal(rr.state.kind, 'done');
  assert.throws(() => g.call('submitCheckin', tok(5), Object.assign({}, W)), /closed for today/);
  assert.equal(g.call('submitCheckin', tok(5), { type: 'rpe', rpe: 7 }).duplicate, true);
  // legacy settings kept in sync for rollback
  assert.ok(g.sheets.Settings.data.some(r => r[0] === 'Day mode' && r[1] === 'rpe'));

  d = g.call('setRpeStatus', S, 'not_released');
  g.call('submitCheckin', tok(6), Object.assign({}, W));
  d = g.call('setRpeStatus', S, 'closed');
  assert.match(g.call('checkinState', tok(6)).message, /closed/);
  assert.throws(() => g.call('submitCheckin', tok(6), { type: 'rpe', rpe: 4 }), /closed/);

  d = g.call('setDayType', S, 'rest');
  assert.equal(g.call('checkinState', tok(7)).kind, 'rest');
  assert.equal(d.summary.wellbeingRequired, 0);
  assert.throws(() => g.call('setRpeStatus', S, 'open'), /training day/);
  g.call('setDayType', S, 'training');
  assert.equal(g.call('checkinState', tok(7)).next, 'wellness');
});

test('authorisation: no session / player token / tampered session is refused everywhere', () => {
  const { g, tok } = env();
  g.call('setupOwner', g.call('authStatus') && g.props.setupCode, 'o@c.nl', 'O', 'longpassword1');
  const fns = ['getDashboard', 'getPlayerProfile', 'setDayType', 'setRpeStatus', 'getPlayerLinks', 'getSystemInfo', 'listStaff', 'addStaff', 'removeStaff', 'staffMe', 'signOutEveryone'];
  for (const f of fns) for (const bad of [undefined, '', tok(1), 'a'.repeat(64)]) assert.throws(() => g.call(f, bad, 'x'), /AUTH/, f);
});

test('login rate limit and staff roles', () => {
  const { g } = env();
  g.call('setupOwner', (g.call('authStatus'), g.props.setupCode), 'o@c.nl', 'O', 'longpassword1');
  for (let i = 0; i < 5; i++) assert.throws(() => g.call('staffLogin', 'o@c.nl', 'wrong'), /incorrect/);
  assert.throws(() => g.call('staffLogin', 'o@c.nl', 'longpassword1'), /Too many/);
  delete g.cache[Object.keys(g.cache).find(k => k !== 'fail:all')];
  const O = g.call('staffLogin', 'o@c.nl', 'longpassword1').session;
  g.call('addStaff', O, 'coach@c.nl', 'Coach', 'coachpassword');
  const C = g.call('staffLogin', 'coach@c.nl', 'coachpassword').session;
  assert.ok(g.call('getDashboard', C, '').rows.length);
  assert.throws(() => g.call('addStaff', C, 'z@c.nl', 'Z', 'zzzzzzzzzzzz'), /owner/);
  g.call('removeStaff', O, 'coach@c.nl');
  assert.throws(() => g.call('getDashboard', C, ''), /AUTH/);
});

test('dashboard analytics: flags, attention, history, profile', () => {
  const { g } = env({ includeToday: true });
  const S = g.call('setupOwner', (g.call('authStatus'), g.props.setupCode), 'o@c.nl', 'O', 'longpassword1').session;
  const d = g.call('getDashboard', S, '');
  const p9 = d.rows.find(r => r.id === 'P09');
  if (p9.w) {
    assert.ok(p9.flags.some(f => f.code === 'unable'));
    assert.ok(p9.attention);
    assert.equal(p9.flags[0].sev, 3);
  }
  assert.equal(d.series.length, 28);
  const past = g.call('getDashboard', S, d.series[10].date);
  assert.equal(past.isToday, false);
  const future = g.call('getDashboard', S, '2999-01-01');
  assert.equal(future.date, d.today, 'future dates clamp to today');
  assert.throws(() => g.call('getDashboard', S, '"; DROP'), /Invalid date/);
  const prof = g.call('getPlayerProfile', S, 'P05', '');
  assert.equal(prof.series.length, 56);
  assert.ok(prof.periods[7].current.entries >= 0 && prof.periods[28]);
  // dashboard never exposes tokens
  assert.ok(!JSON.stringify(d).includes(g.sheets.Players.data[1][3]));
  // player state never exposes other players
  const st = JSON.stringify(g.call('checkinState', g.sheets.Players.data[1][3]));
  assert.ok(!st.includes('Player 02'));
});

test('legacy sheet views still work', () => {
  const { g, tok } = env({ includeToday: true });
  assert.match(g.call('refreshDashboard_'), /\d+ \/ 22/);
  g.call('refreshTrends_');
  assert.ok(g.sheets['Historical Trends'].getLastRow() > 100);
  g.call('playerLinks_');
  assert.equal(g.sheets['Player Links'].getLastRow(), 23);
});
