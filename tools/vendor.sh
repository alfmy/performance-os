#!/bin/sh
# Rebuild src/Vendor.html from npm: node tools/... not needed, just: sh tools/vendor.sh
set -e
U=${1:-1.6.32} D=${2:-1.14.0} F=${3:-1.8.1} T=$(mktemp -d)
(cd "$T" && npm pack "uplot@$U" "driver.js@$D" "@floating-ui/core@$F" "@floating-ui/dom@$F" --silent >/dev/null && for f in *.tgz; do mkdir "${f%.tgz}" && tar xzf "$f" -C "${f%.tgz}"; done)
OUT="$(dirname "$0")/../src/Vendor.html"
{
  echo "<!-- Third-party, bundled so the staff app needs no CDN. uPlot $U (MIT, Leon Sorokin) · driver.js $D (MIT, Kamran Ahmed) · Floating UI $F (MIT). Update with tools/vendor.sh -->"
  echo '<style>'; cat "$T"/uplot-*/package/dist/uPlot.min.css; echo; cat "$T"/driver.js-*/package/dist/driver.css; echo '</style>'
  echo "<script>/*! uPlot $U | MIT | github.com/leeoniya/uPlot */"; cat "$T"/uplot-*/package/dist/uPlot.iife.min.js; echo
  echo "/*! driver.js $D | MIT | github.com/kamranahmedse/driver.js */"; cat "$T"/driver.js-*/package/dist/driver.js.iife.js; echo
  echo "/*! Floating UI $F | MIT | github.com/floating-ui/floating-ui */"; cat "$T"/floating-ui-core-*/package/dist/floating-ui.core.umd.min.js; echo; cat "$T"/floating-ui-dom-*/package/dist/floating-ui.dom.umd.min.js; echo '</script>'
} > "$OUT"
rm -rf "$T"; echo "wrote $OUT"
