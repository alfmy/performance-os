// End-to-end UI run: real HTML + real server code against the in-memory database.
// Usage: node test/ui.js <outdir>
const { chromium } = require('playwright');
const path = require('path');
const { create, seed, fmt, TZ } = require('./gas');
const OUT = process.argv[2] || path.join(__dirname, 'out');
require('fs').mkdirSync(OUT, { recursive: true });
const TODAY = fmt(new Date(), TZ, 'yyyy-MM-dd');

const SHIM = `window.google={script:{run:(function mk(ok,fail){return new Proxy({}, {get(_,fn){
  if(fn==='withSuccessHandler')return h=>mk(h,fail);
  if(fn==='withFailureHandler')return h=>mk(ok,h);
  return (...a)=>{window.__gas(fn,JSON.stringify(a)).then(r=>{r=JSON.parse(r);setTimeout(()=>r.e!==undefined?fail&&fail(new Error(r.e)):ok&&ok(r.v),60)});};
}})})()}};`;

(async () => {
  const g = create(seed(35, TODAY, { includeToday: true }));
  // leave a few players without today's check-in so the form is shown
  const pl = g.sheets.Players.data;
  g.sheets.Wellbeing.data = g.sheets.Wellbeing.data.filter((r, i) => i === 0 || !(['P01', 'P02', 'P03'].includes(r[2]) && fmt(r[1], TZ, 'yyyy-MM-dd') === TODAY));
  g.sheets.RPE.data = g.sheets.RPE.data.filter((r, i) => i === 0 || fmt(r[1], TZ, 'yyyy-MM-dd') !== TODAY);
  const errors = [];
  const browser = await chromium.launch();

  async function page(params, viewport) {
    const ctx = await browser.newContext({ viewport, deviceScaleFactor: 1 });
    const p = await ctx.newPage();
    p.on('pageerror', e => errors.push('pageerror: ' + e.message));
    p.on('console', m => { if (m.type() === 'error') errors.push('console: ' + m.text()); });
    await p.exposeFunction('__gas', async (fn, args) => {
      try { return JSON.stringify({ v: g.call(fn, ...JSON.parse(args)) }); } catch (e) { return JSON.stringify({ e: e.message }); }
    });
    const html = g.call('doGet', { parameter: params }).html;
    await p.setContent(html.replace('<head>', '<head><meta name="viewport" content="width=device-width, initial-scale=1"><script>' + SHIM + '</script>'));
    return p;
  }
  const shot = (p, n, full = true) => p.screenshot({ path: path.join(OUT, n + '.png'), fullPage: full });
  const mobile = { width: 390, height: 844 }, desktop = { width: 1360, height: 900 };

  // ---- Player: wellbeing
  let p = await page({ token: pl[1][3] }, mobile);
  await shot(p, '01-player-wellbeing');
  await p.click('#send'); // incomplete -> highlights
  await p.waitForTimeout(200);
  await p.click('.opt[data-k="sleep"][data-v="4"]');
  await p.click('[data-sethours="7.5"]');
  for (const [k, v] of [['stress', 'No'], ['pain', 'Yes']]) await p.click(`.opt[data-k="${k}"][data-v="${v}"]`);
  await p.fill('#loc1', 'Left hamstring');
  await p.click('#send'); // Next
  for (const [k, v] of [['fatigue', '2'], ['ready', 'Yes']]) await p.click(`.opt[data-k="${k}"][data-v="${v}"]`);
  await p.waitForSelector('#review .rv');
  await p.waitForTimeout(400); await shot(p, '01b-player-review');
  await p.click('#send');
  await p.waitForSelector('.state .icon.wait, .state .icon.good', { timeout: 5000 });
  await p.waitForTimeout(300);
  await shot(p, '02-player-confirmed');
  await p.close();

  // ---- Staff: setup + dashboard
  p = await page({}, desktop);
  await p.waitForSelector('#code');
  await shot(p, '03-staff-setup');
  await p.fill('#code', g.props.setupCode); await p.fill('#nm', 'Sam Visser'); await p.fill('#em', 'sam@example.com'); await p.fill('#pw', 'demo-password-1');
  await p.click('#lb');
  await p.waitForSelector('.kpis', { timeout: 8000 });
  await p.click('[data-rpe="open"]');
  await p.waitForFunction(() => document.querySelector('[data-rpe="closed"]'), null, { timeout: 8000 });
  await p.waitForTimeout(300);
  await shot(p, '04-staff-dashboard');
  await p.click('[data-tab="squad"]');
  await p.waitForTimeout(250);
  const fit = await p.evaluate(() => { const t = document.getElementById('tbl'); return { inner: t.scrollHeight > t.clientHeight, page: document.documentElement.scrollHeight - innerHeight, box: t.clientHeight }; });
  if (!fit.inner || fit.page > 60) throw Error('squad table should scroll inside its box, page still: ' + JSON.stringify(fit));
  await p.evaluate(() => document.getElementById('tbl').scrollTop = 300);
  await shot(p, '04b-staff-squad-tab');
  await p.setViewportSize({ width: 1000, height: 540 });     // a short laptop window
  await p.waitForTimeout(300);
  await p.evaluate(() => document.getElementById('tbl').scrollTop = 0);
  await shot(p, '04d-staff-squad-short');
  const short = await p.evaluate(() => ({ page: document.documentElement.scrollHeight - innerHeight, box: document.getElementById('tbl').clientHeight }));
  if (short.page > 4) throw Error('short window: page should not scroll ' + JSON.stringify(short));
  await p.setViewportSize(desktop);
  await p.waitForTimeout(300);
  await p.click('[data-filter="attention"]');
  await p.click('[data-sort="sleep"]');
  await p.waitForTimeout(100);
  await p.keyboard.press('3');                       // keyboard shortcut: Trends
  await p.waitForSelector('#p-trends:not([hidden])', { timeout: 3000 });
  await p.waitForSelector('#trends .uchart[data-m] canvas', { timeout: 3000 }); // uPlot drew the charts
  await p.hover('#trends .uchart[data-m] .u-over');
  await p.waitForSelector('#ctip:not([hidden])', { timeout: 3000 });            // hover shows the day's value
  await shot(p, '04c-staff-trends-tab');
  await p.keyboard.press('/');                       // '/' jumps to the squad search
  await p.waitForFunction(() => document.activeElement && document.activeElement.id === 'q' && !document.getElementById('p-squad').hidden, null, { timeout: 3000 });
  await p.click('h1');
  await p.click('tbody tr[data-player]');
  await p.waitForSelector('#copyLink', { timeout: 8000 });
  await p.waitForTimeout(400);
  await shot(p, '05-staff-profile', false);
  await p.keyboard.press('Escape');
  await p.click('#prev');
  await p.waitForSelector('.hist', { timeout: 8000 });
  await shot(p, '06-staff-history', false);
  await p.close();

  // ---- Player: RPE now open
  p = await page({ token: pl[4][3] }, mobile);
  await p.waitForSelector('.rpe');
  await p.click('[data-r="7"]');
  await shot(p, '07-player-rpe');
  await p.click('#send');
  await p.waitForSelector('.state', { timeout: 5000 });

  // ---- Staff mobile
  p = await page({}, mobile);
  await p.waitForSelector('#em');
  await p.fill('#em', 'sam@example.com'); await p.fill('#pw', 'demo-password-1'); await p.click('#lb');
  await p.waitForSelector('.kpis', { timeout: 8000 });
  await p.waitForTimeout(300);
  await shot(p, '09-staff-mobile');
  await p.close();
  // invalid link
  p = await page({ token: 'bad-token-123' }, mobile);
  await shot(p, '08-player-invalid', false);
  await p.close();

  await browser.close();
  console.log(errors.length ? 'ERRORS:\n' + errors.join('\n') : 'No browser errors');
  process.exit(errors.length ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
