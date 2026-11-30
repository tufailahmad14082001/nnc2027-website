-- National Nurses Convention 2027 — Cloudflare D1 schema.
-- Run this once in the D1 console: Cloudflare dashboard > D1 > nnc2027-db > Console.
-- It is safe to run twice (IF NOT EXISTS everywhere).
--
-- If your nnc2027-db was created BEFORE the screenshot_data column was
-- added, this file alone will NOT add it to the existing table (CREATE
-- TABLE IF NOT EXISTS leaves an existing table untouched). That is fine:
-- the site adds the column itself on the first registration
-- (ALTER TABLE ... ADD COLUMN, ignored if it already exists). If you
-- prefer to add it by hand, run this ONCE in the D1 console:
--   ALTER TABLE registrations ADD COLUMN screenshot_data TEXT;
-- Do NOT run that line twice — SQLite has no IF NOT EXISTS for ADD COLUMN.

CREATE TABLE IF NOT EXISTS registrations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  reg_code TEXT NOT NULL DEFAULT 'PENDING',
  full_name TEXT NOT NULL,
  father_name TEXT NOT NULL DEFAULT '',
  gender TEXT NOT NULL DEFAULT '',
  cnic TEXT NOT NULL DEFAULT '',
  mobile TEXT NOT NULL,
  mobile_norm TEXT NOT NULL,
  email TEXT NOT NULL,
  province TEXT NOT NULL,
  city TEXT NOT NULL,
  institution TEXT NOT NULL,
  category TEXT NOT NULL,
  designation TEXT NOT NULL DEFAULT '',
  pnmc_number TEXT NOT NULL DEFAULT '',
  period TEXT NOT NULL,
  fee INTEGER NOT NULL DEFAULT 0,
  payment_method TEXT NOT NULL DEFAULT '',
  transaction_id TEXT NOT NULL,
  tid_norm TEXT NOT NULL,
  -- Payment screenshot, compressed in the browser to ~200 KB and stored
  -- here as base64 TEXT (no R2 bucket, no card needed). screenshot_key is
  -- kept only so old rows still read; new registrations use screenshot_data.
  screenshot_key TEXT,
  screenshot_data TEXT,
  screenshot_mime TEXT,
  status TEXT NOT NULL DEFAULT 'pending',
  pass_token TEXT,
  checked_in INTEGER NOT NULL DEFAULT 0,
  checked_in_at TEXT,
  admin_note TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

-- One transaction ID confirms one person only, and one mobile number
-- registers one person only. Rejected registrations leave the index,
-- so a rejected person can register again with correct details.
CREATE UNIQUE INDEX IF NOT EXISTS idx_reg_tid_active
  ON registrations(tid_norm) WHERE status != 'rejected';
CREATE UNIQUE INDEX IF NOT EXISTS idx_reg_mobile_active
  ON registrations(mobile_norm) WHERE status != 'rejected';
CREATE UNIQUE INDEX IF NOT EXISTS idx_reg_code
  ON registrations(reg_code);
CREATE UNIQUE INDEX IF NOT EXISTS idx_reg_pass_token
  ON registrations(pass_token) WHERE pass_token IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_reg_status ON registrations(status);
CREATE INDEX IF NOT EXISTS idx_reg_created ON registrations(created_at);

CREATE TABLE IF NOT EXISTS activity_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  action TEXT NOT NULL,
  reg_code TEXT NOT NULL DEFAULT '',
  detail TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_log_created ON activity_log(created_at);

CREATE TABLE IF NOT EXISTS messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  type TEXT NOT NULL,
  name TEXT NOT NULL,
  email TEXT NOT NULL,
  subject TEXT NOT NULL DEFAULT '',
  organization TEXT NOT NULL DEFAULT '',
  phone TEXT NOT NULL DEFAULT '',
  tier TEXT NOT NULL DEFAULT '',
  message TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_msg_created ON messages(created_at);
