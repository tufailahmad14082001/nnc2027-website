# National Nurses Convention 2027 — Website

Full working website for the National Nurses Convention 2027, organised by
the Nursing Student Movement (NSM), Peshawar. Plain HTML/CSS/JavaScript —
no React, no framework — so the team can edit the files directly.

Theme: One Profession – One Voice – One Struggle

Live site: https://nnc2027.pages.dev/

## What the site does

- **Registration that saves.** One-time form: full details, transaction ID
  and payment screenshot. The transaction ID is checked server-side — one
  transaction ID confirms one person only, a duplicate is refused
  automatically, and a duplicate mobile number is refused too. A screenshot
  alone is never proof; the finance team checks the transaction ID against
  the real payment account.
- **Check Your Registration & QR Pass.** Participants check their status
  with registration code + mobile. The QR pass appears only after
  verification, and is drawn in the browser from the pass token.
- **Admin Desk** (on `admin.html`, not linked from the public site). Server-side code (never in this repo). Verify / reject /
  back to pending, view payment screenshots, entrance check-in (by search
  or by QR pass code — forged, rejected or revoked passes are refused and
  double entry is flagged), permanently delete a registration (with a
  confirm step — deleting frees its transaction ID and mobile number for
  a fresh registration), CSV data backup, Activity Log, and the
  contact/sponsorship inbox.
- **Contact and sponsorship forms** that save messages for the team.

## Files

- `index.html` — the public website: Home, About, Welcome Messages,
  Agenda & Themes, Speakers & Guests, Registration, Check Registration &
  QR Pass, Programme / Schedule, Organizing Committee, Sponsorship,
  Gallery & Media, FAQs, Contact. No Admin Desk content anywhere in it.
- `admin.html` — the Admin Desk on its own page, reached only by its direct
  URL (`/admin.html`). It is not linked from the public site. Same Admin
  Desk as before: login, registrations, verify / reject, gate check-in,
  QR pass view, CSV backup, Activity Log, messages, screenshots, delete
  (needs the separate delete code).
- `images/nsm-logo.png` (+ `images/nsm-logo@2x.png`) — the NSM logo.
- `js/qrcode.js` — QR code library (MIT, Kazuhiko Arase), used in the
  browser to draw a participant's QR pass.
- `functions/api/[[path]].js` — the whole backend (Cloudflare Pages
  Functions): registration, lookup, QR pass, contact, sponsorship,
  Admin Desk, check-in, CSV backup, audit log.
- `schema.sql` — the database tables for Cloudflare D1.
- `SETUP.md` — the one-time Cloudflare setup: D1 database, Admin Desk
  secret, redeploy, and how to test. No R2, no card needed.

## How data is stored

- Registrations, messages and the audit log: Cloudflare **D1** database
  (binding `DB`).
- Payment screenshots: also in **D1** — compressed in the browser to about
  200 KB (JPEG, max 1024 px) and stored as base64 TEXT in the
  `registrations` table. No R2 bucket is used, because R2 needs a payment
  method on file and the team has no card.
- Admin Desk code: Cloudflare **secret** `ADMIN_CODE`, checked server-side.
  It is not in this repo, not in the website files, and not in the browser.
- The live site starts empty — no test rows are shipped.

## Facts on the site

- Fees: Early Bird for 10 days only — Student Rs 300, Intern/Staff Rs 500;
  then Regular — Student Rs 500, Intern/Staff Rs 700.
- Official contact: 03397803334, ru9803334@gmail.com
- Date, venue, speakers, committee and the official payment account are
  "To be announced" — nothing is invented here.

## Hosting

- Cloudflare Pages project `nnc2027`, from this repo (`main` branch, no
  build command, output `/`). Every push to `main` redeploys automatically.
- Before registrations can save, the one-time setup in `SETUP.md` must be
  done (D1 + `ADMIN_CODE` secret), then redeploy. No card is needed.
