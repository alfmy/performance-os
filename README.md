# Performance OS

Daily wellbeing + post-training RPE capture for the squad, with a practitioner dashboard.
Google Apps Script web app; Google Sheets is the database.

| | |
|---|---|
| Script ID | `1luZ-eaQO95JfrjHyLXlRMdTv4qgK19xV-XuSOTo2e3lka0dj3uHCgdkC` |
| Database | Sheet `1tAaOp2xI5fjUP9Jbw_lDHFNURrhqAKuHuwSzwidIUn0` |
| Standalone app (players + staff) | https://alfmy.github.io/performance-os/ (built into `docs/`, GitHub Pages) |
| App API deployment (used by the standalone app) | `AKfycbwAIGWk1ZFJKsgtgdMsfFjHeW90GUjSiCEbxTA46NJQjEUvdQA5WeSBHG64q_AMmXa0` |
| Original deployment (old player links, URL never changes) | `AKfycbzRrwHvgvnWdDcBk1AvDSllx6j66b0-2UP1fwK052EYIWoFyFLsWKMZgg197n1JOazR` |
| Test deployment (@HEAD, owner only) | `AKfycbx6ZMa9UXUYQUxzDNDitWmXfIM2ZKvnrFtwxo34TqA` |

## How it works

- `…/exec?token=<player token>` → that player's check-in page. It picks the right questionnaire automatically:
  RPE when staff have released it, otherwise morning wellbeing; rest days show "no check-in needed".
- `…/exec` (no token) → practitioner sign-in and dashboard.

## Code layout (`src/` is what gets pushed)

| File | Purpose |
|---|---|
| `Db.js` | Sheet access, typed records, day controls, audit log |
| `Checkin.js` | Player API (`checkinState`, `submitCheckin`) — idempotent |
| `Auth.js` | Practitioner accounts, sessions, rate limiting |
| `Analytics.js` | Flags, baselines, squad series, player profiles (pure functions) |
| `StaffApi.js` | Practitioner API — every function calls `requireStaff_` first |
| `Push.js` | Phone reminders: device sign-ups, Firebase sending, the 5-minute reminder clock |
| `Main.js` | `doGet` router |
| `Legacy.js` | Sheet menu, Daily Overview / Historical Trends sheets, daily email |
| `Player.html`, `Staff.html`, `StaffApp.html`, `Styles.html` | UI |
| `Vendor.html` | Bundled third-party code for the staff app: [uPlot](https://github.com/leeoniya/uPlot) 1.6.32 (charts) and [driver.js](https://github.com/kamranahmedse/driver.js) 1.14.0 (tour) and [Floating UI](https://github.com/floating-ui/floating-ui) 1.8.1 (help bubbles), all MIT. Rebuild with `sh tools/vendor.sh [uplotVer] [driverVer] [floatingVer]` |

Functions ending in `_` cannot be called from the browser. Every other top-level function can be, by anyone, so it must check a player token or a staff session itself.

## Database sheets

Existing (unchanged): `Players` (ID | Name | Active | Token), `Wellbeing`, `RPE`, `Settings`, `Daily Overview`, `Historical Trends`, `Player Links`.
New in v0.5 (created automatically): `Days` (training/rest + RPE status per date) and `Audit` (staff actions and sign-ins).

## Branding (re-skin for another club)

All club styling lives in `tools/brand.js`: club name, colours, texture and the crest. Edit it, then run
`node tools/brand.js` (writes `src/Brand.html` and the app icons in `docs/`), rebuild and deploy.
The crest is the official club file in `assets/crest.png`, used unaltered: header, login, check-in and app icons (crest on white). To change it, replace that file and run `node tools/brand.js`.

## Squad

Settings → Manage players: add one player, **paste a squad list** (one name per line, up to 60;
shirt numbers/bullets removed, existing names skipped), copy or reset links, switch players off/on.

## Staff access

Settings → Staff access (owner or admin): enter first name, surname + email → **Add and share invite** → send the link (WhatsApp, your own
Outlook, text…). They open it and choose their own password (link works once, 3 days). Forgot password: the owner or an admin taps
**Reset password** next to their name and shares the new link (works once, 24 hours). Owner locked out: run
`ownerResetLink` in the Apps Script editor and open the link in the Execution log.
The app sends no email: the club's mail is on Outlook and its domain does not allow Google to send as @ga-eagles.nl.

The owner can **Make admin** on any staff member: admins can add and remove staff and share invite/reset links.
Only the owner can make or remove admins, change the app link, or sign every device out (checked on the server).

## Dashboard

- **Today**: who needs attention, most urgent first. **Squad**: every answer, or z-scores against each player's own 28 days.
- **Trends**: *Squad at a glance* heat-map (every player × day, same rules as Today; tap a square for the reason),
  then squad charts. Hovering a day on one chart shows that day on every chart in the view.
- **Weekly report** (Trends): the 7 days up to the selected date, as a CSV for Excel (semicolons, decimal commas)
  or a printed page / PDF (squad by day, heat-map, players to watch, players' notes). Each export is audited.
- A one-minute **tour** is offered once per person; Settings → Tour replays it.

## No signal (players)

If a check-in can't reach the server, it's kept on the phone ("Saved on your phone") with the time it was given and
sent by itself when there's a connection. The server accepts it for that time only if it was earlier the same day
(and at most 12 hours ago), so a late send still counts if it was answered before the window closed.

## Reminders (phone notifications)

Players open their link from the home-screen app and tap **Turn on** under "Get a reminder".
Every 5 minutes the server checks the Plan and sends, once a day each, only to players who haven't answered:
check-in open, check-in closing (15 min before), RPE open, RPE closing (15 min before).
Staff: Settings → Reminders shows status, Pause/Resume and **Send test**; a bell marks players with reminders on.

- Sending uses Firebase Cloud Messaging (project `gae-performance-f1ca0`). Its private key lives **only** in
  Apps Script → Project Settings → Script Properties → `FCM_SERVICE_ACCOUNT`. Never put it in git or chat.
- Public web config is in `config/firebase.json`; `node tools/push/build.js` bundles `docs/push.js`
  (run `npm install` in `tools/push` first).
- One-time: in the Apps Script editor run `setupReminders` and allow access (installs the 5-minute trigger).
- Works in the GitHub Pages app only. iPhone needs iOS 16.4+ and the app opened from the Home Screen;
  Brave on Android needs "Use Google services for push messaging" switched on.

## Develop, test, deploy

```bash
node --test test/api.test.js          # server tests against an in-memory database
NODE_PATH=$(npm root -g) node test/ui.js /tmp/shots   # browser run + screenshots
clasp push                            # updates @HEAD only — players are unaffected
clasp create-version "v0.5.0"
clasp update-deployment AKfycbwAIGWk… -V <version>   # app API
clasp update-deployment AKfycbzRrwHv… -V <version>   # old links
node tools/build-web.js https://script.google.com/macros/s/AKfycbwAIGWk…/exec && git push   # publishes the app
```

**Rollback:** point the live deployment back at the previous version number
(v0.4 = version 4): `clasp update-deployment AKfycbzRrwHv… -V 4`. Git tag `v0.4-baseline` holds the v0.4 source.

## Security model (prototype)

- Players: authenticated only by their private link token; they can read and write only their own check-in for today.
- Staff: email + password (salted, iterated SHA-256, stored in Script Properties, never in the sheet);
  12-hour sessions stored as hashes; 5 failed sign-ins lock an email for 15 minutes; owner can add/remove staff and sign out all devices.
- First run: the owner account is created with a one-time code written into the `Settings` sheet (row "Staff setup code"), which only spreadsheet editors can see.
- Player-entered text is HTML-escaped in the dashboard and formula-escaped in the sheet.
- Anyone with edit access to the spreadsheet or script can see all data — keep both shared with staff only.
