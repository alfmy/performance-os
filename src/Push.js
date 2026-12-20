/**
 * Push reminders through Firebase Cloud Messaging (HTTP v1).
 *
 * The secret sending key (a Firebase service account) lives only in Script Properties as
 * FCM_SERVICE_ACCOUNT. It is never sent to a browser, never in the repository.
 * Players opt in on their own phone; their device token is stored in the "Push" sheet.
 * A time trigger (every 5 minutes, installed by setupReminders) sends reminders that follow the Plan,
 * each at most once a day, and only to players who still have something to answer.
 */
const PUSH_HEADERS = ['Player ID', 'Device token', 'Device', 'Added', 'Last sent', 'Last error'];
const PUSH_MAX_DEVICES = 4;      // per player: phone, tablet, a reinstall...
const PUSH_NUDGE_MIN = 15;       // minutes before a window closes
const PUSH_EARLY_MIN = 30;       // extra, earlier nudge for players whose last answer came in late
const FCM_SCOPE = 'https://www.googleapis.com/auth/firebase.messaging';

function pushKey_() {
  const raw = props_().getProperty('FCM_SERVICE_ACCOUNT');
  if (!raw) return null;
  let j; try { j = JSON.parse(raw); } catch (e) { throw Error('FCM_SERVICE_ACCOUNT is not valid JSON. Paste the whole key file again.'); }
  if (!j.project_id || !j.client_email || !j.private_key) throw Error('FCM_SERVICE_ACCOUNT is missing project_id, client_email or private_key.');
  return { projectId: j.project_id, email: j.client_email, key: j.private_key };
}

function b64url_(s) {
  return Utilities.base64EncodeWebSafe(typeof s === 'string' ? Utilities.newBlob(s).getBytes() : s).replace(/=+$/, '');
}

/** OAuth access token for FCM, signed with the service account (RS256 JWT). Cached for 55 minutes. */
function fcmToken_(k) {
  const c = CacheService.getScriptCache(), hit = c.get('fcm_at');
  if (hit) return hit;
  const now = Math.floor(Date.now() / 1000);
  const input = b64url_(JSON.stringify({ alg: 'RS256', typ: 'JWT' })) + '.' +
    b64url_(JSON.stringify({ iss: k.email, scope: FCM_SCOPE, aud: 'https://oauth2.googleapis.com/token', iat: now, exp: now + 3600 }));
  const jwt = input + '.' + b64url_(Utilities.computeRsaSha256Signature(input, k.key));
  const r = UrlFetchApp.fetch('https://oauth2.googleapis.com/token', {
    method: 'post', muteHttpExceptions: true,
    payload: { grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: jwt }
  });
  const j = JSON.parse(r.getContentText() || '{}');
  if (r.getResponseCode() !== 200 || !j.access_token) throw Error('Google refused the sending key: ' + (j.error_description || j.error || r.getResponseCode()));
  c.put('fcm_at', j.access_token, 3300);
  return j.access_token;
}

function pushRows_() {
  const s = ensureSheet_('Push', PUSH_HEADERS);
  const v = s.getLastRow() > 1 ? s.getRange(2, 1, s.getLastRow() - 1, PUSH_HEADERS.length).getValues() : [];
  return v.map((r, i) => ({ row: i + 2, id: String(r[0]), token: String(r[1]), device: String(r[2] || ''), added: r[3], sent: r[4], err: String(r[5] || '') }))
    .filter(r => r.id && r.token);
}

/** Device counts per player, for the staff screens. */
function pushCounts_() {
  const m = {};
  pushRows_().forEach(r => { m[r.id] = (m[r.id] || 0) + 1; });
  return m;
}

function cleanDeviceToken_(t) {
  if (typeof t !== 'string' || t.length < 20 || t.length > 4096 || !/^[\w:.\-]+$/.test(t)) throw Error('Reminders could not be set up on this phone. Try again.');
  return t;
}

/** Public (player): remember this phone for reminders. */
function savePushToken(token, deviceToken, device) {
  const p = player_(token), t = cleanDeviceToken_(deviceToken);
  const dev = String(device || '').replace(/[^\w .,()\/-]/g, '').slice(0, 60);
  const lock = LockService.getScriptLock(); lock.waitLock(20000);
  try {
    const s = ensureSheet_('Push', PUSH_HEADERS), rows = pushRows_();
    const same = rows.find(r => r.token === t);
    if (same) {
      // The same phone may have been passed to another player: the last one to switch on owns it.
      s.getRange(same.row, 1, 1, 3).setValues([[p.id, t, dev]]);
    } else {
      s.appendRow([p.id, t, dev, new Date(), '', '']);
      // Keep only the newest few devices per player.
      const mine = pushRows_().filter(r => r.id === p.id);
      mine.slice(0, Math.max(0, mine.length - PUSH_MAX_DEVICES)).reverse().forEach(r => s.deleteRow(r.row));
    }
  } finally { lock.releaseLock(); }
  return { on: true };
}

/** Public (player): stop reminders on this phone. */
function removePushToken(token, deviceToken) {
  const p = player_(token), t = cleanDeviceToken_(deviceToken);
  const lock = LockService.getScriptLock(); lock.waitLock(20000);
  try {
    const s = ensureSheet_('Push', PUSH_HEADERS);
    pushRows_().filter(r => r.token === t && r.id === p.id).reverse().forEach(r => s.deleteRow(r.row));
  } finally { lock.releaseLock(); }
  return { on: false };
}

/**
 * Send one notification to every device of the given players.
 * Devices that Google reports as gone are removed. Returns {devices, sent, failed, removed, errors}.
 */
function sendPush_(ids, msg) {
  const k = pushKey_();
  const out = { devices: 0, sent: 0, failed: 0, removed: 0, errors: [] };
  if (!k) { out.errors.push('No sending key'); return out; }
  const want = new Set(ids.map(String));
  const targets = pushRows_().filter(r => want.has(r.id));
  out.devices = targets.length;
  if (!targets.length) return out;
  const at = fcmToken_(k);
  const url = 'https://fcm.googleapis.com/v1/projects/' + encodeURIComponent(k.projectId) + '/messages:send';
  const reqs = targets.map(r => ({
    url: url, method: 'post', contentType: 'application/json', muteHttpExceptions: true,
    headers: { Authorization: 'Bearer ' + at },
    payload: JSON.stringify({ message: {
      token: r.token,
      // Data only: the app's service worker shows it, the same way on Android and iPhone.
      data: { title: String(msg.title), body: String(msg.body || ''), tag: String(msg.tag || 'pos'), url: './' },
      webpush: { headers: { Urgency: 'high', TTL: String(msg.ttl || 3 * 3600) } }
    } })
  }));
  const res = UrlFetchApp.fetchAll(reqs), gone = [], now = new Date();
  const s = ensureSheet_('Push', PUSH_HEADERS);
  res.forEach((r, i) => {
    const code = r.getResponseCode(), row = targets[i].row;
    if (code === 200) { out.sent++; s.getRange(row, 5, 1, 2).setValues([[now, '']]); return; }
    let e = {}; try { e = JSON.parse(r.getContentText()).error || {}; } catch (x) {}
    const detail = JSON.stringify(e.details || []);
    if (code === 404 || /UNREGISTERED/.test(detail) || (code === 400 && /registration token/i.test(e.message || ''))) gone.push(row);
    else { out.failed++; out.errors.push(code + ' ' + (e.status || '') + ' ' + (e.message || '')); s.getRange(row, 6).setValue(String(code + ' ' + (e.status || '')).slice(0, 80)); }
  });
  gone.sort((a, b) => b - a).forEach(row => s.deleteRow(row));
  out.removed = gone.length;
  return out;
}

/* ---------- What to send, and when ---------- */

function hmAdd_(hm, min) {
  const t = Number(hm.slice(0, 2)) * 60 + Number(hm.slice(3)) + min;
  if (t < 0) return '00:00';
  return ('0' + Math.floor(t / 60)).slice(-2) + ':' + ('0' + (t % 60)).slice(-2);
}

/** Reminders due right now (pure: given today's day info and the time). */
function dueReminders_(info, now) {
  const due = [];
  if (info.type !== 'training') return due;
  if (info.wellness === 'open') {
    if (info.wClose && now >= hmAdd_(info.wClose, -PUSH_EARLY_MIN) && now < hmAdd_(info.wClose, -PUSH_NUDGE_MIN)) due.push({ key: 'w-early', who: 'wellness', only: 'lateW', title: 'Check-in closes at ' + info.wClose, body: 'You haven\u2019t done today\u2019s check-in yet.' });
    if (info.wOpen && now >= info.wOpen) due.push({ key: 'w-open', who: 'wellness', title: 'Good morning! Your check-in is open', body: 'Six quick questions, about 30 seconds.' });
    if (info.wClose && now >= hmAdd_(info.wClose, -PUSH_NUDGE_MIN)) due.push({ key: 'w-last', who: 'wellness', title: 'Check-in closes at ' + info.wClose, body: 'You haven\u2019t done today\u2019s check-in yet.' });
  }
  if (info.rpe === 'open') {
    if (info.closeAt && now >= hmAdd_(info.closeAt, -PUSH_EARLY_MIN) && now < hmAdd_(info.closeAt, -PUSH_NUDGE_MIN)) due.push({ key: 'r-early', who: 'rpe', only: 'lateR', title: 'RPE closes at ' + info.closeAt, body: 'You haven\u2019t rated today\u2019s session yet.' });
    due.push({ key: 'r-open', who: 'rpe', title: 'How hard was training?', body: 'RPE is open. One tap, from 1 to 10.' });
    if (info.closeAt && now >= hmAdd_(info.closeAt, -PUSH_NUDGE_MIN)) due.push({ key: 'r-last', who: 'rpe', title: 'RPE closes at ' + info.closeAt, body: 'You haven\u2019t rated today\u2019s session yet.' });
  }
  return due;
}

/**
 * Runs every 5 minutes (trigger) and right after staff release RPE.
 * Each reminder goes out at most once a day, only to active players who haven't answered yet.
 */
function pushReminders() {
  // Rebuild the legacy Overview sheet if answers arrived since the last run (kept out of the player's save).
  try { if (props_().getProperty('overview_dirty')) { props_().deleteProperty('overview_dirty'); refreshDashboard_(); } } catch (e) { console.error('overview refresh', e); }
  if (!props_().getProperty('FCM_SERVICE_ACCOUNT') || props_().getProperty('push_paused') === '1') return [];
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(10000)) return [];
  const log = [];
  try {
    const date = day_(), info = dayInfo_(date), now = nowHm_(), P = props_();
    // Forget markers from earlier days.
    Object.keys(P.getProperties()).forEach(k => { if (k.indexOf('pushed:') === 0 && k.indexOf('pushed:' + date + ':') !== 0) P.deleteProperty(k); });
    const due = dueReminders_(info, now).filter(d => !P.getProperty('pushed:' + date + ':' + d.key));
    if (!due.length) return log;
    const active = players_().filter(p => p.active).map(p => p.id);
    const WR = wellbeingRows_(), RR = rpeRows_();
    const wDone = new Set(WR.filter(r => r.date === date).map(r => r.id));
    const rDone = new Set(RR.filter(r => r.date === date).map(r => r.id));
    // Players whose most recent earlier answer came in after the deadline get the extra, earlier nudge.
    const lastLate = rows => { const m = {}; rows.filter(r => r.date < date).forEach(r => { if (!m[r.id] || m[r.id].date <= r.date) m[r.id] = r; }); return new Set(Object.keys(m).filter(id => m[id].late)); };
    const wasLate = { lateW: lastLate(WR), lateR: lastLate(RR) };
    // If two reminders for the same questionnaire are due at once (e.g. the trigger was late), send only the later one.
    const last = {}; due.forEach(d => { last[d.who] = d; });
    due.forEach(d => {
      P.setProperty('pushed:' + date + ':' + d.key, nowHm_());
      if (last[d.who] !== d) return;
      const ids = active.filter(id => (d.who === 'wellness' ? !wDone.has(id) : !rDone.has(id)) && (!d.only || wasLate[d.only].has(id)));
      const r = ids.length ? sendPush_(ids, { title: d.title, body: d.body, tag: d.who }) : { devices: 0, sent: 0 };
      log.push(d.key + ': ' + r.sent + ' sent to ' + ids.length + ' players' + (r.failed ? ', ' + r.failed + ' failed' : ''));
    });
  } finally { lock.releaseLock(); }
  if (log.length) audit_('system', 'Reminders', log.join(' \u00b7 '));
  return log;
}

/* ---------- Setup and staff tools ---------- */

/**
 * Run once from the Apps Script editor (select it, click Run, allow access).
 * Installs the 5-minute reminder trigger and checks that Google accepts the sending key.
 */
function setupReminders() {
  const has = ScriptApp.getProjectTriggers().some(t => t.getHandlerFunction() === 'pushReminders');
  if (!has) ScriptApp.newTrigger('pushReminders').timeBased().everyMinutes(5).create();
  const msg = checkPushSetup_();
  Logger.log((has ? 'Trigger already there. ' : 'Trigger installed (every 5 minutes). ') + msg);
  return msg;
}

/** Proves the key works without sending anything: a validate-only request with a made-up device. */
function checkPushSetup_() {
  const k = pushKey_();
  if (!k) return 'No FCM_SERVICE_ACCOUNT in Script Properties yet.';
  CacheService.getScriptCache().remove('fcm_at');
  const at = fcmToken_(k);
  const r = UrlFetchApp.fetch('https://fcm.googleapis.com/v1/projects/' + encodeURIComponent(k.projectId) + '/messages:send', {
    method: 'post', contentType: 'application/json', muteHttpExceptions: true, headers: { Authorization: 'Bearer ' + at },
    payload: JSON.stringify({ validate_only: true, message: { token: 'check-only-not-a-real-device', data: { title: 'check' } } })
  });
  const code = r.getResponseCode();
  if (code === 401 || code === 403) return 'Google refused the key (' + code + '): ' + r.getContentText().slice(0, 200);
  return 'Sending key works for project ' + k.projectId + ' (Google answered ' + code + ' to a test with a made-up phone, as expected).';
}

/** Public (staff): reminder status for the Settings screen. */
function getPushInfo(session) {
  requireStaff_(session);
  let key = false, err = '';
  try { key = !!pushKey_(); } catch (e) { err = e.message; }
  let trigger = null;
  try { trigger = ScriptApp.getProjectTriggers().some(t => t.getHandlerFunction() === 'pushReminders'); } catch (e) { trigger = null; }
  const counts = pushCounts_();
  const date = day_(), P = props_();
  const sentToday = ['w-open', 'w-last', 'r-open', 'r-last'].filter(k => P.getProperty('pushed:' + date + ':' + k))
    .map(k => ({ key: k, at: P.getProperty('pushed:' + date + ':' + k) }));
  return { key: key, keyError: err, trigger: trigger, paused: P.getProperty('push_paused') === '1', players: Object.keys(counts).length, counts: counts, sentToday: sentToday, nudge: PUSH_NUDGE_MIN };
}

/** Public (staff): send a test reminder to one player's phones. */
function sendTestPush(session, id) {
  const me = requireStaff_(session);
  const p = players_().find(x => x.id === String(id));
  if (!p) throw Error('Player not found.');
  const r = sendPush_([p.id], { title: 'Test reminder', body: 'Reminders are working on this phone. Sent by ' + me.name + '.', tag: 'test', ttl: 600 });
  audit_(me.email, 'Sent test reminder', p.name + ': ' + r.sent + '/' + r.devices);
  if (!r.devices) throw Error(p.name + ' hasn\u2019t turned on reminders yet.');
  if (!r.sent) throw Error('Not delivered' + (r.removed ? ': that phone no longer accepts reminders, so it was removed.' : ': ' + (r.errors[0] || 'unknown error')));
  return r;
}

/** Public (staff): pause or resume all automatic reminders. */
function setPushPaused(session, paused) {
  const me = requireStaff_(session);
  if (paused) props_().setProperty('push_paused', '1'); else props_().deleteProperty('push_paused');
  audit_(me.email, paused ? 'Paused reminders' : 'Resumed reminders', '');
  return getPushInfo(session);
}

/** After today's times change: reminders whose (new) time is still ahead can go out again today. */
function rearmReminders_() {
  const date = day_(), info = dayInfo_(date), now = nowHm_(), P = props_();
  const at = { 'w-open': info.wOpen, 'w-early': info.wClose && hmAdd_(info.wClose, -PUSH_EARLY_MIN), 'w-last': info.wClose && hmAdd_(info.wClose, -PUSH_NUDGE_MIN), 'r-open': info.openAt, 'r-early': info.closeAt && hmAdd_(info.closeAt, -PUSH_EARLY_MIN), 'r-last': info.closeAt && hmAdd_(info.closeAt, -PUSH_NUDGE_MIN) };
  Object.keys(at).forEach(k => { if (at[k] && now < at[k]) P.deleteProperty('pushed:' + date + ':' + k); });
}
