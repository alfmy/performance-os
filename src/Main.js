/**
 * Web app entry point.
 *   ?token=…  → the player's private check-in page
 *   no token  → practitioner sign-in and dashboard
 * The deployment URL is unchanged from v0.4, so existing player links keep working.
 */
function doGet(e) {
  const params = (e && e.parameter) || {};
  if (params.token !== undefined) {
    let state = null;
    try { state = state_(player_(params.token)); } catch (err) { state = null; }
    const t = HtmlService.createTemplateFromFile('Player');
    t.boot = json_(state ? { token: params.token, state: state } : { invalid: true });
    return t.evaluate()
      .addMetaTag('viewport', 'width=device-width, initial-scale=1, viewport-fit=cover')
      .setTitle('Daily check-in');
  }
  const t = HtmlService.createTemplateFromFile('Staff');
  t.boot = json_({ version: APP_VERSION });
  return t.evaluate()
    .addMetaTag('viewport', 'width=device-width, initial-scale=1, viewport-fit=cover')
    .setTitle('Performance OS');
}

function include_(name) { return HtmlService.createHtmlOutputFromFile(name).getContent(); }

/** JSON safe to embed inside a <script> tag. */
function json_(o) {
  return JSON.stringify(o).replace(/</g, '\\u003c').replace(/>/g, '\\u003e').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
}
