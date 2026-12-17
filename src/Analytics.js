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

/** Personal baseline over the `days` days before `date` (excludes date itself). */
function baseline_(id, date, W, R, days) {
  const s = [], f = [], h = [], r = [];
  for (let i = 1; i <= days; i++) {
    const d = addDays_(date, -i);
    const w = W.get(d + '|' + id);
    if (w) { s.push(w.sleep); f.push(w.fatigue); h.push(w.hours); }
    const x = R.get(d + '|' + id);
    if (x) r.push(x.rpe);
  }
  return { sleep: mean_(s), fatigue: mean_(f), hours: mean_(h), rpe: mean_(r), n: s.length, nr: r.length };
}

function painStreak_(id, date, W) {
  let n = 0;
  for (let i = 0; i < 5; i++) { const w = W.get(addDays_(date, -i) + '|' + id); if (w && w.pain === 'Yes') n++; }
  return n;
}

/**
 * Flags in plain English, each with a suggested action.
 * sev 3 = act before training, 2 = needs attention, 1 = worth knowing.
 */
function assess_(w, rpe, base, painDays) {
  const f = [];
  const add = (code, sev, label, detail, action) => f.push({ code: code, sev: sev, label: label, detail: detail, action: action });
  if (w) {
    if (w.ready === 'No') add('unable', 3, 'Unable to train', 'Said they can\u2019t train today', 'Speak to them before training');
    if (w.pain === 'Yes') {
      const loc = [w.loc1, w.loc2].filter(Boolean).join(' & ');
      add('pain', painDays >= 3 ? 3 : 2, 'Pain' + (loc ? ' \u2014 ' + loc : ''),
        painDays >= 3 ? 'Pain on ' + painDays + ' of the last 5 days' : 'Reported today', 'Refer to medical');
    }
    if (w.sleep !== null && w.sleep <= 2) add('sleep', 2, 'Poor sleep', 'Sleep quality ' + w.sleep + '/5', 'Ask about sleep; consider lighter load');
    else if (w.sleep !== null && base.n >= 5 && base.sleep - w.sleep >= 1.5)
      add('sleep', 1, 'Sleep below usual', w.sleep + '/5 vs usual ' + round1_(base.sleep), 'Keep an eye on it');
    if (w.hours !== null && w.hours < 6) add('hours', 1, 'Short sleep', w.hours + ' hours', 'Keep an eye on it');
    if (w.fatigue !== null && w.fatigue <= 2) add('fatigue', 2, 'High fatigue', 'Fatigue ' + w.fatigue + '/5', 'Consider reducing load');
    else if (w.fatigue !== null && base.n >= 5 && base.fatigue - w.fatigue >= 1.5)
      add('fatigue', 1, 'More tired than usual', w.fatigue + '/5 vs usual ' + round1_(base.fatigue), 'Keep an eye on it');
    if (w.stress === 'Yes') add('stress', 1, 'Stress reported', 'Said they feel stressed', 'Informal check-in');
  }
  if (rpe !== null && rpe !== undefined && base.nr >= 3 && rpe - base.rpe >= 3)
    add('rpe', 1, 'Session felt much harder', 'RPE ' + rpe + ' vs usual ' + round1_(base.rpe), 'Review session demands');
  f.sort((a, b) => b.sev - a.sev);
  return f;
}

function publicWellbeing_(w) {
  if (!w) return null;
  return { sleep: w.sleep, hours: w.hours, stress: w.stress, pain: w.pain, loc1: w.loc1, loc2: w.loc2, fatigue: w.fatigue, ready: w.ready, notes: w.notes, time: w.time };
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
      missingR: rpeExpected && rpe === null,
      usual: { sleep: round1_(base.sleep), fatigue: round1_(base.fatigue), hours: round1_(base.hours), rpe: round1_(base.rpe) }
    };
  });
  const wDone = rows.filter(r => r.w).length;
  const rpes = rows.map(r => r.rpe).filter(x => x !== null);
  return {
    date: date, day: day, rpeExpected: rpeExpected, rows: rows,
    summary: {
      active: players.length,
      wellbeingDone: wDone,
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
    series.push({ date: d, type: dayInfo_(d, days).type, w: publicWellbeing_(w), rpe: r ? r.rpe : null, flags: assess_(w, r ? r.rpe : null, base, painStreak_(p.id, d, W)) });
  }
  const periods = {};
  [7, 14, 28].forEach(n => {
    periods[n] = { current: periodStats_(series.slice(-n)), previous: periodStats_(series.slice(-2 * n, -n)) };
  });
  return { id: p.id, name: p.name, endDate: endDate, series: series, periods: periods };
}
