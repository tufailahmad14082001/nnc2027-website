# National Nurses Convention 2027 — Cloudflare setup

The site code in this repo is the complete working website. It needs two
things switched on in Cloudflare before registrations can save. Both are
free, and **no payment card is needed anywhere** — payment screenshots are
stored in the D1 database, not in R2 (R2 needs a card on file, so it is
not used at all).

## 1. Create the database (D1)

1. Cloudflare dashboard → **Workers & Pages** → project **nnc2027** → **Settings** → **Functions** → **D1 database bindings** → **Add binding**
   - Variable name: `DB`
   - Choose **Create a new D1 database**, name it `nnc2027-db`, create it.
2. Left menu → **Workers & Pages** → **D1** → open `nnc2027-db` → **Console**
3. Copy the whole contents of `schema.sql` from this repo, paste it into the
   console and click **Execute**. It creates the registrations, activity-log
   and messages tables. It is safe to run twice.

   If your `nnc2027-db` was created before the `screenshot_data` column
   was added, running `schema.sql` again will not add it to the existing
   table — that is fine. The site adds the column itself on the first
   registration, so no extra step is needed.

## 2. Set the Admin Desk code (secret — never put it in the repo)

1. **Workers & Pages** → project **nnc2027** → **Settings** → **Environment
   variables** → **Production** → **Add variable**
   - Variable name: `ADMIN_CODE`
   - Type: **Secret**
   - Value: the Admin Desk code the organizing team already has
     (the same code as the preview Space).
2. Save. The code is checked server-side on every admin request and is never
   sent to the public website files.

## 3. Redeploy

Bindings and secrets only take effect on a new deployment.

- **Workers & Pages** → project **nnc2027** → **Deployments** → open the latest
  deployment → **⋯ → Retry deployment**, or push any small commit to the
  `main` branch of `tufailahmad14082001/nnc2027-website` and Cloudflare
  redeploys automatically.

## 4. Check it works

Open `https://nnc2027.pages.dev/api/health` in a browser. It should show:

```json
{"ok":true,"db":true,"screenshots":true,"adminConfigured":true}
```

`screenshots: true` means screenshot storage is ready — screenshots are
stored in D1, so it is true whenever the database is connected. If any
value is `false`, that binding/secret from steps 1–2 is missing.

Then test on the live site:

1. Register with a test transaction ID → you get a registration code
   (NNC27-0001 …). The site starts empty — delete the test row from the
   Admin Desk afterwards, or reject it.
2. Register again with the **same** transaction ID → it must be refused.
3. Open the Admin Desk at `https://nnc2027.pages.dev/admin.html` (it is not
   linked from the public site) and verify the first registration → the QR
   pass appears in “Check Your Registration & QR Pass”.
4. Admin Desk → Check-in → check the person in → checking in again must
   say “already entered”.

## What is where

- `index.html` — the whole public website (plain HTML/CSS/JavaScript, no React).
- `admin.html` — the Admin Desk on its own page, reached only by its direct
  URL (`https://nnc2027.pages.dev/admin.html`). It is not linked from the
  public site.
- `js/qrcode.js` — QR code library (MIT, Kazuhiko Arase), used only in the
  browser to draw a participant's QR pass from their pass token.
- `functions/api/[[path]].js` — the whole backend: registration, lookup,
  QR pass, contact, sponsorship, Admin Desk, check-in, CSV backup, audit log.
- `schema.sql` — the database tables (step 1 above).
- `README.md` — what the site is and how to update it.

## How screenshots are stored (no R2, no card)

The payment screenshot is resized and compressed in the browser to about
200 KB (JPEG, max 1024 px on the longest side) before upload, then stored
as base64 TEXT in the D1 `registrations` table (`screenshot_data` column).
1,000 screenshots take about 270 MB, well within the D1 free tier. The
Admin Desk reads the screenshot back from D1 and shows it as an image.
