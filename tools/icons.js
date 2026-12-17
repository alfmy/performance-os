// Renders the app icon (SVG) to the PNG sizes phones need. node tools/icons.js [outDir]
const { chromium } = require('playwright');
const path = require('path');
const OUT = process.argv[2] || path.join(__dirname, '..', 'docs');
const svg = s => `<svg xmlns="http://www.w3.org/2000/svg" width="${s}" height="${s}" viewBox="0 0 512 512">
<rect width="512" height="512" fill="#17352e"/>
<circle cx="256" cy="256" r="150" fill="none" stroke="#2f7a63" stroke-width="22"/>
<path d="M120 268h70l36-78 56 150 40-96h70" fill="none" stroke="#fff" stroke-width="30" stroke-linecap="round" stroke-linejoin="round"/>
</svg>`;
(async () => {
  const b = await chromium.launch();
  for (const [name, s] of [['icon-512.png', 512], ['icon-192.png', 192], ['apple-touch-icon.png', 180]]) {
    const p = await b.newPage({ viewport: { width: s, height: s }, deviceScaleFactor: 1 });
    await p.setContent(`<style>*{margin:0}</style>${svg(s)}`);
    await p.screenshot({ path: path.join(OUT, name), omitBackground: false });
    await p.close();
  }
  await b.close();
  console.log('icons written to', OUT);
})();
