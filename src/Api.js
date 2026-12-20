/**
 * JSON API for the standalone app (served outside script.google.com, so the
 * "multiple Google accounts" error can't occur).
 *
 * The browser sends POST text/plain {"fn": name, "args": [...]} with no cookies.
 * Only the functions listed here can be called, and each one still does its own
 * player-token or staff-session check.
 */
const API_FUNCTIONS = {
  checkinState: 1, submitCheckin: 1,
  authStatus: 1, setupOwner: 1, staffLogin: 1, staffLogout: 1, staffMe: 1,
  getDashboard: 1, getPlayerProfile: 1, exportWeek: 1, setDayType: 1, setRpeStatus: 1,
  getPlan: 1, saveWeekPlan: 1, savePlanDay: 1, correctRpe: 1, redoWellbeing: 1, importHistory: 1, getDashboards: 1, previewDayType: 1,
  getPlayerLinks: 1, setAppUrl: 1, getSystemInfo: 1,
  listPlayers: 1, addPlayer: 1, addPlayers: 1, updatePlayer: 1, setPlayersActive: 1, resetPlayerLink: 1,
  listStaff: 1, addStaff: 1, removeStaff: 1, changePassword: 1, signOutEveryone: 1,
  staffLink: 1, checkPwLink: 1, staffSetPassword: 1, setStaffRole: 1,
  savePushToken: 1, removePushToken: 1, getPushInfo: 1, sendTestPush: 1, setPushPaused: 1
};
function doPost(e) {
  let out;
  try {
    const body = JSON.parse((e && e.postData && e.postData.contents) || '{}');
    const fn = String(body.fn || '');
    const args = Array.isArray(body.args) ? body.args : [];
    if (!Object.prototype.hasOwnProperty.call(API_FUNCTIONS, fn) || args.length > 6) throw Error('Unknown request');
    if ((e.postData.contents || '').length > 20000) throw Error('Request too large');
    out = { ok: true, v: globalThis[fn].apply(null, args) };
  } catch (err) {
    out = { ok: false, e: String((err && err.message) || err).replace(/^(Exception|Error):\s*/, '') };
  }
  return ContentService.createTextOutput(JSON.stringify(out)).setMimeType(ContentService.MimeType.JSON);
}
