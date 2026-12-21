# Decision log

Choices that shape the app, with the reason and what else was considered. Newest first.

## 2026-12-21 · Owner reset link is logged, never returned

**Security fix:** `ownerResetLink` has no sign-in check (it is run from the script editor) but could also be called
from any web app page, and returned the link: anyone could take over the owner account. It now only writes the link
to the Execution log. A visitor can still call it, which cancels an earlier unused owner link but reveals nothing.
Considered: renaming it `ownerResetLink_` (rejected: the editor can't run private functions).

## 2026-12-17 · v0.6.7

**Red means one thing on staff screens: a player said they can't train.**
Why: it changes today's session; everything red competes for attention, so nothing gets it.
Other urgent flags (e.g. pain 3+ days) are amber with the words "Act now"; low scores are amber with ▼.
Considered: no red at all (rejected: "can't train" must stand out); red for every sev-3 flag (the old way).

**Never pre-fill a wellness answer.**
Why: a default pulls answers towards itself and the data is the point. Hours start blank too.

**The tick only shows after the server has saved.**
Why: a "Done" that was never stored is worse than a slow one. The button says "Saving…" at once (under 0.4 s) instead.

**Not in yet, Missed, Rest day and RPE not collected never look the same.**
Why: a blank must not be read as a zero or as a no-show.
Not in yet = window still open · Missed = closed without an answer · · = RPE not collected · – = no answer.

**Work happens on `develop/<topic>` branches.**
Why: pushing `main` publishes the app (GitHub Pages). A branch can be backed up without going live; it is merged with `--no-ff` only on the owner's approval.

## 2026-12-17 · v0.6.9 · Z-scores (the owner's method)

**Each player is compared with their own rolling 28 days before today**, shown once they have 7 earlier check-ins
("Building baseline 4/7" until then). z = (today − their mean) ÷ their SD (sample SD).
**Review at 1.5 SD worse than usual, Act now at 2 SD** (RPE: 1.5 / 2 SD *harder* than usual).
Considered: 14/21-day or whole-season baselines; 10 or 14 check-ins minimum; −1/−2 bands; z without flags.

**Items:** sleep quality, sleep hours, fatigue and RPE. Stress and pain stay Yes/No.
**Wellness z** = the sum of the sleep, hours and fatigue z-scores, divided by how much that sum varies for the player
over the same 28 days, so it reads on the same scale as the items.
**No SD (the same answer every day): no z-score** rather than dividing by zero or inventing a minimum SD.
The fixed rules (sleep or fatigue 1–2/5, under 6 hours) still apply; the stronger of the two sets the band.
Note: on 1–5 scales a very consistent player can flag on a one-point change. That is what the method says; watch it in use.

**No advice on screen.** Flags state facts ("Fatigue 2/5 · z −1.3 (usual 3)"); the staff decide what to do.

## 2026-12-18 · v0.7.0 · Phone reminders

**Firebase Cloud Messaging (HTTP v1), sent from Apps Script.** Free, works on Android and iPhone home-screen apps.
The key stays in Script Properties; the server signs its own short-lived token. Considered: email/WhatsApp nudges (no API without cost), OneSignal (third party holds player devices).
**Four reminders a day at most**, each sent once: when a questionnaire opens and 30 minutes before it closes,
and only to players who haven't answered. If both are due at once, only the later one goes.
**Players opt in themselves** from the finish screen; staff can see who is signed up, pause everything and send a test, but cannot sign a player up.
Dead phones are removed automatically when Firebase says the address is gone. Up to 4 devices per player.
Also: renamed a duplicate `num_` helper in Analytics.js (it was overridden by Db.js, which dropped 0-hour sleep from z-scores).

## 2026-12-18 · v0.7.1 · Plan as a month calendar; time-saving bug

**Bug (owner):** typing 06:43 saved 06:04. The time box reports each finished part (06:00, 06:04, 06:43) and every one
triggered a save; a slow reply then redrew the row with the half-typed time. **Fix:** a day is now edited in a small panel
and saved once with **Save**; the calendar shows the change at once while the server catches up.
**Plan is a month calendar** (Mon–Sun), each day showing W (wellness) and RPE times, rest days greyed, a red dot for
days changed from the weekly default. Click a day to edit; months ahead up to 10 weeks. Weekly default unchanged below.
Considered: keep the list with a debounce (still long scrolling, the owner asked for a calendar).
**Share link (v0.7.1):** "Copy link" became "Share link". On a phone it opens the phone's own share sheet (WhatsApp,
Mail, Messages…); on a computer a small menu: WhatsApp, Email, Text message, Copy link. After "Reset link" the menu
opens for the new link. No server email needed for players. Considered: emailing links from Apps Script (kept for staff invites).

## 2026-12-18 · v0.7.2 · Staff invites and "Forgot password" by email

**Invite:** the owner enters name + email; the person gets an email (from the account that deployed the app) with a
one-time link to choose their own password (valid 3 days, "Resend" in Staff access). A temporary password can still be set by hand.
**Forgot password** on the sign-in screen: link valid 1 hour, works once, signs that person's other devices out.
It answers the same whether or not the email has access (no fishing for staff addresses), max one email per address per 10 minutes.
The token is in the # part of the link (never sent to a server log) and only its hash is stored.
**Players: no passwords and no emails** — their link is their key; staff send it with Share link.

## 2026-12-18 · v0.7.3 · Staff links are shared, not emailed

v0.7.2's emails never arrived. The club's mail is on Microsoft 365 (MX outlook.com); its SPF does not include Google
and DMARC is p=quarantine, so mail Apps Script sends as the owner's club address is quarantined everywhere, with no error.
**Decision (owner, option 1):** the app makes one-time links and the owner shares them like player links:
invite (3 days) on adding a staff member, **Reset password** per staff member (24 hours), `ownerResetLink` in the editor for the owner.
"Forgot password?" now tells staff to ask the owner. Considered: club IT adds Google to SPF/DKIM; a mail service (Postmark).

## To revisit · Staff password resets depend on the owner (noted 2026-12-18)

Fine for the early days, but if the owner is unavailable a staff member who forgets their password is locked out.
Options, roughly in order of effort:
1. **Second admin**: let the owner make another staff member an "admin" who can also share invite/reset links. No outside help needed (~1 hour).
2. **Club IT allows Google to send from the club's domain** (add Google to SPF, set up DKIM): self-service "Forgot password" emails work again (code from v0.7.2 is in git history).
3. **Send from Outlook via Microsoft Graph** (an app registration in the club's Microsoft 365): emails come from a real club mailbox. Needs IT.
4. **A mail service** (Postmark, Brevo…) on a sub-domain of the club's domain. Needs an account and DNS changes.

**Done in v0.7.4:** option 1 (admins). Options 2–4 stay open for self-service resets.

## 2026-12-18 · v0.7.4 · Admins, clearer plan, reminder timing
- **Admin role.** The owner can make any staff member an admin (Staff access → Make admin). Admins can add and remove staff and share invite/reset links, so resets no longer wait on the owner. Only the owner can make or remove admins, set the app link or sign everyone out. Checked on the server, not just hidden in the page.
- **First name + surname** when adding staff.
- **Plan calendar is explicit.** Each day shows "Wellness 07:00–10:00" / "RPE 12:30–17:00", or a dashed "not scheduled". "By hand" is gone: an unscheduled RPE only opens when staff press Release RPE; unscheduled wellness is open all day.
- **Reminders:** a morning "Good morning! Your check-in is open" when wellness opens, then a nudge **15 min** (was 30) before it closes to anyone who hasn't answered. The same for RPE.
- Changing today's times in the Plan re-arms today's reminders that haven't happened yet, so a moved session still gets its notifications.
- Players can turn reminders on before answering (the card used to appear only afterwards).

## 2026-12-18 · v0.7.5 · Offline check-ins, heat-map, weekly report, new charts, tour
The owner asked for everything on the list except staff notes.
- **No signal:** answers are saved on the phone and sent when there's a connection. The phone sends the time the
  answer was given; the server trusts it only for earlier the same day (max 12 h), so a player can't move an answer to
  another day. Worst case a player could claim an earlier time on the same day, which only affects their own entry.
- **Heat-map** on the Trends tab, using exactly the Today rules (red only for can't train).
- **Weekly report:** CSV with semicolons and decimal commas for Dutch Excel; text cells that start with = + - @ get a
  leading ' so nothing runs as a formula. Printing uses the browser's "Save as PDF". No new permissions; audited.
- **uPlot** replaces the hand-drawn SVG charts; **driver.js** gives the one-minute tour. Both are bundled into
  `src/Vendor.html` (no CDN at run time, ~100 KB, MIT).
- Not done: staff notes on players (owner: not wanted).
