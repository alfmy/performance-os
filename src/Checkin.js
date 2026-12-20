/**
 * Player check-in API. Players are identified only by their private link token.
 * Public functions here return ONLY the calling player's own state.
 */

function player_(token) {
  if (typeof token !== 'string' || token.length < 8 || token.length > 200) throw Error('Invalid link');
  const p = players_().find(x => x.active && x.token === token);
  if (!p) throw Error('Invalid link');
  return p;
}

function state_(p, pre) {
  // pre: what a save has already read ({date, day, w, r}), so it needn't read the sheets again.
  const date = pre ? pre.date : day_(), day = pre ? pre.day : dayInfo_(date);
  const w = pre && pre.w != null ? pre.w : wellbeingRows_().some(x => x.id === p.id && x.date === date);
  const r = pre && pre.r != null ? pre.r : rpeRows_().some(x => x.id === p.id && x.date === date);
  const base = { name: p.name, date: date, wellbeingDone: w, rpeDone: r, dayType: day.type, rpeStatus: day.rpe };
  let s;
  if (day.type === 'rest') s = { next: '', kind: 'rest', title: 'Rest day', message: 'No check-in needed today. Recover well.' };
  // Extra time after a scheduled close looks exactly like the normal questionnaire: players aren't told about it.
  else if ((day.rpe === 'open' || day.rLate) && !r) s = { next: 'rpe', kind: 'rpe', title: 'How hard was training?', message: 'Rate today\u2019s session from 1 to 10.' };
  // Once staff release RPE, the morning questionnaire is over for the day.
  else if (!w && day.wellness === 'not_open') s = { next: '', kind: 'waiting', title: 'Check-in opens at ' + day.wOpen, message: 'Your morning questions will appear here then.' };
  else if (!w && (day.wellness === 'open' || day.wLate)) s = { next: 'wellness', kind: 'wellness', title: 'Morning check-in', message: 'Six quick questions. About 30 seconds.' };
  else if (!w && day.rpe === 'not_released') s = { next: '', kind: 'waiting', title: 'Morning check-in closed', message: 'It closed at ' + day.wClose + '. Your RPE question will appear here after training.' };
  else if (r) s = { next: '', kind: 'done', title: 'All done for today', message: w ? 'Wellbeing and RPE received. Thank you.' : 'RPE received. Thank you.' };
  else if (!w && day.rpe === 'closed') s = { next: '', kind: 'done', title: 'Nothing more today', message: 'Today\u2019s check-ins are closed.' };
  else if (day.rpe === 'closed') s = { next: '', kind: 'done', title: 'All done for today', message: 'Wellbeing received. RPE is closed for today.' };
  else s = { next: '', kind: 'waiting', title: 'Wellbeing received', message: day.openAt && !day.manual ? 'Your RPE question opens here at ' + day.openAt + ', after training.' : 'Your RPE question will appear here after training.' };
  return Object.assign(base, s);
}

/** Public: current questionnaire for this player. */
function checkinState(token) {
  return state_(player_(token));
}

function validateWellness_(d) {
  const score = x => Number.isInteger(x) && x >= 1 && x <= 5;
  const yn = x => x === 'Yes' || x === 'No';
  ['loc1', 'loc2', 'notes'].forEach(k => { if (d[k] === undefined || d[k] === null) d[k] = ''; });
  if (
    !score(d.sleep) || !score(d.fatigue) ||
    typeof d.hours !== 'number' || !isFinite(d.hours) || d.hours < 0 || d.hours > 24 || (d.hours * 2) % 1 !== 0 ||
    !yn(d.stress) || !yn(d.pain) || !yn(d.ready) ||
    [d.loc1, d.loc2, d.notes].some(x => typeof x !== 'string' || x.length > 500) ||
    (d.pain === 'Yes' && !d.loc1.trim())
  ) throw Error('Please answer every question.');
}

/**
 * Public: record a submission. Idempotent — if the entry already exists
 * (e.g. the first attempt saved but the phone lost the response), the player
 * is told it was received rather than shown an error.
 */
function submitCheckin(token, d) {
  const p = player_(token);
  if (!d || (d.type !== 'wellness' && d.type !== 'rpe')) throw Error('Unknown questionnaire. Please refresh.');
  if (d.type === 'wellness') validateWellness_(d);
  else if (!Number.isInteger(d.rpe) || d.rpe < 1 || d.rpe > 10) throw Error('Choose a score from 1 to 10.');

  const lock = LockService.getScriptLock();
  if (!lock.tryLock(25000)) throw Error('Lots of check-ins right now. Please tap submit again.');
  let duplicate = false, pre = null, late = false, deadline = '';
  try {
    // Answers saved on the phone without signal carry the time they were given (d.at). They count for that
    // time only if it was earlier today and at most 12 hours ago; otherwise the server's own clock decides.
    const real = new Date(), at = Number(d.at), saved = d.at != null && isFinite(at) && at < real.getTime() - 60000
      && real.getTime() - at <= 12 * 3600000 && day_(new Date(at)) === day_(real);
    const now = saved ? new Date(at) : real, date = day_(now);
    let map;
    if (saved) {
      map = Object.assign({}, days_());
      Object.defineProperty(map, '__today', { value: date });
      Object.defineProperty(map, '__now', { value: Utilities.formatDate(now, tz_(), 'HH:mm') });
    }
    const day = dayInfo_(date, map);
    pre = saved ? null : { date: date, day: day };
    if (d.type === 'wellness') {
      if (pre) pre.w = true;
      if (wellbeingRows_().some(x => x.id === p.id && x.date === date)) duplicate = true;
      else {
        if (day.type === 'rest') throw Error('Rest day \u2014 no check-in needed today.');
        if (day.wellness === 'not_open') throw Error('The morning check-in opens at ' + day.wOpen + '.');
        if (day.wellness !== 'open' && !day.wLate) throw Error('The morning check-in has closed for today.');
        // Sent in the extra time after the deadline: kept as Late so staff can follow it up.
        late = !!day.wLate; deadline = late ? day.wClose : '';
        const ws = sheet_(SHEETS.wellbeing);
        if (late && ws.getRange(1, 13).getValue() !== 'Late') ws.getRange(1, 13).setValue('Late');
        ws.appendRow([
          now, date, p.id, d.sleep, d.hours, d.stress, d.pain,
          d.pain === 'Yes' ? safeText_(d.loc1.trim()) : '',
          d.pain === 'Yes' ? safeText_(d.loc2.trim()) : '',
          d.fatigue, d.ready, safeText_(d.notes.trim())
        ].concat(late ? ['Late'] : []));
      }
    } else {
      if (pre) pre.r = true;
      if (rpeRows_().some(x => x.id === p.id && x.date === date)) duplicate = true;
      else {
        if (day.type === 'rest' || (day.rpe !== 'open' && !day.rLate)) throw Error(day.rpe === 'closed' ? 'RPE is closed for today.' : 'RPE isn\u2019t open yet. It appears after training.');
        const t = sheet_(SHEETS.rpe);
        if (t.getRange(1, 1, 1, 4).getValues()[0].join('|') !== 'Timestamp|Date|ID|RPE') throw Error('RPE database upgrade required');
        late = !!day.rLate; deadline = late ? day.closeAt : '';
        if (late && t.getRange(1, 5).getValue() !== 'Late') t.getRange(1, 5).setValue('Late');
        t.appendRow([now, date, p.id, d.rpe].concat(late ? ['Late'] : []));
      }
    }
    SpreadsheetApp.flush();
  } finally {
    lock.releaseLock();
  }

  // The legacy Overview sheet is rebuilt by the 5-minute trigger, not while the player waits.
  if (!duplicate) { try { props_().setProperty('overview_dirty', '1'); } catch (e) { console.error('overview mark', e); } }

  const label = d.type === 'rpe' ? 'RPE' : 'Wellbeing';
  return {
    ok: true,
    duplicate: duplicate,
    late: late, deadline: deadline,
    message: duplicate ? label + ' was already received \u2014 you\u2019re all set.' : label + ' received.',
    time: Utilities.formatDate(new Date(), tz_(), 'HH:mm'),
    state: state_(p, pre)
  };
}
