// Standalone app test: serves docs/ locally; API calls are routed to the in-memory backend.
// node test/web.js <outdir>
const { chromium } = require('playwright');
const http = require('http'), fs = require('fs'), path = require('path');
const { create, seed, fmt, TZ } = require('./gas');
const OUT = process.argv[2] || '/tmp/shots'; fs.mkdirSync(OUT, { recursive: true });
const DOCS = path.join(__dirname, '..', 'docs');
const TODAY = fmt(new Date(), TZ, 'yyyy-MM-dd');

(async () => {
  const g = create(seed(35, TODAY, { includeToday: true }));
  g.sheets.Wellbeing.data = g.sheets.Wellbeing.data.filter((r, i) => i === 0 || !(['P01', 'P02'].includes(r[2]) && fmt(r[1], TZ, 'yyyy-MM-dd') === TODAY));
  g.sheets.RPE.data = g.sheets.RPE.data.filter((r, i) => i === 0 || fmt(r[1], TZ, 'yyyy-MM-dd') !== TODAY);
  const srv = http.createServer((req, res) => {
    const f = path.join(DOCS, decodeURIComponent(new URL(req.url, 'http://x').pathname).replace(/^\/$/, '/index.html'));
    if (!f.startsWith(DOCS) || !fs.existsSync(f)) { res.writeHead(404); return res.end(); }
    const type = { '.html': 'text/html', '.js': 'text/javascript', '.png': 'image/png', '.webmanifest': 'application/manifest+json' }[path.extname(f)] || 'text/plain';
    res.writeHead(200, { 'Content-Type': type }); res.end(fs.readFileSync(f));
  }).listen(8765);
  const errors = [], calls = [];
  const b = await chromium.launch();
  const ctx = await b.newContext({ viewport: { width: 390, height: 844 } });
  await ctx.route('https://script.google.com/**', async route => {
    const req = route.request();
    if (req.method() !== 'POST' || req.headers()['cookie']) errors.push('bad API request: ' + req.method() + ' cookie=' + !!req.headers()['cookie']);
    calls.push(JSON.parse(req.postData()).fn);
    const out = g.call('doPost', { postData: { contents: req.postData() } }).text;
    await route.fulfill({ status: 200, contentType: 'application/json', headers: { 'Access-Control-Allow-Origin': '*' }, body: out });
  });
  const page = async url => { const p = await ctx.newPage(); p.on('pageerror', e => errors.push(e.message)); p.on('console', m => m.type() === 'error' && !/favicon|404/.test(m.text()) && errors.push(m.text())); await p.goto('http://localhost:8765' + url); return p; };

  // player via ?p=
  let p = await page('/?p=' + encodeURIComponent(g.sheets.Players.data[1][3]));
  await p.waitForSelector('.opt', { timeout: 8000 });
  await p.screenshot({ path: path.join(OUT, 'web-00-player-form.png') });
  // one question per screen, in order; each answer moves on, the last screen is the summary with Submit
  await p.click('.opt[data-k="sleep"][data-v="4"]');
  await p.click('[data-sethours="8"]');
  for (const [k, v] of [['stress', 'No'], ['pain', 'No'], ['fatigue', '4'], ['ready', 'Yes']]) await p.click(`.opt[data-k="${k}"][data-v="${v}"]`);
  await p.waitForSelector('#review .rv');
  await p.click('#send');
  await p.waitForSelector('.state .icon', { timeout: 8000 });
  await p.screenshot({ path: path.join(OUT, 'web-01-player-done.png') });
  // reopen without ?p= (home-screen icon / remembered)
  await p.goto('http://localhost:8765/');
  await p.waitForSelector('.state', { timeout: 8000 });
  const remembered = await p.textContent('.state h2');
  await p.close();
  // no token at all on a fresh device
  const ctx2 = await b.newContext({ viewport: { width: 390, height: 844 } });
  const p2 = await ctx2.newPage(); await p2.goto('http://localhost:8765/'); await p2.waitForSelector('.state h2');
  const fresh = await p2.textContent('.state h2'); await ctx2.close();

  // staff
  const sp = await b.newPage({ viewport: { width: 1360, height: 900 } });
  await sp.context().route('https://script.google.com/**', async route => {
    const out = g.call('doPost', { postData: { contents: route.request().postData() } }).text;
    await route.fulfill({ status: 200, contentType: 'application/json', headers: { 'Access-Control-Allow-Origin': '*' }, body: out });
  });
  sp.on('pageerror', e => errors.push(e.message));
  await sp.goto('http://localhost:8765/staff.html');
  await sp.waitForSelector('#code', { timeout: 8000 });
  await sp.screenshot({ path: path.join(OUT, 'web-00-setup.png') });
  await sp.fill('#code', g.props.setupCode); await sp.fill('#nm', 'Sam Visser'); await sp.fill('#em', 'sam@example.com'); await sp.fill('#pw', 'demo-password-1');
  await sp.click('#lb');
  await sp.waitForSelector('.kpis', { timeout: 8000 });
  await sp.click('#planBtn');
  await sp.waitForSelector('.cal .cday.today', { timeout: 8000 });
  // plan tomorrow as rest, and today's RPE to open at a time (calendar: click a day, edit, Save)
  const tKey = await sp.getAttribute('.cday.today', 'data-day');
  const tmr = new Date(Date.UTC(+tKey.slice(0, 4), +tKey.slice(5, 7) - 1, +tKey.slice(8, 10) + 1)).toISOString().slice(0, 10);
  if (!(await sp.$('[data-day="' + tmr + '"]'))) await sp.click('#calNext');
  await sp.click('[data-day="' + tmr + '"]');
  await sp.click('#pedit [data-ptype="rest"]');
  await sp.click('#pSave');
  await sp.waitForSelector('[data-day="' + tmr + '"].rest .cchg', { timeout: 8000 });
  await sp.waitForFunction(() => !document.getElementById('pedit'), null, { timeout: 8000 });
  if (!(await sp.$('[data-day="' + tKey + '"]'))) await sp.click('#calPrev');
  await sp.click('[data-day="' + tKey + '"]');
  await sp.fill('#pedit [data-pt="openAt"]', '23:58');
  await sp.click('#pSave');
  await sp.waitForFunction(k => /23:58/.test(document.querySelector('[data-day="' + k + '"]').innerText) && !document.getElementById('pedit'), tKey, { timeout: 8000 });
  await sp.waitForTimeout(500);
  await sp.click('#weekBox summary');
  await sp.waitForTimeout(200);
  await sp.screenshot({ path: path.join(OUT, 'web-02-plan.png') });
  await sp.click('#drClose');
  await sp.waitForTimeout(800);
  const hint = await sp.textContent('.controls');
  await sp.screenshot({ path: path.join(OUT, 'web-03-dashboard.png') });
  await sp.click('#settingsBtn');
  await sp.click('#loadLinks');
  await sp.waitForSelector('#addP', { timeout: 8000 });
  await sp.fill('#pName', 'Player 23');
  await sp.click('#addP button');
  await sp.waitForFunction(() => /23 active/.test(document.getElementById('links').innerText), null, { timeout: 8000 });
  await sp.waitForTimeout(300);
  await sp.screenshot({ path: path.join(OUT, 'web-04-players.png') });
  await sp.click('#bulk summary');
  await sp.fill('#bulkTxt', '1. Jan de Vries\n2. Tom Bakker\n3\tLuuk Smit\tST\nPlayer 05\n• Sem Jansen');
  await sp.waitForFunction(() => /4 new · 1 already/.test(document.getElementById('bulkInfo').innerText), null, { timeout: 4000 });
  await sp.screenshot({ path: path.join(OUT, 'web-05-paste.png') });
  sp.once('dialog', d => d.accept());
  await sp.click('#bulkGo');
  await sp.waitForFunction(() => /27 active/.test(document.getElementById('links').innerText), null, { timeout: 8000 });
  await sp.waitForTimeout(300);
  await sp.screenshot({ path: path.join(OUT, 'web-06-imported.png') });
  // switch off several at once: tick three test players, one button
  const picks = await sp.$$('#links .pick');
  for (const c of picks.slice(0, 3)) await c.check();
  await sp.waitForFunction(() => /3 selected/.test(document.getElementById('picks').innerText), null, { timeout: 3000 });
  await sp.evaluate(() => document.querySelector('#drawer .dr-body, #drawer') && document.querySelectorAll('#links .pick')[8].scrollIntoView({block:'center'}));
  await sp.screenshot({ path: path.join(OUT, 'web-06b-picked.png') });
  sp.once('dialog', d => d.accept());
  await sp.click('#pickOff');
  await sp.waitForFunction(() => /24 active · 3 switched off/.test(document.getElementById('links').innerText), null, { timeout: 8000 });
  // closing with unsaved work asks first
  await sp.fill('#pName', 'Half typed');
  await sp.mouse.click(8, 300);                      // the frosted glass beside the pop-up
  await sp.waitForSelector('#ask', { timeout: 3000 });
  await sp.waitForTimeout(250);
  await sp.screenshot({ path: path.join(OUT, 'web-06c-ask-save.png') });
  await sp.click('#askKeep');
  if (!(await sp.$('#drawer'))) throw Error('Keep editing should leave the pop-up open');
  await sp.mouse.click(8, 300);
  await sp.click('#askDrop');
  await sp.waitForFunction(() => !document.getElementById('drawer'), null, { timeout: 3000 });
  // nothing typed: a click on the glass just closes
  await sp.click('#settingsBtn');
  await sp.waitForSelector('#drawer.on', { timeout: 3000 });
  await sp.waitForTimeout(300);
  await sp.screenshot({ path: path.join(OUT, 'web-06d-settings-centred.png') });
  await sp.mouse.click(8, 300);
  await sp.waitForFunction(() => !document.getElementById('drawer') && !document.getElementById('ask'), null, { timeout: 3000 });
  await sp.click('.drawer-x, [aria-label="Close"]').catch(() => {});
  await sp.setViewportSize({ width: 390, height: 844 });
  await sp.waitForTimeout(300);
  await sp.screenshot({ path: path.join(OUT, 'web-07-staff-mobile.png') });
  await b.close(); srv.close();

  console.log({ remembered, fresh, hint: hint.replace(/\s+/g, ' ').trim(), calls: [...new Set(calls)].join(',') });
  console.log(errors.length ? 'ERRORS:\n' + errors.join('\n') : 'No browser errors');
  process.exit(errors.length ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
