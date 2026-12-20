/**
 * Pure analytics: turns raw check-ins into decisions.
 * No spreadsheet access here, so everything is unit-testable.
 */

function addDays_(date, n) {
  const p = date.split('-').map(Number);
  return new Date(Date.UTC(p[0], p[1] - 1, p[2] + n)).toISOString().slice(0, 10);
}
function mean_(a) {
  a = a.filter(x => typeof x === 'number' && isFinite(x));
  return a.length ? a.reduce((s, x) => s + x, 0) / a.length : null;
}
function round1_(x) { return x === null || x === undefined ? null : Math.round(x * 10) / 10; }
function index_(rows) { const m = new Map(); rows.forEach(r => m.set(r.date + '|' + r.id, r)); return m; }

/* Z-scores (the owner's method, v0.6.9): each player against their own rolling 28 days before today.
   Shown once there are at least 7 earlier check-ins. Review at 1.5 SD worse than usual, act at 2 SD. */
const Z_DAYS = 28, Z_MIN = 7, Z_REVIEW = 1.5, Z_ACT = 2;

function sd_(a, m) {
  if (a.length < 2) return null;
  return Math.sqrt(a.reduce((t, x) => t + (x - m) * (x - m), 0) / (a.length - 1));
}
function isNum_(x) { return typeof x === 'number' && isFinite(x); }

/** Personal baseline over the `days` days before `date` (excludes date itself): mean, SD and history. */
// The same player-and-date baseline is asked for many times in one request (today, the grid, the 7 prefetched days).
const BASE_MEMO_ = new WeakMap();
function baseline_(id, date, W, R, days) {
  let m = BASE_MEMO_.get(W);
  if (!m) { m = new Map(); BASE_MEMO_.set(W, m); }
  const key = id + '|' + date + '|' + days + '|' + W.size + '|' + R.size;
  if (!m.has(key)) m.set(key, baselineCalc_(id, date, W, R, days));
  return m.get(key);
}
function baselineCalc_(id, date, W, R, days) {
  const s = [], f = [], h = [], r = [], ws = [];
  for (let i = 1; i <= days; i++) {
    const d = addDays_(date, -i);
    const w = W.get(d + '|' + id);
    if (w) { ws.push(w); if (isNum_(w.sleep)) s.push(w.sleep); if (isNum_(w.fatigue)) f.push(w.fatigue); if (isNum_(w.hours)) h.push(w.hours); }
    const x = R.get(d + '|' + id);
    if (x && isNum_(x.rpe)) r.push(x.rpe);
  }
  const b = { sleep: mean_(s), fatigue: mean_(f), hours: mean_(h), rpe: mean_(r), n: ws.length, nr: r.length };
  b.sd = { sleep: sd_(s, b.sleep), fatigue: sd_(f, b.fatigue), hours: sd_(h, b.hours), rpe: sd_(r, b.rpe) };
  // Total wellness: the sum of the three item z-scores, scaled by how much that sum varies for this player,
  // so it reads on the same scale as the items (1 = one usual day-to-day swing).
  const items = ['sleep', 'hours', 'fatigue'];
  if (items.every(k => b.sd[k] > 0)) {
    const sums = ws.filter(w => items.every(k => isNum_(w[k]))).map(w => items.reduce((t, k) => t + (w[k] - b[k]) / b.sd[k], 0));
    b.sd.total = sd_(sums, mean_(sums));
  } else b.sd.total = null;
  return b;
}

/** Today's z-scores against the baseline. null = not enough history, or the player always gives the same answer. */
function zScores_(w, rpe, base) {
  const z = (v, k, n) => n >= Z_MIN && isNum_(v) && base.sd[k] > 0 ? Math.round((v - base[k]) / base.sd[k] * 100) / 100 : null;
  const out = { sleep: null, hours: null, fatigue: null, total: null, rpe: z(rpe, 'rpe', base.nr), n: base.n, nr: base.nr, min: Z_MIN };
  if (w) {
    out.sleep = z(w.sleep, 'sleep', base.n); out.hours = z(w.hours, 'hours', base.n); out.fatigue = z(w.fatigue, 'fatigue', base.n);
    if (out.sleep !== null && out.hours !== null && out.fatigue !== null && base.sd.total > 0) {
      const sum = ['sleep', 'hours', 'fatigue'].reduce((t, k) => t + (w[k] - base[k]) / base.sd[k], 0);
      out.total = Math.round(sum / base.sd.total * 100) / 100;
    }
  }
  return out;
}
function fmtZ_(z) { const r = Math.round(z * 10) / 10; return (r > 0 ? '+' : r < 0 ? '\u2212' : '') + Math.abs(r).toFixed(1); }

function painStreak_(id, date, W) {
  let n = 0;
  for (let i = 0; i < 5; i++) { const w = W.get(addDays_(date, -i) + '|' + id); if (w && w.pain === 'Yes') n++; }
  return n;
}

/**
 * Flags in plain English: facts, no advice (the staff decide).
 * sev 3 = act now, 2 = review, 1 = worth knowing.
 */
function assess_(w, rpe, base, painDays) {
  const f = [], z = zScores_(w, rpe, base);
  const band = v => v === null ? 0 : v <= -Z_ACT ? 3 : v <= -Z_REVIEW ? 2 : 0; // lower = worse than usual
  const zTxt = (k, v) => z[k] === null ? '' : ' \u00b7 z ' + fmtZ_(z[k]) + ' (usual ' + round1_(base[k]) + ')';
  const add = (code, sev, label, detail) => f.push({ code: code, sev: sev, label: label, detail: detail });
  if (w) {
    if (w.ready === 'No') add('unable', 3, 'Unable to train', 'Said they can\u2019t train today');
    if (w.pain === 'Yes') {
      const loc = [w.loc1, w.loc2].filter(Boolean).join(' & ');
      add('pain', painDays >= 3 ? 3 : 2, 'Pain' + (loc ? ' \u2014 ' + loc : ''),
        painDays >= 3 ? 'Pain on ' + painDays + ' of the last 5 days' : 'Reported today');
    }
    // Each item: the plain answer and the player's own z-score; the higher of the two decides the band.
    const item = (k, absSev, absLabel, zLabel, detail) => {
      const zs = band(z[k]), sev = Math.max(absSev, zs);
      if (sev) add(k, sev, absSev >= zs ? absLabel : zLabel, detail + zTxt(k));
    };
    if (w.sleep !== null) item('sleep', w.sleep <= 2 ? 2 : 0, 'Poor sleep', 'Sleep quality well below usual', 'Sleep quality ' + w.sleep + '/5');
    if (w.hours !== null) item('hours', w.hours < 6 ? 1 : 0, 'Short sleep', 'Sleep hours well below usual', w.hours + ' hours');
    if (w.fatigue !== null) item('fatigue', w.fatigue <= 2 ? 2 : 0, 'High fatigue', 'More fatigued than usual', 'Fatigue ' + w.fatigue + '/5');
    if (band(z.total)) add('wellness', band(z.total), 'Overall wellness below usual', 'Wellness z ' + fmtZ_(z.total) + ' (sleep, hours and fatigue together)');
    if (w.stress === 'Yes') add('stress', 1, 'Stress reported', 'Said they feel stressed');
  }
  // RPE: higher than usual = the session felt harder. Before 7 earlier scores, the old rule (3+ above usual) stands in.
  if (rpe !== null && rpe !== undefined) {
    if (z.rpe !== null) { const b = z.rpe >= Z_ACT ? 3 : z.rpe >= Z_REVIEW ? 2 : 0; if (b) add('rpe', b, 'Session felt harder than usual', 'RPE ' + rpe + zTxt('rpe')); }
    else if (base.nr >= 3 && rpe - base.rpe >= 3) add('rpe', 1, 'Session felt much harder', 'RPE ' + rpe + ' vs usual ' + round1_(base.rpe));
  }
  f.sort((a, b) => b.sev - a.sev);
  return f;
}

function publicWellbeing_(w) {
  if (!w) return null;
  return { sleep: w.sleep, hours: w.hours, stress: w.stress, pain: w.pain, loc1: w.loc1, loc2: w.loc2, fatigue: w.fatigue, ready: w.ready, notes: w.notes, time: w.time, late: !!w.late };
}

/** Squad picture for one date. */
function buildDay_(date, players, W, R, days) {
  const day = dayInfo_(date, days);
  const anyRpe = players.some(p => R.has(date + '|' + p.id));
  const rpeExpected = day.type === 'training' && (day.rpe !== 'not_released' || anyRpe);
  const rows = players.map(p => {
    const w = W.get(date + '|' + p.id) || null;
    const r = R.get(date + '|' + p.id);
    const rpe = r ? r.rpe : null;
    const base = baseline_(p.id, date, W, R, 28);
    const flags = assess_(w, rpe, base, painStreak_(p.id, date, W));
    const score = flags.reduce((s, x) => s + x.sev, 0);
    return {
      id: p.id, name: p.name,
      w: publicWellbeing_(w), rpe: rpe,
      flags: flags, score: score, attention: score >= 2,
      missingW: day.type === 'training' && !w,
      lateW: !!(w && w.late), lateR: !!(r && r.late),
      missingR: rpeExpected && rpe === null,
      usual: { sleep: round1_(base.sleep), fatigue: round1_(base.fatigue), hours: round1_(base.hours), rpe: round1_(base.rpe) },
      z: zScores_(w, rpe, base)
    };
  });
  const wDone = rows.filter(r => r.w).length;
  const rpes = rows.map(r => r.rpe).filter(x => x !== null);
  return {
    date: date, day: day, rpeExpected: rpeExpected, rows: rows,
    summary: {
      active: players.length,
      wellbeingDone: wDone,
      late: rows.filter(r => r.lateW || r.lateR).length,
      wellbeingRequired: day.type === 'training' ? players.length : 0,
      rpeDone: rpes.length,
      rpeRequired: rpeExpected ? players.length : 0,
      avgRpe: round1_(mean_(rpes)),
      attention: rows.filter(r => r.attention).length
    }
  };
}

/** Daily squad series for trends (most recent last). */
function squadSeries_(endDate, n, players, W, R, days) {
  const out = [];
  for (let i = n - 1; i >= 0; i--) {
    const d = addDays_(endDate, -i), info = dayInfo_(d, days);
    const ws = players.map(p => W.get(d + '|' + p.id)).filter(Boolean);
    const rs = players.map(p => R.get(d + '|' + p.id)).filter(Boolean);
    // A past day with no data and no staff setting was most likely a day off: don't score it as 0%.
    const type = !days[d] && !ws.length && !rs.length && i > 0 ? 'rest' : info.type;
    out.push({
      date: d, type: type,
      wCompliance: type === 'training' && players.length ? Math.round(ws.length / players.length * 100) : null,
      rpeCompliance: type === 'training' && rs.length && players.length ? Math.round(rs.length / players.length * 100) : null,
      avgRpe: round1_(mean_(rs.map(x => x.rpe))),
      avgSleep: round1_(mean_(ws.map(x => x.sleep))),
      avgFatigue: round1_(mean_(ws.map(x => x.fatigue))),
      avgHours: round1_(mean_(ws.map(x => x.hours)))
    });
  }
  return out;
}

function periodStats_(series) {
  const ws = series.filter(x => x.w), train = series.filter(x => x.type === 'training');
  return {
    sleep: round1_(mean_(ws.map(x => x.w.sleep))),
    hours: round1_(mean_(ws.map(x => x.w.hours))),
    fatigue: round1_(mean_(ws.map(x => x.w.fatigue))),
    rpe: round1_(mean_(series.map(x => x.rpe))),
    painDays: ws.filter(x => x.w.pain === 'Yes').length,
    stressDays: ws.filter(x => x.w.stress === 'Yes').length,
    unableDays: ws.filter(x => x.w.ready === 'No').length,
    compliance: train.length ? Math.round(train.filter(x => x.w).length / train.length * 100) : null,
    entries: ws.length
  };
}

/** One player's last 56 days with 7/14/28-day summaries vs the period before. */
function buildProfile_(p, endDate, W, R, days) {
  const series = [];
  for (let i = 55; i >= 0; i--) {
    const d = addDays_(endDate, -i), w = W.get(d + '|' + p.id) || null, r = R.get(d + '|' + p.id);
    const base = baseline_(p.id, d, W, R, 28);
    series.push({ date: d, type: dayInfo_(d, days).type, w: publicWellbeing_(w), rpe: r ? r.rpe : null, rpeLate: !!(r && r.late), flags: assess_(w, r ? r.rpe : null, base, painStreak_(p.id, d, W)), z: zScores_(w, r ? r.rpe : null, base) });
  }
  const periods = {};
  [7, 14, 28].forEach(n => {
    periods[n] = { current: periodStats_(series.slice(-n)), previous: periodStats_(series.slice(-2 * n, -n)) };
  });
  return { id: p.id, name: p.name, endDate: endDate, series: series, periods: periods };
}

/** One word for a player's day, the same rules as Today: stop / act / rev / ok. */
function status_(flags) {
  if (flags.some(f => f.code === 'unable')) return 'stop';
  if (flags.length && flags[0].sev === 3) return 'act';
  return flags.reduce((t, f) => t + f.sev, 0) >= 2 ? 'rev' : 'ok';
}

/**
 * Squad heat-map: every active player over the `n` days up to `endDate` (most recent last).
 * s: 'stop' can't train · 'act' act now · 'rev' review · 'ok' answered, nothing stands out ·
 *    'miss' training day, no answer · 'rest' rest day · 'none' before the player had any data.
 */
function squadGrid_(endDate, n, players, W, R, days) {
  const dates = [];
  for (let i = n - 1; i >= 0; i--) dates.push(addDays_(endDate, -i));
  const types = dates.map(d => {
    const any = players.some(p => W.has(d + '|' + p.id) || R.has(d + '|' + p.id));
    return !days[d] && !any && d !== endDate ? 'rest' : dayInfo_(d, days).type;
  });
  const rows = players.map(p => ({
    id: p.id, name: p.name,
    cells: dates.map((d, i) => {
      const w = W.get(d + '|' + p.id) || null, r = R.get(d + '|' + p.id), rpe = r ? r.rpe : null;
      if (!w && rpe === null) return { s: types[i] === 'rest' ? 'rest' : 'miss' };
      const flags = assess_(w, rpe, baseline_(p.id, d, W, R, 28), painStreak_(p.id, d, W));
      return { s: status_(flags), w: !!w, rpe: rpe, t: flags.filter(f => f.sev >= 2).map(f => f.label).slice(0, 3) };
    })
  }));
  return { dates: dates, types: types, rows: rows };
}
