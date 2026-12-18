// node tools/push/build.js  -> docs/push.js (run after npm install in tools/push)
const path = require('path');
require('esbuild').buildSync({
  entryPoints: [path.join(__dirname, 'entry.js')], bundle: true, minify: true, format: 'iife', target: ['es2019'],
  outfile: path.join(__dirname, '..', '..', 'docs', 'push.js'), legalComments: 'none',
  banner: { js: '/* Firebase Cloud Messaging client (Apache-2.0, Google LLC), bundled for GAE check-in reminders. */' }
});
console.log('Built docs/push.js', require('fs').statSync(path.join(__dirname, '..', '..', 'docs', 'push.js')).size, 'bytes');
