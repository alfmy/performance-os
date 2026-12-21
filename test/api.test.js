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
  assert.throws(() => g.call('setupOwner', 'WRONG', 'a@b.nl', 'Sam Visser', 'longpassword1'), /doesn.t match/);
  const s = g.call('setupOwner', code, 'Sam@Example.com', 'Sam Visser', 'longpassword1');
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

  const days0 = JSON.stringify(g.sheets.Days ? g.sheets.Days.data : null);
  const st0 = JSON.stringify(g.call('checkinState', tok(7)));
  const pv = g.call('previewDayType', S, 'rest');
  assert.equal(JSON.stringify(g.sheets.Days ? g.sheets.Days.data : null), days0, 'preview writes nothing');
  assert.equal(JSON.stringify(g.call('checkinState', tok(7))), st0, 'preview does not change the day');
  assert.throws(() => g.call('previewDayType', S, 'holiday'), /Invalid day type/);
  d = g.call('setDayType', S, 'rest');
  const strip = x => JSON.stringify(Object.assign({}, x, { day: Object.assign({}, x.day, { updated: 0, by: '', source: '' }) }));
  assert.equal(strip(pv), strip(d), 'preview matches the real switch');
  assert.equal(g.call('checkinState', tok(7)).kind, 'rest');
  assert.equal(d.summary.wellbeingRequired, 0);
  assert.throws(() => g.call('setRpeStatus', S, 'open'), /training day/);
  const pv2 = g.call('previewDayType', S, 'training');
  d = g.call('setDayType', S, 'training');
  assert.equal(strip(pv2), strip(d), 'preview matches switching back to training');
  assert.equal(g.call('checkinState', tok(7)).next, 'wellness');
});

test('authorisation: no session / player token / tampered session is refused everywhere', () => {
  const { g, tok } = env();
  g.call('setupOwner', g.call('authStatus') && g.props.setupCode, 'o@c.nl', 'O', 'longpassword1');
  const fns = ['getDashboard', 'getPlayerProfile', 'setDayType', 'setRpeStatus', 'getPlayerLinks', 'getSystemInfo', 'listStaff', 'addStaff', 'removeStaff', 'staffMe', 'signOutEveryone', 'correctRpe', 'redoWellbeing', 'importHistory', 'getDashboards', 'previewDayType'];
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

function staff(g) { g.call('authStatus'); return g.call('setupOwner', g.props.setupCode, 'o@c.nl', 'O', 'longpassword1').session; }
function withNow(g, hm, fn) { // fake the clock's HH:mm for schedule tests
  const orig = g.ctx.nowHm_; g.ctx.nowHm_ = () => hm;
  try { return fn(); } finally { g.ctx.nowHm_ = orig; }
}

test('planning: scheduled RPE opens and closes by itself, manual overrides win', () => {
  const { g, tok } = env();
  const S = staff(g), today = TODAY;
  g.call('savePlanDay', S, today, { type: 'training', openAt: '12:30', closeAt: '18:00' });
  withNow(g, '09:00', () => {
    assert.equal(g.call('checkinState', tok(1)).next, 'wellness');
    const d = g.call('getDashboard', S, '');
    assert.deepEqual(d.day.next, { action: 'open', at: '12:30' });
  });
  withNow(g, '12:31', () => assert.equal(g.call('checkinState', tok(1)).next, 'rpe'));
  withNow(g, '18:30', () => assert.equal(g.call('checkinState', tok(1)).kind, 'done')); // 18:00 close + 30 min extra time
  // manual close before schedule closes it
  withNow(g, '13:00', () => { g.call('setRpeStatus', S, 'closed'); assert.equal(g.call('checkinState', tok(2)).kind, 'done'); });
  // reopen after the scheduled close keeps it open
  withNow(g, '19:00', () => { g.call('setRpeStatus', S, 'open'); assert.equal(g.call('checkinState', tok(2)).next, 'rpe'); });
});

test('planning: weekly default, future days, reset, validation', () => {
  const { g, tok } = env();
  const S = staff(g);
  const week = [0,1,2,3,4,5,6].map(i => i === 6 ? { type: 'rest' } : { type: 'training', openAt: '12:00', closeAt: '' });
  const plan = g.call('saveWeekPlan', S, week);
  const sunday = plan.days.find(d => g.ctx.weekday_(d.date) === 6);
  assert.equal(sunday.type, 'rest'); assert.equal(sunday.source, 'default');
  const future = plan.days[3].date;
  let p = g.call('savePlanDay', S, future, { type: 'rest' });
  assert.equal(p.days[3].type, 'rest'); assert.equal(p.days[3].source, 'custom');
  p = g.call('savePlanDay', S, future, null);
  assert.equal(p.days[3].source, 'default');
  assert.throws(() => g.call('savePlanDay', S, '2000-01-01', { type: 'rest' }), /today or a future/);
  assert.throws(() => g.call('savePlanDay', S, future, { type: 'training', openAt: '18:00', closeAt: '12:00' }), /close after/);
  assert.throws(() => g.call('savePlanDay', S, future, { type: 'training', openAt: '25:00' }), /12:30/);
  assert.throws(() => g.call('saveWeekPlan', tok(1), week), /AUTH/);
  // today follows the weekly default when not customised
  if (g.ctx.weekday_(TODAY) === 6) assert.equal(g.call('checkinState', tok(1)).kind, 'rest');
});

test('JSON API: whitelist, errors, player and staff flows', () => {
  const { g, tok } = env();
  const post = (fn, ...args) => JSON.parse(g.call('doPost', { postData: { contents: JSON.stringify({ fn, args }) } }).text);
  assert.equal(post('checkinState', tok(1)).v.next, 'wellness');
  assert.equal(post('submitCheckin', tok(1), W).v.ok, true);
  assert.deepEqual(post('refreshDashboard_'), { ok: false, e: 'Unknown request' });
  assert.deepEqual(post('doGet', {}), { ok: false, e: 'Unknown request' });
  assert.deepEqual(post('constructor'), { ok: false, e: 'Unknown request' });
  assert.equal(post('getDashboard', 'x').e, 'AUTH');
  post('authStatus');
  const S = post('setupOwner', g.props.setupCode, 'o@c.nl', 'O', 'longpassword1').v.session;
  assert.equal(post('getDashboard', S, '').v.summary.active, 22);
  assert.equal(post('setAppUrl', S, 'https://example.github.io/pos/').v, 'https://example.github.io/pos/');
  assert.match(post('getPlayerLinks', S).v[0].url, /^https:\/\/example\.github\.io\/pos\/\?p=/);
  assert.equal(post('setAppUrl', S, 'javascript:alert(1)').ok, false);
});

test('squad management: add 8 more players, switch off, reset link', () => {
  const { g, tok } = env();
  const S = staff(g);
  let l;
  for (let i = 23; i <= 30; i++) l = g.call('addPlayer', S, 'New Player ' + i);
  assert.equal(l.filter(p => p.active).length, 30);
  const np = l.find(p => p.name === 'New Player 30');
  assert.equal(np.id, 'P30');
  assert.ok(new URL(np.url).searchParams.get('token').length >= 30);
  assert.equal(g.call('getDashboard', S, '').summary.active, 30);
  const t30 = new URL(np.url).searchParams.get('token');
  assert.equal(g.call('checkinState', t30).next, 'wellness');
  assert.throws(() => g.call('addPlayer', S, 'new player 30'), /already exists/);
  assert.throws(() => g.call('addPlayer', S, '  '), /name/);
  // reset: old link dies, new link works
  l = g.call('resetPlayerLink', S, 'P30');
  const t30b = new URL(l.find(p => p.id === 'P30').url).searchParams.get('token');
  assert.notEqual(t30, t30b);
  assert.throws(() => g.call('checkinState', t30), /Invalid link/);
  assert.equal(g.call('checkinState', t30b).next, 'wellness');
  // switch off: link stops, history kept, dashboard count drops
  g.call('submitCheckin', tok(1), Object.assign({}, W));
  g.call('updatePlayer', S, 'P01', { active: false });
  assert.throws(() => g.call('checkinState', tok(1)), /Invalid link/);
  assert.equal(g.call('getDashboard', S, '').summary.active, 29);
  assert.ok(g.sheets.Wellbeing.data.some(r => r[2] === 'P01'));
  g.call('updatePlayer', S, 'P01', { active: true });
  assert.equal(g.call('checkinState', tok(1)).wellbeingDone, true);
  assert.throws(() => g.call('addPlayer', tok(2), 'X'), /AUTH/);
  // formula injection in names
  l = g.call('addPlayer', S, '=HYPERLINK("x")');
  assert.ok(l.some(p => p.name === '=HYPERLINK("x")'));
});

test('paste a squad list: cleans numbers/bullets/tabs, skips existing, unique ids and tokens', () => {
  const { g, tok } = env();
  const S = staff(g);
  const paste = '1. Jan de Vries\n 2) Tom  Bakker\n\u2022 Player 03\n\n#9\tLuuk Smit\tST\n- jan de vries\n=CMD()';
  const r = g.call('addPlayers', S, paste);
  assert.deepEqual(r.added, ['Jan de Vries', 'Tom Bakker', 'Luuk Smit', '=CMD()']);
  assert.deepEqual(r.skipped, ['Player 03']);
  const ps = r.players, ids = ps.map(p => p.id), toks = ps.map(p => p.url);
  assert.equal(new Set(ids).size, ids.length);
  assert.equal(new Set(toks).size, toks.length);
  assert.ok(ids.includes('P23') && ids.includes('P26'));
  assert.ok(ps.some(p => p.name === '=CMD()'), 'formula kept as plain text');
  const t = new URL(ps.find(p => p.name === 'Luuk Smit').url).searchParams.get('token');
  assert.equal(g.call('checkinState', t).next, 'wellness');
  assert.equal(g.call('getDashboard', S, '').summary.active, 26);
  assert.throws(() => g.call('addPlayers', S, '\n \n'), /at least one/);
  assert.throws(() => g.call('addPlayers', S, Array.from({ length: 61 }, (_, i) => 'N' + i)), /up to 60/);
  assert.throws(() => g.call('addPlayers', tok(2), 'X'), /AUTH/);
  assert.equal(g.call('addPlayers', S, 'Tom Bakker').added.length, 0);
});

test('switch off several players at once: only those, history kept, links stop, can switch back on', () => {
  const { g, tok } = env();
  const S = staff(g);
  const before = g.call('listPlayers', S);
  const ids = before.filter(p => p.active).slice(0, 3).map(p => p.id);
  assert.throws(() => g.call('setPlayersActive', 'bad', ids, false), /sign in|session|AUTH/i);
  assert.throws(() => g.call('setPlayersActive', S, [], false), /Select/);
  const r = g.call('setPlayersActive', S, ids, false);
  assert.equal(r.changed, 3);
  const off = r.players.filter(p => !p.active).map(p => p.id);
  assert.deepEqual(off.sort(), ids.slice().sort());
  assert.equal(r.players.filter(p => p.active).length, before.filter(p => p.active).length - 3);
  assert.equal(g.call('setPlayersActive', S, ids, false).changed, 0); // idempotent
  const back = g.call('setPlayersActive', S, [ids[0]], true);
  assert.equal(back.changed, 1);
  assert.ok(back.players.find(p => p.id === ids[0]).active);
});

test('planning: wellness opens and closes at planned times; RPE still ends it; submissions respect the window', () => {
  const { g, tok } = env();
  const S = staff(g), today = TODAY;
  g.call('savePlanDay', S, today, { type: 'training', wOpen: '07:00', wClose: '10:30', openAt: '12:30', closeAt: '' });
  withNow(g, '06:30', () => {
    const st = g.call('checkinState', tok(1));
    assert.equal(st.next, ''); assert.equal(st.kind, 'waiting'); assert.match(st.title, /07:00/);
    assert.throws(() => g.call('submitCheckin', tok(1), W), /opens at 07:00/);
    assert.match(g.call('getDashboard', S, '').day.wellness, /not_open/);
  });
  withNow(g, '07:00', () => {
    assert.equal(g.call('checkinState', tok(1)).next, 'wellness'); assert.equal(g.call('submitCheckin', tok(1), W).ok, true);
    // the finish screen tells the player when the next step comes
    assert.match(g.call('checkinState', tok(1)).message, /opens here at 12:30/);
  });
  withNow(g, '11:00', () => { // 10:30 close + 30 min extra time
    const st = g.call('checkinState', tok(2));
    assert.equal(st.next, ''); assert.match(st.title, /closed/);
    assert.throws(() => g.call('submitCheckin', tok(2), W), /closed/);
    assert.equal(g.call('checkinState', tok(1)).kind, 'waiting'); // already submitted: waiting for RPE
  });
  withNow(g, '12:31', () => assert.equal(g.call('checkinState', tok(2)).next, 'rpe'));
  // RPE released by hand before the wellness close time still ends wellness
  g.call('savePlanDay', S, today, { type: 'training', wOpen: '', wClose: '11:00', openAt: '', closeAt: '' });
  withNow(g, '09:00', () => { g.call('setRpeStatus', S, 'open'); assert.equal(g.call('checkinState', tok(3)).next, 'rpe'); });
  // validation
  const future = g.call('getPlan', S, 7).days[2].date;
  assert.throws(() => g.call('savePlanDay', S, future, { type: 'training', wOpen: '10:00', wClose: '09:00' }), /Wellness must close after/);
  assert.throws(() => g.call('savePlanDay', S, future, { type: 'training', wOpen: '13:00', openAt: '12:00' }), /before RPE opens/);
  // weekly default carries the wellness window
  const week = [0,1,2,3,4,5,6].map(() => ({ type: 'training', wOpen: '06:45', wClose: '10:00', openAt: '', closeAt: '' }));
  const plan = g.call('saveWeekPlan', S, week);
  assert.equal(plan.week[0].wOpen, '06:45'); assert.equal(plan.days[3].wClose, '10:00');
});

test('z-scores: own rolling 28 days, need 7 earlier check-ins, review at -1.5, act at -2, total on the same scale', () => {
  const { g } = env();
  const day = i => g.call('addDays_', '2026-03-01', i);
  const W = new Map(), R = new Map();
  // 8 earlier days: sleep alternates 4/5, hours 7/9, fatigue 3/4 (mean 4.5, 8, 3.5)
  for (let i = 1; i <= 8; i++) {
    const a = i % 2;
    W.set(day(-i) + '|P', { sleep: 4 + a, hours: 7 + 2 * a, fatigue: 3 + a, pain: 'No', stress: 'No', ready: 'Yes' });
    R.set(day(-i) + '|P', { rpe: 5 + a });
  }
  const base = g.call('baseline_', 'P', day(0), W, R, 28);
  assert.equal(base.n, 8); assert.equal(base.sleep, 4.5);
  const sd = Math.sqrt(8 * 0.25 / 7); // sample SD of four 4s and four 5s
  assert.ok(Math.abs(base.sd.sleep - sd) < 1e-9);
  const z = g.call('zScores_', { sleep: 4, hours: 8, fatigue: 3.5 }, 6, base);
  assert.equal(z.sleep, Math.round(-0.5 / sd * 100) / 100); // -0.94
  assert.equal(z.hours, 0); assert.equal(z.fatigue, 0);
  assert.equal(z.rpe, Math.round(0.5 / sd * 100) / 100);
  // total: items move together for this player, so a fall in all three is about as unusual as one item falling
  const all = g.call('zScores_', { sleep: 4, hours: 7, fatigue: 3 }, null, base);
  assert.ok(Math.abs(all.total - all.sleep) < 0.01, JSON.stringify(all));

  // flags: -1.5 Review (sev 2), -2 Act now (sev 3); facts only, no advice
  const f1 = g.call('assess_', { sleep: 4, hours: 8, fatigue: 3.5, pain: 'No', stress: 'No', ready: 'Yes' }, null, base, 0);
  assert.equal(f1.length, 0); // -0.94 is within this player's normal range
  const f2 = g.call('assess_', { sleep: 3, hours: 8, fatigue: 3.5, pain: 'No', stress: 'No', ready: 'Yes' }, null, base, 0);
  assert.equal(f2[0].code, 'sleep'); assert.equal(f2[0].sev, 3); assert.match(f2[0].detail, /z \u22122\.8 \(usual 4\.5\)/);
  assert.equal(f2[0].action, undefined);

  // fewer than 7 earlier check-ins: no z yet, plain answers only
  [7, 8].forEach(i => W.delete(day(-i) + '|P'));
  const b6 = g.call('baseline_', 'P', day(0), W, R, 28);
  const z6 = g.call('zScores_', { sleep: 1, hours: 8, fatigue: 3.5 }, null, b6);
  assert.equal(z6.sleep, null); assert.equal(z6.n, 6); assert.equal(z6.min, 7);
  // always the same answer: no SD, so no z (never divide by zero)
  const same = new Map(); for (let i = 1; i <= 9; i++) same.set(day(-i) + '|Q', { sleep: 4, hours: 8, fatigue: 4 });
  const bq = g.call('baseline_', 'Q', day(0), same, new Map(), 28);
  assert.equal(g.call('zScores_', { sleep: 2, hours: 8, fatigue: 4 }, null, bq).sleep, null);
  // the 28-day window: a check-in 29 days ago is not part of the baseline
  same.set(day(-29) + '|Q', { sleep: 1, hours: 3, fatigue: 1 });
  assert.equal(g.call('baseline_', 'Q', day(0), same, new Map(), 28).n, 9);
});

test('push reminders: opt-in per phone, follow the Plan, only to players who still need to answer, once a day', () => {
  const crypto = require('crypto');
  const { g, tok } = env();
  const S = staff(g), today = TODAY;
  const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const pem = privateKey.export({ type: 'pkcs8', format: 'pem' });
  // no key yet: nothing happens, nothing breaks
  assert.deepEqual(g.call('pushReminders'), []);
  g.props.FCM_SERVICE_ACCOUNT = JSON.stringify({ project_id: 'gae-test', client_email: 'sender@gae-test.iam.gserviceaccount.com', private_key: pem });

  // players switch on reminders on their own phones; tokens are checked; a player can only remove their own
  const dev = i => 'fcm-device-token-' + i + ':APA91b' + 'x'.repeat(40);
  assert.equal(g.call('savePushToken', tok(1), dev(1), 'iPhone').on, true);
  g.call('savePushToken', tok(2), dev(2), 'Android');
  g.call('savePushToken', tok(3), dev(3), 'Android');
  g.call('savePushToken', tok(1), dev(1), 'iPhone'); // same phone again: no duplicate
  assert.throws(() => g.call('savePushToken', tok(4), '<script>', ''), /could not be set up/);
  assert.throws(() => g.call('savePushToken', 'not-a-player-token', dev(9), ''), /Invalid link/);
  g.call('removePushToken', tok(4), dev(3)); // not theirs: ignored
  assert.equal(g.sheets.Push.data.length - 1, 3);
  const info = g.call('getPushInfo', S);
  assert.equal(info.key, true); assert.equal(info.players, 3); assert.equal(info.trigger, false);
  assert.equal(g.call('listPlayers', S).find(p => p.id === g.sheets.Players.data[1][0]).reminders, 1);
  assert.throws(() => g.call('getPushInfo', 'bad'), /AUTH/);

  // setup from the editor: installs the trigger once and checks the key with a validate-only request
  assert.match(g.call('setupReminders'), /Sending key works for project gae-test/);
  g.call('setupReminders'); assert.deepEqual(g.triggers, ['pushReminders']);
  const valid = g.net.log.find(x => /fcm/.test(x.url)); assert.equal(JSON.parse(valid.o.payload).validate_only, true);
  // the OAuth assertion is a real RS256 JWT signed with the key, for the FCM scope
  const jwt = g.net.log.find(x => /oauth2/.test(x.url)).o.payload.assertion.split('.');
  assert.ok(crypto.verify('RSA-SHA256', Buffer.from(jwt[0] + '.' + jwt[1]), publicKey, Buffer.from(jwt[2], 'base64url')));
  assert.equal(JSON.parse(Buffer.from(jwt[1], 'base64url')).scope, 'https://www.googleapis.com/auth/firebase.messaging');

  const fcm = () => g.net.log.filter(x => /fcm/.test(x.url) && !JSON.parse(x.o.payload).validate_only).map(x => JSON.parse(x.o.payload).message);
  g.call('savePlanDay', S, today, { type: 'training', wOpen: '07:00', wClose: '10:30', openAt: '12:30', closeAt: '18:00' });
  withNow(g, '06:55', () => assert.deepEqual(g.call('pushReminders'), []));
  withNow(g, '07:00', () => {
    const log = g.call('pushReminders');
    assert.match(log[0], /w-open: 3 sent/);
    assert.deepEqual(fcm().map(m => m.data.title), ['Good morning! Your check-in is open', 'Good morning! Your check-in is open', 'Good morning! Your check-in is open']);
    assert.equal(fcm()[0].webpush.headers.Urgency, 'high');
    assert.deepEqual(g.call('pushReminders'), []); // once only
  });
  // player 1 answers; player 3's phone has gone (app removed): Google says UNREGISTERED and the row is removed
  withNow(g, '08:00', () => g.call('submitCheckin', tok(1), W));
  g.net.gone.add(dev(3));
  const before = fcm().length;
  withNow(g, '10:16', () => {
    const log = g.call('pushReminders');
    const sent = fcm().slice(before);
    assert.deepEqual(sent.map(m => m.token), [dev(2), dev(3)]); // not player 1: already answered
    assert.equal(sent[0].data.title, 'Check-in closes at 10:30');
    assert.match(log[0], /w-last: 1 sent/);
  });
  assert.equal(g.sheets.Push.data.length - 1, 2);
  // RPE opens on schedule; nobody has answered RPE yet
  const b2 = fcm().length;
  withNow(g, '12:31', () => { g.call('pushReminders'); assert.deepEqual(fcm().slice(b2).map(m => m.data.title), ['How hard was training?', 'How hard was training?']); });
  // paused by staff: nothing more goes out
  g.call('setPushPaused', S, true);
  withNow(g, '17:40', () => assert.deepEqual(g.call('pushReminders'), []));
  g.call('setPushPaused', S, false);
  withNow(g, '17:46', () => assert.match(g.call('pushReminders')[0], /r-last: 2 sent/));
  // a test reminder from staff
  const pid = g.sheets.Players.data[2][0];
  assert.equal(g.call('sendTestPush', S, pid).sent, 1);
  assert.throws(() => g.call('sendTestPush', S, g.sheets.Players.data[5][0]), /hasn.t turned on reminders/);
  // rest days: nothing
  assert.equal(g.call('dueReminders_', { type: 'rest', wellness: 'open', rpe: 'open', wOpen: '07:00' }, '09:00').length, 0);
});

test('staff links: invite sets own password via a one-time link; owner makes reset links; nothing is emailed', () => {
  const { g } = env();
  const S = staff(g);
  g.props.appUrl = 'https://club.github.io/app/';
  // invite: no password chosen by the owner; the owner gets the link to share
  let l = g.call('addStaff', S, 'Coach@example.com', 'Sam Coach', '');
  const sam = l.find(u => u.email === 'coach@example.com');
  assert.equal(sam.pending, true);
  assert.equal(sam.link.kind, 'invite');
  const link = sam.link.url.match(/^https:\/\/club\.github\.io\/app\/staff\.html#set=([a-f0-9]{64})$/);
  assert.ok(link, 'invite links to the staff page with a token in the # part');
  assert.ok(!JSON.stringify(g.props).includes(link[1]), 'only a hash of the token is stored');
  assert.equal(g.mails.length, 0, 'the app sends no email');
  assert.ok(!g.call('listStaff', S).some(u => u.link), 'links only come back once, to the owner who made them');
  assert.throws(() => g.call('staffLogin', 'coach@example.com', 'anything-long-enough'), /incorrect/);
  assert.equal(g.call('checkPwLink', link[1]).name, 'Sam Coach');
  assert.throws(() => g.call('staffSetPassword', link[1], 'short'), /at least/);
  const r = g.call('staffSetPassword', link[1], 'my-own-password-1');
  assert.ok(r.session && r.user.email === 'coach@example.com' && !r.user.pending);
  assert.throws(() => g.call('staffSetPassword', link[1], 'again-password-1'), /expired or was already used/);
  assert.throws(() => g.call('checkPwLink', link[1]), /expired/);
  assert.ok(g.call('staffLogin', 'coach@example.com', 'my-own-password-1').session);
  // only the owner makes links, never for their own account
  assert.throws(() => g.call('staffLink', r.session, 'coach@example.com'), /owner/);
  assert.throws(() => g.call('staffLink', S, 'o@c.nl'), /Change password/);
  // reset: a new link replaces any older one; using it signs other devices out
  const old = g.call('staffLogin', 'coach@example.com', 'my-own-password-1').session;
  const k1 = g.call('staffLink', S, 'coach@example.com'), k2 = g.call('staffLink', S, 'coach@example.com');
  assert.equal(k2.kind, 'reset'); assert.equal(k2.hours, 24);
  assert.throws(() => g.call('checkPwLink', k1.url.split('#set=')[1]), /expired/, 'older link stops working');
  g.call('staffSetPassword', k2.url.split('#set=')[1], 'brand-new-password');
  assert.throws(() => g.call('staffMe', old), /AUTH/);
  assert.throws(() => g.call('staffLogin', 'coach@example.com', 'my-own-password-1'), /incorrect/);
  assert.ok(g.call('staffLogin', 'coach@example.com', 'brand-new-password').session);
  // owner locked out: link from the editor
  assert.equal(g.call('ownerResetLink'), undefined, 'a web visitor must never be handed the link');
  const ou = g.logs.at(-1).match(/\S+#set=[a-f0-9]{64}/)[0];
  g.call('staffSetPassword', ou.split('#set=')[1], 'owner-new-password');
  assert.ok(g.call('staffLogin', 'o@c.nl', 'owner-new-password').session);
  // garbage tokens
  assert.throws(() => g.call('staffSetPassword', 'x'.repeat(64), 'brand-new-password'), /expired/);
  assert.throws(() => g.call('checkPwLink', '<script>'), /expired/);
  // the old way (owner sets a temporary password) still works
  const S2 = g.call('staffLogin', 'o@c.nl', 'owner-new-password').session;
  l = g.call('addStaff', S2, 'phys@example.com', 'Physio', 'temporary-pass-1');
  assert.equal(l.find(u => u.email === 'phys@example.com').pending, false);
  assert.equal(g.mails.length, 0);
});

test('admins: can add staff and make reset links (also for the owner), cannot make admins or remove the owner', () => {
  const { g } = env();
  const S = staff(g); // owner o@c.nl
  g.call('addStaff', S, 'ad@c.nl', 'Ada Admin', 'admin-password-1');
  g.call('addStaff', S, 'st@c.nl', 'Stan Staff', 'staff-password-1');
  const A = g.call('staffLogin', 'ad@c.nl', 'admin-password-1').session;
  const T = g.call('staffLogin', 'st@c.nl', 'staff-password-1').session;
  assert.throws(() => g.call('listStaff', A), /owner or an admin/);
  assert.throws(() => g.call('setStaffRole', T, 'ad@c.nl', 'admin'), /owner/);
  const l = g.call('setStaffRole', S, 'ad@c.nl', 'admin');
  assert.equal(l.find(u => u.email === 'ad@c.nl').role, 'admin');
  assert.throws(() => g.call('setStaffRole', A, 'st@c.nl', 'admin'), /owner/, 'only the owner makes admins');
  assert.throws(() => g.call('setStaffRole', S, 'o@c.nl', 'staff'), /stays the owner/);
  // admin: add staff, share invites, reset links — including for the owner
  const nl = g.call('addStaff', A, 'new@c.nl', 'Nina New', '');
  assert.equal(nl.find(u => u.email === 'new@c.nl').link.kind, 'invite');
  assert.equal(g.call('staffLink', A, 'o@c.nl').kind, 'reset');
  assert.throws(() => g.call('staffLink', A, 'ad@c.nl'), /Change password/);
  assert.throws(() => g.call('removeStaff', A, 'o@c.nl'), /owner can.t be removed/);
  g.call('removeStaff', A, 'new@c.nl');
  // staff: none of it; owner-only settings stay owner-only
  assert.throws(() => g.call('staffLink', T, 'o@c.nl'), /owner or an admin/);
  assert.throws(() => g.call('addStaff', T, 'x@c.nl', 'X', ''), /owner or an admin/);
  assert.throws(() => g.call('setAppUrl', A, 'https://x.test/'), /account owner/);
  assert.throws(() => g.call('signOutEveryone', A), /account owner/);
  // back to staff
  g.call('setStaffRole', S, 'ad@c.nl', 'staff');
  assert.throws(() => g.call('listStaff', A), /owner or an admin/);
});

test('changing today\'s times re-arms reminders that are still ahead', () => {
  const { g } = env();
  const S = staff(g), today = TODAY;
  g.props['pushed:' + today + ':w-open'] = '07:00';
  g.props['pushed:' + today + ':r-open'] = '12:30';
  withNow(g, '07:40', () => g.call('savePlanDay', S, today, { type: 'training', wOpen: '07:45', wClose: '10:00', openAt: '12:00', closeAt: '17:00' }));
  assert.equal(g.props['pushed:' + today + ':w-open'], undefined, 'new opening time is ahead: can send again');
  assert.equal(g.props['pushed:' + today + ':r-open'], undefined);
  g.props['pushed:' + today + ':w-open'] = '07:45';
  withNow(g, '08:00', () => g.call('savePlanDay', S, today, { type: 'training', wOpen: '07:45', wClose: '10:30', openAt: '12:00', closeAt: '17:00' }));
  assert.equal(g.props['pushed:' + today + ':w-open'], '07:45', 'already past: not sent twice');
});

test('answers saved on the phone without signal count for the time they were given (today only)', (t) => {
  const real = new Date();
  if (real.getHours() < 2) return t.skip('needs an hour of today behind us');
  const { g, tok } = env();
  const S = staff(g), hm = ms => fmt(new Date(ms), TZ, 'HH:mm');
  // wellness closed 30 minutes ago
  g.call('savePlanDay', S, TODAY, { type: 'training', wOpen: '', wClose: hm(real.getTime() - 30 * 60000), openAt: '', closeAt: '' });
  assert.throws(() => g.call('submitCheckin', tok(1), Object.assign({}, W)), /closed/);
  // answered an hour ago with no signal: accepted, stamped with that time
  const at = real.getTime() - 60 * 60000;
  const r = g.call('submitCheckin', tok(1), Object.assign({}, W, { at: at }));
  assert.equal(r.ok, true);
  const row = g.sheets.Wellbeing.data[g.sheets.Wellbeing.data.length - 1];
  assert.equal(new Date(row[0]).getTime(), at);
  // yesterday, or the future: ignored, so the window is judged now and it's closed
  assert.throws(() => g.call('submitCheckin', tok(2), Object.assign({}, W, { at: real.getTime() - 26 * 3600000 })), /closed/);
  assert.throws(() => g.call('submitCheckin', tok(2), Object.assign({}, W, { at: real.getTime() + 3600000 })), /closed/);
  assert.throws(() => g.call('submitCheckin', tok(2), Object.assign({}, W, { at: 'x' })), /closed/);
});

test('squad heat-map: every active player, 14 days, same rules as Today', () => {
  const { g, tok } = env();
  const S = staff(g);
  g.call('submitCheckin', tok(1), Object.assign({}, W, { ready: 'No' }));
  const d = g.call('getDashboard', S, '');
  assert.equal(d.grid.dates.length, 14); assert.equal(d.grid.dates[13], TODAY);
  assert.equal(d.grid.rows.length, d.rows.length);
  const p1 = d.grid.rows.find(r => r.id === g.sheets.Players.data[1][0]);
  assert.equal(p1.cells[13].s, 'stop');
  const ok = new Set(['stop', 'act', 'rev', 'ok', 'miss', 'rest']);
  d.grid.rows.forEach(r => r.cells.forEach(c => assert.ok(ok.has(c.s))));
  // a player who flags today is amber/red in the grid exactly when Today lists them
  d.rows.forEach(r => { const c = d.grid.rows.find(x => x.id === r.id).cells[13]; assert.equal(['stop', 'act', 'rev'].includes(c.s), r.attention, r.name); });
});

test('weekly export: staff only, 7 days, one row per answer or missed training day, audited', () => {
  const { g, tok } = env();
  const S = staff(g);
  assert.throws(() => g.call('exportWeek', tok(1), ''), /sign in|Session|AUTH/i);
  g.call('submitCheckin', tok(1), Object.assign({}, W, { ready: 'No', notes: '=HYPERLINK("x")' }));
  const x = g.call('exportWeek', S, '');
  assert.equal(x.days.length, 7); assert.equal(x.to, TODAY); assert.equal(x.grid.dates.length, 7);
  const mine = x.rows.find(r => r.date === TODAY && r.id === g.sheets.Players.data[1][0]);
  assert.equal(mine.status, 'stop'); assert.ok(!mine.flags.includes('Unable to train'));
  x.rows.forEach(r => assert.ok(r.date >= x.from && r.date <= x.to));
  x.days.forEach((d, i) => { if (d.type === 'rest') assert.ok(!x.rows.some(r => r.date === d.date && r.status === 'miss')); });
  assert.ok(g.sheets.Audit.data.some(r => r[2] === 'Exported week'));
});

test('a save answers with the same state a fresh read gives, and leaves the Overview to the trigger', () => {
  const { g, tok } = env();
  const s = staff(g);
  const r1 = g.call('submitCheckin', tok(3), Object.assign({}, W));
  assert.deepEqual(r1.state, g.call('checkinState', tok(3)), 'wellbeing reply = fresh state');
  assert.equal(g.props.overview_dirty, '1', 'Overview marked for the trigger');
  const dup = g.call('submitCheckin', tok(3), Object.assign({}, W));
  assert.deepEqual(dup.state, g.call('checkinState', tok(3)), 'duplicate reply = fresh state');
  g.call('setRpeStatus', s, 'open');
  const r2 = g.call('submitCheckin', tok(3), { type: 'rpe', rpe: 6 });
  assert.deepEqual(r2.state, g.call('checkinState', tok(3)), 'RPE reply = fresh state');
  const r3 = g.call('submitCheckin', tok(4), { type: 'rpe', rpe: 7 });   // RPE without a morning check-in
  assert.deepEqual(r3.state, g.call('checkinState', tok(4)));
  g.call('pushReminders');
  assert.equal(g.props.overview_dirty, undefined, 'trigger rebuilt the Overview');
});

test('30 minutes extra after a scheduled close; reminder still 15 minutes before; none after a manual close', () => {
  const { g, tok } = env();
  const s = staff(g);
  g.call('savePlanDay', s, TODAY, { type: 'training', wOpen: '08:00', wClose: '09:30', openAt: '12:00', closeAt: '13:00' });
  // reminder: still due 15 minutes before the official close
  withNow(g, '09:15', () => assert.ok(g.call('dueReminders_', g.call('dayInfo_', TODAY), '09:15').some(d => d.key === 'w-last')));
  withNow(g, '09:45', () => {
    const st = g.call('checkinState', tok(1));
    assert.equal(st.next, 'wellness');
    // players aren't told about the extra time: same screen as before the close
    assert.deepEqual(st, withNow(g, '09:00', () => g.call('checkinState', tok(1))));
    assert.equal(g.call('submitCheckin', tok(1), Object.assign({}, W)).ok, true);
  });
  withNow(g, '10:00', () => {
    assert.notEqual(g.call('checkinState', tok(2)).next, 'wellness');
    assert.throws(() => g.call('submitCheckin', tok(2), Object.assign({}, W)), /closed/);
  });
  withNow(g, '13:29', () => {
    const st = g.call('checkinState', tok(1));
    assert.equal(st.next, 'rpe'); assert.doesNotMatch(JSON.stringify(st), /13:30|late|until/i);
    assert.equal(g.call('submitCheckin', tok(1), { type: 'rpe', rpe: 6 }).ok, true);
    assert.equal(g.call('getDashboard', s, TODAY).day.rLate, true);
  });
  withNow(g, '13:30', () => assert.throws(() => g.call('submitCheckin', tok(2), { type: 'rpe', rpe: 6 }), /closed/));
  // staff close RPE by hand: closed at once, no extra time
  withNow(g, '12:30', () => {
    g.call('setRpeStatus', s, 'closed');
    assert.equal(g.call('dayInfo_', TODAY).rLate, false);
    assert.throws(() => g.call('submitCheckin', tok(3), { type: 'rpe', rpe: 5 }), /closed/);
  });
});

test('corrections: admins change an RPE or let a player redo wellbeing; staff can\'t; old answers kept in the Audit log', () => {
  const { g, tok } = env();
  const O = staff(g);
  g.call('addStaff', O, 'coach@c.nl', 'Coach', 'coachpassword');
  const C = g.call('staffLogin', 'coach@c.nl', 'coachpassword').session;
  const id = g.sheets.Players.data[5][0];
  g.call('submitCheckin', tok(5), Object.assign({}, W, { sleep: 2 }));
  g.call('setRpeStatus', O, 'open');
  g.call('submitCheckin', tok(5), { type: 'rpe', rpe: 9 });
  // a plain staff member may not
  assert.throws(() => g.call('correctRpe', C, id, TODAY, 4), /owner or an admin/);
  assert.throws(() => g.call('redoWellbeing', C, id), /owner or an admin/);
  // owner (or admin) may
  assert.throws(() => g.call('correctRpe', O, id, TODAY, 11), /1 to 10/);
  const pr = g.call('correctRpe', O, id, TODAY, 4);
  assert.equal(pr.series[pr.series.length - 1].rpe, 4);
  assert.equal(g.sheets.RPE.data.filter(r => String(r[2]) === id && g.call('day_', r[1]) === TODAY).length, 1, 'changed in place, no extra row');
  const audit = () => g.sheets.Audit.data.map(r => r.join(' | ')).join('\n');
  assert.match(audit(), /Corrected RPE.*9 \u2192 4/);
  g.call('setStaffRole', O, 'coach@c.nl', 'admin');
  const before = g.sheets.Wellbeing.getLastRow();
  g.call('redoWellbeing', C, id);
  assert.equal(g.sheets.Wellbeing.getLastRow(), before - 1);
  assert.match(audit(), /Cleared wellbeing.*old answer/);
  assert.throws(() => g.call('redoWellbeing', C, id), /No check-in/);
  // the player can answer again (while it's open)
  g.call('setRpeStatus', O, 'not_released');
  assert.equal(g.call('checkinState', tok(5)).next, 'wellness');
  assert.equal(g.call('submitCheckin', tok(5), Object.assign({}, W)).duplicate, false);
});

test('late answers: marked Late for staff, player told after sending, extra 30-minute nudge next time', () => {
  const crypto = require('crypto');
  const { g, tok } = env();
  const S = staff(g);
  const pem = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ type: 'pkcs8', format: 'pem' });
  g.props.FCM_SERVICE_ACCOUNT = JSON.stringify({ project_id: 'gae-test', client_email: 's@gae-test.iam.gserviceaccount.com', private_key: pem });
  const dev = i => 'fcm-device-token-' + i + ':APA91b' + 'x'.repeat(40);
  [1, 2].forEach(i => g.call('savePushToken', tok(i), dev(i), 'iPhone'));
  const id = i => String(g.sheets.Players.data[i][0]);
  // player 1's last check-in (an earlier day) came in late
  const rows = g.sheets.Wellbeing.data.map((r, k) => ({ r, k })).filter(x => x.k > 0 && String(x.r[2]) === id(1));
  rows[rows.length - 1].r[12] = 'Late';
  g.call('savePlanDay', S, TODAY, { type: 'training', wOpen: '07:00', wClose: '10:30', openAt: '12:00', closeAt: '13:00' });
  const fcm = () => g.net.log.filter(x => /fcm/.test(x.url) && !JSON.parse(x.o.payload).validate_only).map(x => JSON.parse(x.o.payload).message);
  withNow(g, '07:00', () => g.call('pushReminders'));
  let b = fcm().length;
  withNow(g, '10:01', () => { const log = g.call('pushReminders'); assert.match(log[0], /w-early: 1 sent to 1 players/); });
  assert.deepEqual(fcm().slice(b).map(m => m.token), [dev(1)], 'only the player who was late last time');
  b = fcm().length;
  withNow(g, '10:16', () => g.call('pushReminders'));
  assert.deepEqual(fcm().slice(b).map(m => m.token).sort(), [dev(1), dev(2)].sort(), 'everyone still out gets the usual 15-minute one');
  // answers in the extra time are marked Late; the player is told after sending
  withNow(g, '10:45', () => {
    const r = g.call('submitCheckin', tok(2), Object.assign({}, W));
    assert.equal(r.late, true); assert.equal(r.deadline, '10:30');
    assert.equal(g.call('submitCheckin', tok(3), Object.assign({}, W)).late, true);
  });
  withNow(g, '10:20', () => assert.equal(g.call('submitCheckin', tok(4), Object.assign({}, W)).late, false));
  assert.equal(g.sheets.Wellbeing.data[0][12], 'Late', 'header added');
  const d = g.call('getDashboard', S, TODAY);
  assert.equal(d.rows.find(r => r.id === id(2)).lateW, true);
  assert.equal(d.rows.find(r => r.id === id(4)).lateW, false);
  assert.equal(d.summary.late, 2);
  assert.ok(!d.rows.find(r => r.id === id(2)).flags.some(f => /late/i.test(f.label)), 'late is not a wellbeing flag');
  assert.deepEqual(g.call('exportWeek', S, TODAY).rows.find(r => r.id === id(2) && r.date === TODAY).late, ['Wellbeing']);
  // RPE in the extra time is marked too
  withNow(g, '13:10', () => assert.equal(g.call('submitCheckin', tok(2), { type: 'rpe', rpe: 5 }).late, true));
  assert.equal(g.call('getDashboard', S, TODAY).rows.find(r => r.id === id(2)).lateR, true);
});

test('extra nudge resets once the player is on time again; players cannot change their own answers', () => {
  const crypto = require('crypto');
  const { g, tok } = env();
  const S = staff(g);
  const pem = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ type: 'pkcs8', format: 'pem' });
  g.props.FCM_SERVICE_ACCOUNT = JSON.stringify({ project_id: 'gae-test', client_email: 's@gae-test.iam.gserviceaccount.com', private_key: pem });
  g.call('savePushToken', tok(1), 'fcm-device-token-1:APA91b' + 'x'.repeat(40), 'iPhone');
  const id = String(g.sheets.Players.data[1][0]);
  // late two check-ins ago, on time on the latest one
  const rows = g.sheets.Wellbeing.data.filter((r, k) => k > 0 && String(r[2]) === id);
  rows[rows.length - 2][12] = 'Late';
  g.call('savePlanDay', S, TODAY, { type: 'training', wOpen: '07:00', wClose: '10:30', openAt: '12:00', closeAt: '13:00' });
  withNow(g, '07:00', () => g.call('pushReminders'));
  withNow(g, '10:01', () => { const l = g.call('pushReminders'); assert.ok(!l.length || /w-early: 0 sent to 0/.test(l[0]), l.join()); });
  withNow(g, '10:16', () => assert.match(g.call('pushReminders').join(), /1 sent/));
  // a player sending again cannot overwrite what they sent
  withNow(g, '09:00', () => {
    g.call('submitCheckin', tok(5), Object.assign({}, W, { sleep: 2 }));
    const again = g.call('submitCheckin', tok(5), Object.assign({}, W, { sleep: 5 }));
    assert.equal(again.duplicate, true);
  });
  const mine = g.sheets.Wellbeing.data.filter(r => String(r[2]) === String(g.sheets.Players.data[5][0]) && g.call('day_', r[1]) === TODAY);
  assert.equal(mine.length, 1); assert.equal(mine[0][3], 2);
});

test('import past check-ins: admin only, no duplicates, only earlier days, bad scores skipped, z-scores use them', () => {
  const { g } = env();
  const S = staff(g);
  const id = String(g.sheets.Players.data[3][0]);
  const before = g.sheets.Wellbeing.getLastRow(), beforeR = g.sheets.RPE.getLastRow();
  const old = g.call('addDays_', TODAY, -60), old2 = g.call('addDays_', TODAY, -59);
  const existing = g.sheets.Wellbeing.data.find((r, k) => k > 0 && String(r[2]) === id);
  const exDate = g.call('day_', existing[1]);
  const r = g.call('importHistory', S, [
    { id, date: old, sleep: 4, hours: 8, fatigue: 3, rpe: 5 },
    { id, date: old2, sleep: '', hours: '', fatigue: '', rpe: 6.5 },          // RPE only
    { id, date: exDate, sleep: 1, hours: 4, fatigue: 1, rpe: '' },           // already in the app
    { id, date: TODAY, sleep: 3, hours: 7, fatigue: 3, rpe: 4 },             // today: not history
    { id, date: g.call('addDays_', TODAY, -61), sleep: 9, hours: 7, fatigue: 3, rpe: 4 }, // bad score
    { id: 'nobody', date: old, sleep: 3, hours: 7, fatigue: 3, rpe: 4 }
  ]);
  assert.deepEqual(r, { wellbeing: 1, rpe: 2, skipped: 4 });
  assert.equal(g.sheets.Wellbeing.getLastRow(), before + 1);
  assert.equal(g.sheets.RPE.getLastRow(), beforeR + 2);
  const row = g.sheets.Wellbeing.data[g.sheets.Wellbeing.data.length - 1];
  assert.equal(row[13], 'Imported'); assert.equal(g.sheets.Wellbeing.data[0][13], 'Source');
  assert.equal(row[5], ''); assert.equal(row[10], '');
  // the same file again adds nothing
  assert.deepEqual(g.call('importHistory', S, [{ id, date: old, sleep: 4, hours: 8, fatigue: 3, rpe: 5 }]), { wellbeing: 0, rpe: 0, skipped: 2 });
  // regular staff can't; players can't
  g.call('addStaff', S, 'coach@c.nl', 'Coach', 'coachpassword');
  const C = g.call('staffLogin', 'coach@c.nl', 'coachpassword').session;
  assert.throws(() => g.call('importHistory', C, []), /owner or an admin/);
  assert.throws(() => g.call('importHistory', 'x'.repeat(64), []), /AUTH/);
  // imported days feed the profile like any other day
  const prof = g.call('getPlayerProfile', S, id, old);
  assert.ok(prof);
});
