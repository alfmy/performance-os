// Staff invite / forgot-password flow in the standalone app. node test/email.js <outdir>
const { chromium } = require('playwright');
const http = require('http'), fs = require('fs'), path = require('path');
const { create, seed, fmt, TZ } = require('./gas');
const OUT = process.argv[2] || '/tmp/shots'; fs.mkdirSync(OUT, { recursive: true });
const DOCS = path.join(__dirname, '..', 'docs');
const TODAY = fmt(new Date(), TZ, 'yyyy-MM-dd');

(async () => {
  const g = create(seed(8, TODAY, { includeToday: true }));
  g.props.appUrl = 'https://club.test/'; // links in emails are rewritten to the local server below
  const srv = http.createServer((req, res) => {
    const f = path.join(DOCS, decodeURIComponent(new URL(req.url, 'http://x').pathname).replace(/^\/$/, '/index.html'));
    if (!f.startsWith(DOCS) || !fs.existsSync(f)) { res.writeHead(404); return res.end(); }
    const type = { '.html': 'text/html', '.js': 'text/javascript', '.png': 'image/png' }[path.extname(f)] || 'text/plain';
    res.writeHead(200, { 'Content-Type': type }); res.end(fs.readFileSync(f));
  }).listen(8766);
  const errors = [];
  const b = await chromium.launch();
  const newCtx = async () => {
    const ctx = await b.newContext({ viewport: { width: 1280, height: 860 }, deviceScaleFactor: 2 });
    await ctx.route('https://script.google.com/**', async route => {
      const out = g.call('doPost', { postData: { contents: route.request().postData() } }).text;
      await route.fulfill({ status: 200, contentType: 'application/json', headers: { 'Access-Control-Allow-Origin': '*' }, body: out });
    });
    const p = await ctx.newPage(); p.on('pageerror', e => errors.push(e.message));
    return p;
  };
  const local = body => body.match(/https:\/\/club\.test\/staff\.html#set=[a-f0-9]{64}/)[0].replace('https://club.test/', 'http://localhost:8766/');
  const shot = (p, n) => p.screenshot({ path: path.join(OUT, n + '.png') });
  // owner sets up and invites a colleague
  let p = await newCtx();
  await p.goto('http://localhost:8766/staff.html'); await p.waitForSelector('#code');
  await p.fill('#code', g.props.setupCode); await p.fill('#nm', 'Sam'); await p.fill('#em', 'sam@example.com'); await p.fill('#pw', 'demo-password-1'); await p.click('#lb');
  await p.waitForSelector('.kpis'); await p.click('#settingsBtn'); await p.waitForSelector('#addStaff');
  await p.fill('#sName', 'Sam Coach'); await p.fill('#sEmail', 'sam@club.nl'); await p.click('#sGo');
  await p.waitForSelector('[data-resend]'); await p.locator('#addStaff').scrollIntoViewIfNeeded(); await p.waitForTimeout(300);
  await shot(p, 'email-1-invited');
  const link = local(g.mails[0].body);
  // colleague opens the email link
  p = await newCtx();
  await p.goto(link); await p.waitForSelector('#np1');
  const cleaned = !(await p.evaluate(() => location.hash));
  await shot(p, 'email-2-welcome');
  await p.fill('#np1', 'sams-password-1'); await p.fill('#np2', 'sams-password-1'); await p.click('#sb');
  await p.waitForSelector('.kpis');
  // later: forgot password
  p = await newCtx();
  await p.goto('http://localhost:8766/staff.html'); await p.waitForSelector('#forgot');
  await p.fill('#em', 'sam@club.nl'); await p.click('#forgot'); await p.waitForSelector('#fem');
  await p.click('#fb'); await p.waitForSelector('#back2'); await shot(p, 'email-3-check-inbox');
  const reset = local(g.mails[1].body);
  await p.goto(reset); await p.waitForSelector('#np1');
  await p.fill('#np1', 'another-password'); await p.fill('#np2', 'another-password'); await p.click('#sb'); await p.waitForSelector('.kpis');
  // used link again
  p = await newCtx(); await p.goto(reset); await p.waitForSelector('#again'); await shot(p, 'email-4-expired');
  console.log({ mails: g.mails.map(m => m.to + ' | ' + m.subject), cleaned, errors: errors.length ? errors : 'No browser errors' });
  await b.close(); srv.close();
})();
