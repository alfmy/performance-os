// Minimal in-memory Google Apps Script runtime for local testing.
// Loads every src/*.js into one VM context, like Apps Script does.
const fs = require('fs'), path = require('path'), vm = require('vm'), crypto = require('crypto');
const SRC = path.join(__dirname, '..', 'src');
const TZ = 'Europe/Brussels';

function fmt(date, tz, pattern) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
    .formatToParts(date).map(x => [x.type, x.value]));
  return pattern.replace('yyyy', p.year).replace('MM', p.month).replace('dd', p.day).replace('HH', p.hour).replace('mm', p.minute);
}
function midnight(ymd) { // Sheets converts 'yyyy-MM-dd' to a Date at local midnight
  const [y, m, d] = ymd.split('-').map(Number);
  const guess = new Date(Date.UTC(y, m - 1, d));
  const offH = Number(fmt(guess, TZ, 'HH'));
  return new Date(guess.getTime() - offH * 3600e3);
}

class Range {
  constructor(sh, r, c, nr, nc) { Object.assign(this, { sh, r, c, nr: nr || 1, nc: nc || 1 }); }
  getValues() { const out = []; for (let i = 0; i < this.nr; i++) { const row = []; for (let j = 0; j < this.nc; j++) row.push(this.sh.get(this.r + i, this.c + j)); out.push(row); } return out; }
  setValues(v) { v.forEach((row, i) => row.forEach((x, j) => this.sh.set(this.r + i, this.c + j, x))); return this; }
  setValue(x) { this.sh.set(this.r, this.c, x); return this; }
  getValue() { return this.sh.get(this.r, this.c); }
  setNumberFormat(f) { if (f === '@') for (let i = 0; i < this.nr; i++) this.sh.text.add(this.r + i + ':' + this.c); return this; }
  clearContent() { for (let i = 0; i < this.nr; i++) for (let j = 0; j < this.nc; j++) this.sh.set(this.r + i, this.c + j, ''); return this; }
  setBackground() { return this; } setFontColor() { return this; } setFontWeight() { return this; }
}
class Sheet {
  constructor(name, data) { this.name = name; this.data = (data || []).map(r => r.slice()); this.text = new Set(); }
  get(r, c) { const row = this.data[r - 1]; const v = row ? row[c - 1] : undefined; return v === undefined ? '' : v; }
  set(r, c, v) {
    while (this.data.length < r) this.data.push([]);
    const row = this.data[r - 1]; while (row.length < c) row.push('');
    if (typeof v === 'string' && v[0] === "'") v = v.slice(1);
    else if (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && !this.text.has(r + ':' + c)) v = midnight(v);
    row[c - 1] = v;
  }
  width() { return Math.max(0, ...this.data.map(r => r.length)); }
  getLastRow() { let n = this.data.length; while (n && this.data[n - 1].every(v => v === '')) n--; return n; }
  getLastColumn() { return this.width(); }
  getMaxRows() { return Math.max(1000, this.data.length); }
  insertRowsAfter() { }
  getDataRange() { return new Range(this, 1, 1, Math.max(this.getLastRow(), 1), Math.max(this.width(), 1)); }
  getRange(a, b, c, d) {
    if (typeof a === 'string') { const m = a.match(/([A-Z]+)(\d+):([A-Z]+)(\d+)/); const col = s => s.split('').reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0); return new Range(this, +m[2], col(m[1]), m[4] - m[2] + 1, col(m[3]) - col(m[1]) + 1); }
    return new Range(this, a, b, c, d);
  }
  appendRow(v) { const r = this.getLastRow() + 1; v.forEach((x, j) => this.set(r, j + 1, x)); }
  deleteRow(r) { this.data.splice(r - 1, 1); }
  clearContents() { this.data = []; }
  setFrozenRows() { }
}

function create(seed) {
  const sheets = {};
  Object.entries(seed).forEach(([n, d]) => sheets[n] = new Sheet(n, d));
  const props = {}, cache = {};
  const ss = {
    getSheetByName: n => sheets[n] || null,
    insertSheet: n => (sheets[n] = new Sheet(n)),
    getSpreadsheetTimeZone: () => TZ,
    getUrl: () => 'https://docs.google.com/spreadsheets/d/TEST'
  };
  let lockHeld = false;
  const triggers = [];
  const mails = [];
  const logs = [];
  const net = {
    log: [], gone: new Set(),
    reply(code, body) { return { getResponseCode: () => code, getContentText: () => JSON.stringify(body) }; },
    handle(url, o) {
      this.log.push({ url, o });
      if (/oauth2\.googleapis\.com\/token/.test(url)) return this.reply(200, { access_token: 'AT-' + this.log.length, expires_in: 3600 });
      if (/fcm\.googleapis\.com/.test(url)) {
        const m = JSON.parse(o.payload).message;
        if (this.gone.has(m.token)) return this.reply(404, { error: { status: 'NOT_FOUND', message: 'Requested entity was not found.', details: [{ errorCode: 'UNREGISTERED' }] } });
        return this.reply(200, { name: 'projects/p/messages/1' });
      }
      return this.reply(404, {});
    }
  };
  const stats = { openById: 0 };
  const ctx = {
    globalThis: null, console, Date, JSON, Math, Map, Set, Object, Array, String, Number, Error, isFinite, isNaN, parseInt, encodeURIComponent, RegExp,
    SpreadsheetApp: { openById: () => { stats.openById++; return ss; }, flush() { }, getUi() { throw Error('no ui'); } },
    Session: { getScriptTimeZone: () => TZ, getActiveUser: () => ({ getEmail: () => '' }) },
    Utilities: {
      formatDate: (d, tz, p) => fmt(d, tz, p),
      getUuid: () => crypto.randomUUID(),
      base64EncodeWebSafe: b => Buffer.from(b.map(x => x & 255)).toString('base64').replace(/\+/g, '-').replace(/\//g, '_'),
      DigestAlgorithm: { SHA_256: 'sha256' }, Charset: { UTF_8: 'utf8' },
      newBlob: s => ({ getBytes: () => [...Buffer.from(String(s), 'utf8')].map(b => b > 127 ? b - 256 : b) }),
      computeRsaSha256Signature: (input, pem) => [...crypto.createSign('RSA-SHA256').update(String(input), 'utf8').sign(pem)].map(b => b > 127 ? b - 256 : b),
      computeDigest: (alg, s) => [...crypto.createHash('sha256').update(String(s), 'utf8').digest()].map(b => b > 127 ? b - 256 : b)
    },
    LockService: { getScriptLock: () => ({ tryLock: () => (lockHeld ? false : (lockHeld = true)), waitLock() { if (lockHeld) throw Error('lock'); lockHeld = true; }, releaseLock() { lockHeld = false; } }) },
    PropertiesService: { getScriptProperties: () => ({ getProperty: k => (k in props ? props[k] : null), setProperty: (k, v) => { props[k] = String(v); }, deleteProperty: k => { delete props[k]; }, getProperties: () => Object.assign({}, props) }) },
    CacheService: { getScriptCache: () => ({ get: k => (k in cache ? cache[k] : null), put: (k, v) => { cache[k] = v; }, remove: k => { delete cache[k]; } }) },
    ScriptApp: {
      getService: () => ({ getUrl: () => 'https://script.google.com/macros/s/DEPLOY/exec' }),
      getProjectTriggers: () => triggers.map(h => ({ getHandlerFunction: () => h })),
      newTrigger: h => ({ timeBased: () => ({ everyMinutes: () => ({ create: () => triggers.push(h) }) }) })
    },
    Logger: { log(m) { logs.push(String(m)); } },
    // Fake Google: answers the OAuth and FCM requests; tests can choose the answer per device token.
    UrlFetchApp: {
      fetch: (url, o) => net.handle(url, o),
      fetchAll: reqs => reqs.map(r => net.handle(r.url, r))
    },
    MailApp: { sendEmail(o, s, b) { mails.push(typeof o === 'object' ? o : { to: o, subject: s, body: b }); } },
    HtmlService: {
      createHtmlOutputFromFile: n => ({ getContent: () => fs.readFileSync(path.join(SRC, n + '.html'), 'utf8') }),
      createTemplateFromFile(n) {
        const t = { _src: fs.readFileSync(path.join(SRC, n + '.html'), 'utf8') };
        t.evaluate = () => {
          const html = t._src.replace(/<\?!=\s*([\s\S]*?)\s*\?>/g, (_, expr) => String(vm.runInContext('(function(boot){return ' + expr + '})', context)(t.boot)));
          const out = { html, addMetaTag() { return out; }, setTitle() { return out; }, getContent: () => html };
          return out;
        };
        return t;
      },
      createHtmlOutput: h => ({ getContent: () => h, setWidth() { return this; }, setHeight() { return this; } })
    }
  };
  const context = vm.createContext(ctx);
  context.globalThis = context;
  context.ContentService = { MimeType: { JSON: 'json' }, createTextOutput: t => ({ text: t, setMimeType() { return this; } }) };
  fs.readdirSync(SRC).filter(f => f.endsWith('.js')).sort().forEach(f => vm.runInContext(fs.readFileSync(path.join(SRC, f), 'utf8'), context, { filename: f }));
  return { ctx: context, sheets, props, cache, stats, net, triggers, mails, logs, call: (fn, ...a) => context[fn](...a) };
}

// Fictional demo database: 22 players, `days` days of history.
function seed(days, today, opts) {
  opts = opts || {};
  let rnd = 42; const r = () => ((rnd = (rnd * 16807) % 2147483647) / 2147483647);
  const players = [['ID', 'Name', 'Active', 'Token']];
  for (let i = 1; i <= 22; i++) players.push(['P' + String(i).padStart(2, '0'), 'Player ' + String(i).padStart(2, '0'), true, crypto.randomBytes(18).toString('base64url')]);
  const W = [['Timestamp', 'Date', 'ID', 'Sleep', 'Hours', 'Stress', 'Pain', 'Pain location 1', 'Pain location 2', 'Fatigue', 'Ready', 'Notes']];
  const R = [['Timestamp', 'Date', 'ID', 'RPE']];
  const locs = ['Left hamstring', 'Right calf', 'Lower back', 'Left groin', 'Right knee'];
  const add = (d, n) => new Date(Date.UTC(...d.split('-').map((x, i) => i === 1 ? x - 1 : +x)) + n * 864e5).toISOString().slice(0, 10);
  for (let k = days; k >= (opts.includeToday ? 0 : 1); k--) {
    const d = add(today, -k);
    if (new Date(d).getUTCDay() === 0) continue; // Sundays = rest
    players.slice(1).forEach((p, idx) => {
      if (r() < 0.12) return;
      const tired = idx === 4 && k < 6;
      const pain = (idx === 8 && k < 4) || r() < 0.06;
      W.push([midnight(d), midnight(d), p[0], tired ? 2 : 3 + Math.round(r() * 2), tired ? 5.5 : 6.5 + Math.round(r() * 5) / 2, r() < 0.1 ? 'Yes' : 'No', pain ? 'Yes' : 'No', pain ? locs[idx % 5] : '', '', tired ? 2 : 2 + Math.round(r() * 3), idx === 8 && k < 2 ? 'No' : 'Yes', idx === 4 && k === 1 ? 'Slept badly, kids up all night' : '']);
      if (r() < 0.85) R.push([midnight(d), midnight(d), p[0], Math.max(1, Math.min(10, Math.round(4 + r() * 4)))]);
    });
  }
  return { Players: players, Wellbeing: W, RPE: R, Settings: [['Key', 'Value'], ['Reminder email', '']], 'Daily Overview': [['Player']] };
}

module.exports = { create, seed, fmt, TZ };
