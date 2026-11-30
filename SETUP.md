# National Nurses Convention 2027 — Cloudflare setup

The site code in this repo is the complete working website. It needs three
things switched on in Cloudflare before registrations can save. All three are
free. Do them once, in this order, then redeploy.

## 1. Create the database (D1)

1. Cloudflare dashboard → **Workers & Pages** → project **nnc2027** → **Settings** → **Functions** → **D1 database bindings** → **Add binding**
   - Variable name: `DB`
   - Choose **Create a new D1 database**, name it `nnc2027-db`, create it.
2. Left menu → **Workers & Pages** → **D1** → open `nnc2027-db` → **Console**
3. Copy the whole contents of `schema.sql` from this repo, paste it into the
   console and click **Execute**. It creates the registrations, activity-log
   and messages tables. It is safe to run twice.

## 2. Create screenshot storage (R2)

1. Left menu → **R2 Object Storage** → **Create bucket**, name it
   `nnc2027-screenshots`, create it.
2. **Workers & Pages** → project **nnc2027** → **Settings** → **Functions** →
   **R2 bucket bindings** → **Add binding**
   - Variable name: `SCREENSHOTS`
   - Bucket: `nnc2027-screenshots`

## 3. Set the Admin Desk code (secret — never put it in the repo)

1. **Workers & Pages** → project **nnc2027** → **Settings** → **Environment
   variables** → **Production** → **Add variable**
   - Variable name: `ADMIN_CODE`
   - Type: **Secret**
   - Value: the Admin Desk code the organizing team already has
     (the same code as the preview Space).
2. Save. The code is checked server-side on every admin request and is never
   sent to the public website files.

## 4. Redeploy

Bindings and secrets only take effect on a new deployment.

- **Workers & Pages** → project **nnc2027** → **Deployments** → open the latest
  deployment → **⋯ → Retry deployment**, or push any small commit to the
  `main` branch of `tufailahmad14082001/nnc2027-website` and Cloudflare
  redeploys automatically.

## 5. Check it works

Open `https://nnc2027.pages.dev/api/health` in a browser. It should show:

```json
{"ok":true,"db":true,"screenshots":true,"adminConfigured":true}
```

If any value is `false`, that binding/secret from steps 1–3 is missing.

Then test on the live site:

1. Register with a test transaction ID → you get a registration code
   (NNC27-0001 …). The site starts empty — delete the test row from the
   Admin Desk afterwards, or reject it.
2. Register again with the **same** transaction ID → it must be refused.
3. Admin Desk → verify the first registration → the QR pass appears in
   “Check Your Registration & QR Pass”.
4. Admin Desk → Check-in → check the person in → checking in again must
   say “already entered”.

## What is where

- `index.html` — the whole public website (plain HTML/CSS/JavaScript, no React).
- `js/qrcode.js` — QR code library (MIT, Kazuhiko Arase), used only in the
  browser to draw a participant's QR pass from their pass token.
- `functions/api/[[path]].js` — the whole backend: registration, lookup,
  QR pass, contact, sponsorship, Admin Desk, check-in, CSV backup, audit log.
- `schema.sql` — the database tables (step 1 above).
- `README.md` — what the site is and how to update it.
