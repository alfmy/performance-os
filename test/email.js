// Staff invite / reset-link flow in the standalone app (links are shared by the owner, no email). node test/email.js <outdir>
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
  await p.fill('#code', g.props.setupCode); await p.fill('#nm', 'Sam Visser'); await p.fill('#em', 'sam@example.com'); await p.fill('#pw', 'demo-password-1'); await p.click('#lb');
  await p.waitForSelector('.kpis'); await p.click('#settingsBtn'); await p.waitForSelector('#sAdd'); await p.click('#sAdd');
  await p.fill('#sFirst', 'Noah'); await p.fill('#sLast', 'Bakker'); await p.fill('#sEmail', 'n.bakker@example.com'); await p.click('#sGo');
  await p.waitForSelector('#shareMenu'); await p.waitForTimeout(300);
  await shot(p, 'staff-1-share-invite');
  const inviteMail = await p.getAttribute('#shareMenu a[href^="mailto:"]', 'href');
  const link = local(decodeURIComponent(inviteMail));
  await p.mouse.click(5, 5);
  // colleague opens the link
  let q = await newCtx();
  await q.goto(link); await q.waitForSelector('#np1');
  const cleaned = !(await q.evaluate(() => location.hash));
  await shot(q, 'staff-2-welcome');
  await q.fill('#np1', 'noahs-password-1'); await q.fill('#np2', 'noahs-password-1'); await q.click('#sb');
  await q.waitForSelector('.kpis');
  // later: forgot password -> ask the owner; owner makes a reset link
  q = await newCtx();
  await q.goto('http://localhost:8766/staff.html'); await q.waitForSelector('#forgot');
  await q.click('#forgot'); await q.waitForSelector('#back'); await shot(q, 'staff-3-forgot');
  await p.click('#drClose').catch(() => {}); await p.waitForTimeout(400); await p.click('#settingsBtn');
  await p.waitForSelector('[data-more][aria-label="Manage Noah Bakker"]'); await p.click('[data-more][aria-label="Manage Noah Bakker"]');
  p.once('dialog', d => d.accept());
  await p.click('.sacts [data-slink="n.bakker@example.com"]'); await p.waitForSelector('#shareMenu');
  await shot(p, 'staff-4-reset-link');
  const reset = local(decodeURIComponent(await p.getAttribute('#shareMenu a[href^="mailto:"]', 'href')));
  await q.goto(reset); await q.waitForSelector('#np1');
  await q.fill('#np1', 'another-password'); await q.fill('#np2', 'another-password'); await q.click('#sb'); await q.waitForSelector('.kpis');
  // used link again
  q = await newCtx(); await q.goto(reset); await q.waitForSelector('#again'); await shot(q, 'staff-5-expired');
  console.log({ mails: g.mails.length, cleaned, errors: errors.length ? errors : 'No browser errors' });
  await b.close(); srv.close();
})();
