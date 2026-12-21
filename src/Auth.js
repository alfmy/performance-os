/**
 * Practitioner authentication and server-side authorisation.
 *
 * - Staff accounts live in Script Properties (not in the spreadsheet), with
 *   salted, iterated SHA-256 password hashes.
 * - Sessions are random 244-bit tokens. Only a SHA-256 of the token is stored
 *   server-side, so a leaked properties dump cannot be replayed.
 * - Every practitioner API call passes the session token and is checked by
 *   requireStaff_() before any data is read. Player tokens never grant access.
 * - Failed sign-ins are rate limited per email and globally.
 */
const SESSION_HOURS = 12;
const PW_ITER = 1500;
const MIN_PW = 10;

function props_() { return PropertiesService.getScriptProperties(); }
function staffList_() { return JSON.parse(props_().getProperty('staff') || '[]'); }
function saveStaff_(l) { props_().setProperty('staff', JSON.stringify(l)); }

function sha_(s) {
  return Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, s, Utilities.Charset.UTF_8)
    .map(b => ((b + 256) % 256).toString(16).padStart(2, '0')).join('');
}
function hashPw_(pw, salt) {
  let h = sha_(salt + ':' + pw);
  for (let i = 1; i < PW_ITER; i++) h = sha_(salt + h);
  return h;
}
function randomToken_() { return (Utilities.getUuid() + Utilities.getUuid()).replace(/-/g, ''); }
function safeEq_(a, b) {
  a = String(a); b = String(b);
  let diff = a.length ^ b.length;
  for (let i = 0; i < Math.max(a.length, b.length); i++) diff |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
  return diff === 0;
}
function normEmail_(e) {
  e = String(e || '').trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e) || e.length > 200) throw Error('Enter a valid email address.');
  return e;
}
function checkPw_(pw) {
  if (typeof pw !== 'string' || pw.length < MIN_PW || pw.length > 200) throw Error('Password must be at least ' + MIN_PW + ' characters.');
}
function publicUser_(u) { return { email: u.email, name: u.name, role: u.role, pending: !u.hash }; }

/* ---------- Sessions ---------- */

function createSession_(email) {
  const token = randomToken_();
  const p = props_();
  // prune expired sessions
  const all = p.getProperties(), now = Date.now();
  Object.keys(all).forEach(k => {
    if (k.indexOf('sess:') === 0) { try { if (JSON.parse(all[k]).x < now) p.deleteProperty(k); } catch (e) { p.deleteProperty(k); } }
  });
  p.setProperty('sess:' + sha_(token), JSON.stringify({ e: email, x: now + SESSION_HOURS * 3600e3 }));
  return token;
}

/** Throws Error('AUTH') unless the session is valid. Returns the staff user. */
function requireStaff_(session, ownerOnly) {
  if (typeof session !== 'string' || session.length !== 64) throw Error('AUTH');
  const key = 'sess:' + sha_(session);
  const raw = props_().getProperty(key);
  if (!raw) throw Error('AUTH');
  const s = JSON.parse(raw);
  if (s.x < Date.now()) { props_().deleteProperty(key); throw Error('AUTH'); }
  const u = staffList_().find(x => x.email === s.e);
  if (!u) { props_().deleteProperty(key); throw Error('AUTH'); }
  // ownerOnly: true = owner only; 'admin' = owner or an admin (staff management).
  if (ownerOnly === 'admin' ? u.role !== 'owner' && u.role !== 'admin' : ownerOnly && u.role !== 'owner') throw Error(ownerOnly === 'admin' ? 'Only the owner or an admin can do this.' : 'Only the account owner can do this.');
  return u;
}

/* ---------- Rate limiting ---------- */

function failKey_(email) { return 'fail:' + sha_(email); }
function assertNotLocked_(email) {
  const c = CacheService.getScriptCache();
  if (Number(c.get(failKey_(email)) || 0) >= 5 || Number(c.get('fail:all') || 0) >= 40)
    throw Error('Too many attempts. Try again in 15 minutes.');
}
function recordFail_(email) {
  const c = CacheService.getScriptCache();
  c.put(failKey_(email), String(Number(c.get(failKey_(email)) || 0) + 1), 900);
  c.put('fail:all', String(Number(c.get('fail:all') || 0) + 1), 900);
}

/* ---------- First-run setup ---------- */

/** Public: tells the sign-in page whether the owner account still needs creating. */
function authStatus() {
  const setupRequired = staffList_().length === 0;
  if (setupRequired) setupCode_();
  return { setupRequired: setupRequired, version: APP_VERSION };
}

/** One-time code written into the Settings sheet: only spreadsheet editors can read it. */
function setupCode_() {
  let code = props_().getProperty('setupCode');
  if (!code) {
    const alphabet = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
    const hex = randomToken_();
    code = '';
    for (let i = 0; i < 10; i++) code += alphabet[parseInt(hex.substr(i * 4, 4), 16) % alphabet.length];
    props_().setProperty('setupCode', code);
    try { setSetting_('Staff setup code', code, true); } catch (e) { console.error(e); }
  }
  return code;
}

/** Public: create the owner account. Requires the setup code from the Settings sheet. */
function setupOwner(code, email, name, password) {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(20000)) throw Error('Busy, please try again.');
  try {
    if (staffList_().length) throw Error('Setup is already complete. Please sign in.');
    assertNotLocked_('setup');
    const expected = props_().getProperty('setupCode');
    if (!expected || !safeEq_(String(code || '').trim().toUpperCase(), expected)) {
      recordFail_('setup');
      throw Error('That setup code doesn\u2019t match. Check the \u201cStaff setup code\u201d row in the Settings sheet.');
    }
    email = normEmail_(email); checkPw_(password);
    name = String(name || '').trim().slice(0, 80) || email;
    const salt = randomToken_();
    saveStaff_([{ email: email, name: name, role: 'owner', salt: salt, hash: hashPw_(password, salt), created: Date.now() }]);
    props_().deleteProperty('setupCode');
    deleteSetting_('Staff setup code');
    audit_(email, 'Owner account created', '');
    return { session: createSession_(email), user: { email: email, name: name, role: 'owner' } };
  } finally { lock.releaseLock(); }
}

/* ---------- Sign in / out ---------- */

function staffLogin(email, password) {
  let e;
  try { e = normEmail_(email); } catch (err) { throw Error('Email or password is incorrect.'); }
  assertNotLocked_(e);
  const u = staffList_().find(x => x.email === e);
  const ok = u && typeof password === 'string' && safeEq_(hashPw_(password, u.salt), u.hash);
  if (!ok) {
    if (!u) hashPw_(String(password || ''), 'x'); // equalise timing
    recordFail_(e);
    audit_(e, 'Sign-in failed', '');
    throw Error('Email or password is incorrect.');
  }
  CacheService.getScriptCache().remove(failKey_(e));
  audit_(e, 'Signed in', '');
  return { session: createSession_(e), user: publicUser_(u) };
}

function staffLogout(session) {
  if (typeof session === 'string' && session.length === 64) props_().deleteProperty('sess:' + sha_(session));
  return true;
}

function staffMe(session) { return publicUser_(requireStaff_(session)); }

/* ---------- Staff management (owner) ---------- */

function listStaff(session) {
  requireStaff_(session, 'admin');
  return staffList_().map(publicUser_);
}

function addStaff(session, email, name, password) {
  const me = requireStaff_(session, 'admin');
  email = normEmail_(email);
  const invite = !password;
  if (!invite) checkPw_(password);
  const lock = LockService.getScriptLock(); lock.waitLock(20000);
  try {
    const l = staffList_();
    if (l.some(x => x.email === email)) throw Error('That email already has access.');
    const salt = randomToken_(), u = { email: email, name: String(name || '').trim().slice(0, 80) || email, role: 'staff', salt: salt, created: Date.now() };
    if (!invite) u.hash = hashPw_(password, salt);
    l.push(u);
    saveStaff_(l);
  } finally { lock.releaseLock(); }
  audit_(me.email, 'Staff added', email);
  const l = listStaff(session);
  if (invite) { const link = staffLink(session, email); l.forEach(u => { if (u.email === email) u.link = link; }); }
  return l;
}

function removeStaff(session, email) {
  const me = requireStaff_(session, 'admin');
  email = normEmail_(email);
  if (email === me.email) throw Error('You can\u2019t remove your own account.');
  const t = staffList_().find(x => x.email === email);
  if (t && t.role === 'owner') throw Error('The owner can\u2019t be removed.');
  if (t && t.role === 'admin' && me.role !== 'owner') throw Error('Only the owner can remove an admin.');
  const lock = LockService.getScriptLock(); lock.waitLock(20000);
  try { saveStaff_(staffList_().filter(x => x.email !== email)); } finally { lock.releaseLock(); }
  audit_(me.email, 'Staff removed', email);
  return listStaff(session);
}

function changePassword(session, current, next) {
  const me = requireStaff_(session);
  if (!safeEq_(hashPw_(String(current || ''), me.salt), me.hash)) throw Error('Current password is incorrect.');
  checkPw_(next);
  const lock = LockService.getScriptLock(); lock.waitLock(20000);
  try {
    const l = staffList_();
    const u = l.find(x => x.email === me.email);
    u.salt = randomToken_(); u.hash = hashPw_(next, u.salt);
    saveStaff_(l);
  } finally { lock.releaseLock(); }
  audit_(me.email, 'Password changed', '');
  return true;
}

/** Owner: sign every device out (e.g. a lost laptop). */
function signOutEveryone(session) {
  const me = requireStaff_(session, true);
  const p = props_(), all = p.getProperties();
  Object.keys(all).forEach(k => { if (k.indexOf('sess:') === 0) p.deleteProperty(k); });
  audit_(me.email, 'Signed out all sessions', '');
  return true;
}

/* ---------- Staff invites and password resets: one-time links the owner shares ---------- */
// The club's mail runs on Outlook and its domain does not let Google send email for it, so the app sends no email.
// The owner shares the link (WhatsApp, their own Outlook…). Link: staff.html#set=<token>; only a hash is stored.
const INVITE_HOURS = 72, RESET_HOURS = 24;

function staffPageUrl_() {
  const app = typeof appUrl_ === 'function' ? appUrl_() : '';
  return app ? app.replace(/[^/]*$/, '') + 'staff.html' : ScriptApp.getService().getUrl();
}
function makePwLink_(u, kind) {
  const token = randomToken_(), hrs = kind === 'invite' ? INVITE_HOURS : RESET_HOURS, P = props_();
  Object.keys(P.getProperties()).forEach(k => { // one live link per person; drop expired ones
    if (k.indexOf('pwset:') !== 0) return;
    try { const v = JSON.parse(P.getProperty(k)); if (v.e === u.email || v.x < Date.now()) P.deleteProperty(k); } catch (e) { P.deleteProperty(k); }
  });
  P.setProperty('pwset:' + sha_(token), JSON.stringify({ e: u.email, x: Date.now() + hrs * 3600e3, k: kind }));
  return staffPageUrl_() + '#set=' + token;
}

/** Owner: a one-time link for a staff member — an invite if they haven't chosen a password yet, otherwise a reset. */
function staffLink(session, email) {
  const me = requireStaff_(session, 'admin');
  const u = staffList_().find(x => x.email === normEmail_(email));
  if (!u) throw Error('Staff member not found.');
  if (u.email === me.email) throw Error('Use Change password for your own account.');
  const kind = u.hash ? 'reset' : 'invite';
  const url = makePwLink_(u, kind);
  audit_(me.email, kind === 'invite' ? 'Invite link made' : 'Reset link made', u.email);
  return { url: url, kind: kind, name: u.name, email: u.email, hours: kind === 'invite' ? INVITE_HOURS : RESET_HOURS };
}

/**
 * Owner locked out: run in the Apps Script editor and copy the link from the Execution log.
 * Any web page visitor can call this (no trailing _, so the editor can run it): it must never return the link.
 */
function ownerResetLink() {
  const o = staffList_().find(x => x.role === 'owner');
  if (!o) throw Error('No owner account yet.');
  const url = makePwLink_(o, 'reset');
  audit_('script editor', 'Owner reset link made', o.email);
  Logger.log('Open this within 24 hours to choose a new password for ' + o.email + ':\n' + url);
}

/** Public: check a one-time link before showing the form. */
function checkPwLink(token) {
  const v = pwLink_(token);
  const u = v && staffList_().find(x => x.email === v.e);
  if (!u) throw Error('This link has expired or was already used. Ask for a new one.');
  return { name: u.name, email: u.email, kind: v.k };
}
function pwLink_(token) {
  if (typeof token !== 'string' || !/^[a-f0-9]{64}$/.test(token)) return null;
  try { const v = JSON.parse(props_().getProperty('pwset:' + sha_(token)) || 'null'); return v && v.x > Date.now() ? v : null; } catch (e) { return null; }
}

/** Public: set a password with a one-time link, then sign in. Other devices of that person are signed out. */
function staffSetPassword(token, password) {
  checkPw_(password);
  const lock = LockService.getScriptLock(); lock.waitLock(20000);
  let u;
  try {
    const v = pwLink_(token);
    const l = staffList_(); u = v && l.find(x => x.email === v.e);
    if (!u) throw Error('This link has expired or was already used. Ask for a new one.');
    u.salt = randomToken_(); u.hash = hashPw_(password, u.salt);
    saveStaff_(l);
    const P = props_(), all = P.getProperties();
    P.deleteProperty('pwset:' + sha_(token));
    Object.keys(all).forEach(k => { if (k.indexOf('sess:') === 0) { try { if (JSON.parse(all[k]).e === u.email) P.deleteProperty(k); } catch (e) {} } });
  } finally { lock.releaseLock(); }
  CacheService.getScriptCache().remove(failKey_(u.email));
  audit_(u.email, 'Password set by email link', '');
  return { session: createSession_(u.email), user: publicUser_(u) };
}

/** Owner: make a staff member an admin (can add staff and share invite/reset links, also for the owner) or back to staff. */
function setStaffRole(session, email, role) {
  const me = requireStaff_(session, true);
  if (role !== 'admin' && role !== 'staff') throw Error('Invalid role');
  email = normEmail_(email);
  const lock = LockService.getScriptLock(); lock.waitLock(20000);
  try {
    const l = staffList_(), u = l.find(x => x.email === email);
    if (!u) throw Error('Staff member not found.');
    if (u.role === 'owner') throw Error('The owner stays the owner.');
    u.role = role; saveStaff_(l);
  } finally { lock.releaseLock(); }
  audit_(me.email, role === 'admin' ? 'Made admin' : 'Removed admin', email);
  return listStaff(session);
}
