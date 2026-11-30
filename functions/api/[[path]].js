// National Nurses Convention 2027 — Cloudflare Pages Functions API.
//
// All data lives in Cloudflare D1 (database binding `DB`) — registrations,
// messages, the audit log AND the payment screenshots (compressed in the
// browser to ~200 KB, stored as base64 TEXT in D1). No R2, no card needed:
// R2 was removed because it requires a payment method on file.
// The Admin Desk code is NEVER stored in this repo: it comes from the
// `ADMIN_CODE` environment variable (a Cloudflare secret) and is checked
// server-side on every admin request.
//
// Routes (all under /api/):
//   POST register            one-time registration (multipart form + screenshot)
//   POST lookup              participant status check (regCode + mobile)
//   POST pass                QR pass token for a verified registration
//   POST contact             contact form message
//   POST sponsorship         sponsorship inquiry
//   POST admin/login         check the Admin Desk code
//   POST admin/registrations list registrations (paginated, 50/page)
//   POST admin/set-status    verify / reject / back to pending
//   POST admin/checkin       entrance check-in by registration id
//   POST admin/checkin-bypass entrance check-in by QR pass token text
//   POST admin/checkin-search search verified registrations for the gate
//   POST admin/export        CSV backup (full / verified / pending)
//   POST admin/activity      audit log
//   POST admin/inbox         contact + sponsorship messages
//   POST admin/screenshot    payment screenshot as a data URL
//   POST admin/delete       permanently delete a registration (admin code + separate delete code)
//   GET  health              binding/config check (no secrets in the reply)

const FEES = {
  student: { early: 300, regular: 500, label: 'Student' },
  intern: { early: 500, regular: 700, label: 'Intern' },
  staff: { early: 500, regular: 700, label: 'Staff Nurse' },
  rn: { early: 500, regular: 700, label: 'Registered Nurse' },
};

// Screenshots are compressed in the browser to ~200 KB before upload, so
// 512 KB here is a generous safety cap (a compressed screenshot that is
// still larger is rejected with a clear message).
const MAX_SCREENSHOT_BYTES = 512 * 1024; // 512 KB
const PAGE_SIZE = 50;

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
  });
}

function fail(error, message, status = 400) {
  return json({ ok: false, error, message }, status);
}

// One transaction ID = one person. Strip #, spaces, dashes and anything
// that is not a letter or digit, so the same payment typed differently
// is still recognised as the same payment.
function normalizeTid(tid) {
  return String(tid || '').replace(/[^A-Za-z0-9]/g, '').toUpperCase();
}

// Mobile numbers typed as 03xx, +92 3xx or 92 3xx are the same number.
function normalizeMobile(mobile) {
  let d = String(mobile || '').replace(/\D/g, '');
  if (d.startsWith('92') && d.length === 12) d = '0' + d.slice(2);
  if (d.startsWith('0092') && d.length === 14) d = '0' + d.slice(4);
  return d;
}

function cleanStr(v, max) {
  if (v === undefined || v === null) return '';
  return String(v).trim().slice(0, max);
}

function validEmail(e) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(e || '');
}

function randomToken(n = 6) {
  const chars = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
  const buf = new Uint8Array(n);
  crypto.getRandomValues(buf);
  let out = '';
  for (const b of buf) out += chars[b % chars.length];
  return out;
}

function csvCell(v) {
  const s = v === null || v === undefined ? '' : String(v);
  return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}

function nowIso() {
  return new Date().toISOString();
}

// Binary bytes -> base64 string (chunked so large images do not blow the stack).
function bytesToBase64(bytes) {
  let binary = '';
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + CHUNK));
  }
  return btoa(binary);
}

// The screenshot_data column was added after the first database was
// created. Fresh databases get it from schema.sql; on an older database
// this adds it on first use. The ALTER fails (harmlessly) when the
// column already exists, so this is safe to run on every registration.
async function ensureScreenshotColumn(env) {
  try {
    await env.DB.prepare('ALTER TABLE registrations ADD COLUMN screenshot_data TEXT').run();
  } catch (e) {
    // Column already exists — nothing to do.
  }
}

// Constant-time comparison so the admin code cannot be guessed by timing.
function codesEqual(a, b) {
  const x = String(a || '');
  const y = String(b || '');
  if (x.length !== y.length) return false;
  let diff = 0;
  for (let i = 0; i < x.length; i++) diff |= x.charCodeAt(i) ^ y.charCodeAt(i);
  return diff === 0;
}

function checkAdmin(env, body) {
  if (!env.ADMIN_CODE) return fail('ADMIN_NOT_CONFIGURED', 'The Admin Desk code has not been set up in Cloudflare yet.', 503);
  if (!body || !codesEqual(body.adminCode, env.ADMIN_CODE)) {
    return fail('BAD_ADMIN_CODE', 'Wrong Admin Desk code.', 401);
  }
  return null;
}

// Deleting is destructive, so it needs a SECOND, separate code — the normal
// Admin Desk code alone is never enough to delete. The delete code comes
// from the DELETE_CODE environment variable (a Cloudflare secret) and is
// checked server-side with the same constant-time compare.
function checkDeleteCode(env, body) {
  if (!env.DELETE_CODE) return fail('DELETE_NOT_CONFIGURED', 'Delete code not set up yet.', 503);
  if (!body || !codesEqual(body.deleteCode, env.DELETE_CODE)) {
    return fail('BAD_DELETE_CODE', 'Wrong delete code.', 401);
  }
  return null;
}

async function logActivity(env, action, regCode, detail) {
  try {
    await env.DB.prepare(
      'INSERT INTO activity_log (action, reg_code, detail, created_at) VALUES (?, ?, ?, ?)'
    ).bind(action, regCode || '', detail || '', nowIso()).run();
  } catch (e) {
    // Logging must never break the main action.
    console.error('activity log failed', e);
  }
}

function publicReg(row) {
  if (!row) return null;
  return {
    regCode: row.reg_code,
    fullName: row.full_name,
    category: row.category,
    period: row.period,
    fee: row.fee,
    status: row.status,
    checkedIn: !!row.checked_in,
    createdAt: row.created_at,
  };
}

function adminReg(row) {
  if (!row) return null;
  return {
    id: row.id,
    regCode: row.reg_code,
    fullName: row.full_name,
    fatherName: row.father_name,
    gender: row.gender,
    cnic: row.cnic,
    mobile: row.mobile,
    email: row.email,
    province: row.province,
    city: row.city,
    institution: row.institution,
    category: row.category,
    designation: row.designation,
    pnmcNumber: row.pnmc_number,
    period: row.period,
    fee: row.fee,
    paymentMethod: row.payment_method,
    transactionId: row.transaction_id,
    hasScreenshot: !!row.screenshot_data,
    status: row.status,
    checkedIn: !!row.checked_in,
    checkedInAt: row.checked_in_at,
    adminNote: row.admin_note,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

async function readJson(request) {
  try {
    return await request.json();
  } catch (e) {
    return null;
  }
}

// ---------------------------------------------------------------- register
async function handleRegister(request, env) {
  if (!env.DB) return fail('DB_NOT_CONFIGURED', 'The registrations database is not connected yet.', 503);
  // Adds the screenshot_data column on older databases that were created
  // before it existed; a no-op when it is already there.
  await ensureScreenshotColumn(env);

  let form;
  try {
    form = await request.formData();
  } catch (e) {
    return fail('BAD_FORM', 'Could not read the registration form.', 400);
  }

  const f = {
    fullName: cleanStr(form.get('fullName'), 120),
    fatherName: cleanStr(form.get('fatherName'), 120),
    gender: cleanStr(form.get('gender'), 20),
    cnic: cleanStr(form.get('cnic'), 20),
    mobile: cleanStr(form.get('mobile'), 20),
    email: cleanStr(form.get('email'), 160),
    province: cleanStr(form.get('province'), 60),
    city: cleanStr(form.get('city'), 60),
    institution: cleanStr(form.get('institution'), 160),
    category: cleanStr(form.get('category'), 20),
    designation: cleanStr(form.get('designation'), 120),
    pnmcNumber: cleanStr(form.get('pnmcNumber'), 40),
    period: cleanStr(form.get('period'), 20),
    paymentMethod: cleanStr(form.get('paymentMethod'), 60),
    transactionId: cleanStr(form.get('transactionId'), 80),
    consent: form.get('consent'),
  };
  const shot = form.get('screenshot');
  // The browser compresses the screenshot and sends it as a base64 data
  // URL in this field; a raw file upload is also accepted as a fallback.
  const shotDataField = form.get('screenshotData');

  const missing = [];
  if (f.fullName.length < 2) missing.push('full name');
  if (f.fatherName.length < 2) missing.push('father name');
  if (!['Female', 'Male', 'Other'].includes(f.gender)) missing.push('gender');
  if (normalizeMobile(f.mobile).length < 10) missing.push('a valid mobile number');
  if (!validEmail(f.email)) missing.push('a valid email');
  if (f.province.length < 2) missing.push('province');
  if (f.city.length < 2) missing.push('city');
  if (f.institution.length < 2) missing.push('college / university / institution');
  if (!FEES[f.category]) missing.push('participant category');
  if (!['early', 'regular'].includes(f.period)) missing.push('fee period');
  if (normalizeTid(f.transactionId).length < 4) missing.push('transaction ID');
  const hasShotFile = shot && typeof shot !== 'string' && shot.size > 0;
  const hasShotData = typeof shotDataField === 'string' && shotDataField.startsWith('data:image/');
  if (!hasShotFile && !hasShotData) missing.push('payment screenshot');
  if (f.consent !== 'on' && f.consent !== 'true' && f.consent !== true) missing.push('consent');
  if (missing.length) return fail('MISSING_FIELDS', 'Please complete: ' + missing.join(', ') + '.', 400);

  // Read the screenshot into base64 TEXT for storage in D1. Primary path:
  // the compressed data URL the browser sends; fallback: a raw image file.
  let shotBase64 = '';
  let shotMime = 'image/jpeg';
  if (hasShotData) {
    const m = shotDataField.match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,([A-Za-z0-9+/=]+)$/);
    if (!m) return fail('BAD_SCREENSHOT', 'The payment screenshot could not be read. Please choose the image again.', 400);
    shotMime = m[1];
    shotBase64 = m[2];
    if (Math.ceil(shotBase64.length * 3 / 4) > MAX_SCREENSHOT_BYTES) {
      return fail('BAD_SCREENSHOT', 'The payment screenshot is too large. Please choose a smaller image.', 400);
    }
  } else {
    if (!shot.type || !shot.type.startsWith('image/')) {
      return fail('BAD_SCREENSHOT', 'The payment screenshot must be an image file.', 400);
    }
    if (shot.size > MAX_SCREENSHOT_BYTES) {
      return fail('BAD_SCREENSHOT', 'The payment screenshot is too large (maximum 512 KB after compression). Please choose a smaller image.', 400);
    }
    shotMime = shot.type || 'image/jpeg';
    shotBase64 = bytesToBase64(new Uint8Array(await shot.arrayBuffer()));
  }

  const tidNorm = normalizeTid(f.transactionId);
  const mobileNorm = normalizeMobile(f.mobile);
  const fee = FEES[f.category][f.period];

  // One transaction ID confirms one person only; same for one mobile number.
  // Rejected registrations do not block a fresh, correct registration.
  const dupTid = await env.DB.prepare(
    "SELECT id FROM registrations WHERE tid_norm = ? AND status != 'rejected' LIMIT 1"
  ).bind(tidNorm).first();
  if (dupTid) {
    return fail('DUPLICATE_TID', 'This transaction ID has already been used for a registration. One transaction ID confirms one person only.', 409);
  }
  const dupMobile = await env.DB.prepare(
    "SELECT id FROM registrations WHERE mobile_norm = ? AND status != 'rejected' LIMIT 1"
  ).bind(mobileNorm).first();
  if (dupMobile) {
    return fail('DUPLICATE_MOBILE', 'This mobile number is already registered. One person cannot register twice with the same mobile number.', 409);
  }

  let inserted;
  try {
    inserted = await env.DB.prepare(
      `INSERT INTO registrations
        (reg_code, full_name, father_name, gender, cnic, mobile, mobile_norm, email,
         province, city, institution, category, designation, pnmc_number, period, fee,
         payment_method, transaction_id, tid_norm, screenshot_data, screenshot_mime,
         status, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?)`
    ).bind(
      'PENDING', f.fullName, f.fatherName, f.gender, f.cnic, f.mobile, mobileNorm, f.email,
      f.province, f.city, f.institution, FEES[f.category].label, f.designation, f.pnmcNumber,
      f.period, fee, f.paymentMethod, f.transactionId, tidNorm, shotBase64, shotMime,
      nowIso(), nowIso()
    ).run();
  } catch (e) {
    // A race that slips past the checks above is caught by the unique indexes.
    const msg = String(e && e.message || '');
    if (/UNIQUE constraint failed: registrations.tid_norm/i.test(msg)) {
      return fail('DUPLICATE_TID', 'This transaction ID has already been used for a registration. One transaction ID confirms one person only.', 409);
    }
    if (/UNIQUE constraint failed: registrations.mobile_norm/i.test(msg)) {
      return fail('DUPLICATE_MOBILE', 'This mobile number is already registered. One person cannot register twice with the same mobile number.', 409);
    }
    console.error('registration insert failed', e);
    return fail('SAVE_FAILED', 'Could not save your registration. Please try again.', 500);
  }

  const id = inserted.meta && inserted.meta.last_row_id;
  const regCode = 'NNC27-' + String(id).padStart(4, '0');
  await env.DB.prepare('UPDATE registrations SET reg_code = ? WHERE id = ?')
    .bind(regCode, id).run();
  await logActivity(env, 'REGISTER', regCode, f.fullName + ' — ' + FEES[f.category].label + ', Rs ' + fee);

  return json({ ok: true, regCode, fee, status: 'pending' });
}

// ------------------------------------------------------------------ lookup
async function handleLookup(request, env) {
  if (!env.DB) return fail('DB_NOT_CONFIGURED', 'The registrations database is not connected yet.', 503);
  const body = await readJson(request);
  if (!body) return fail('BAD_REQUEST', 'Invalid request.', 400);
  const regCode = cleanStr(body.regCode, 24).toUpperCase();
  const mobileNorm = normalizeMobile(body.mobile);
  if (!regCode || mobileNorm.length < 10) return fail('MISSING_FIELDS', 'Enter your registration code and mobile number.', 400);
  const row = await env.DB.prepare(
    'SELECT * FROM registrations WHERE reg_code = ? AND mobile_norm = ? LIMIT 1'
  ).bind(regCode, mobileNorm).first();
  if (!row) return fail('NOT_FOUND', 'No registration matches that code and mobile number. Check both and try again.', 404);
  return json({ ok: true, registration: publicReg(row) });
}

// -------------------------------------------------------------------- pass
async function handlePass(request, env) {
  if (!env.DB) return fail('DB_NOT_CONFIGURED', 'The registrations database is not connected yet.', 503);
  const body = await readJson(request);
  if (!body) return fail('BAD_REQUEST', 'Invalid request.', 400);
  const regCode = cleanStr(body.regCode, 24).toUpperCase();
  const mobileNorm = normalizeMobile(body.mobile);
  const row = await env.DB.prepare(
    'SELECT * FROM registrations WHERE reg_code = ? AND mobile_norm = ? LIMIT 1'
  ).bind(regCode, mobileNorm).first();
  if (!row) return fail('NOT_FOUND', 'No registration matches that code and mobile number.', 404);
  if (row.status !== 'verified' || !row.pass_token) {
    return fail('NOT_VERIFIED', 'Your QR pass is issued only after the finance team verifies your payment. Your registration is currently: ' + row.status + '.', 403);
  }
  return json({
    ok: true,
    pass: {
      regCode: row.reg_code,
      fullName: row.full_name,
      category: row.category,
      passToken: row.pass_token,
      checkedIn: !!row.checked_in,
    },
  });
}

// ----------------------------------------------------------------- contact
async function handleContact(request, env) {
  if (!env.DB) return fail('DB_NOT_CONFIGURED', 'The message store is not connected yet.', 503);
  const body = await readJson(request);
  if (!body) return fail('BAD_REQUEST', 'Invalid request.', 400);
  const name = cleanStr(body.name, 120);
  const email = cleanStr(body.email, 160);
  const subject = cleanStr(body.subject, 160);
  const message = cleanStr(body.message, 2000);
  if (name.length < 2 || !validEmail(email) || subject.length < 2 || message.length < 5) {
    return fail('MISSING_FIELDS', 'Please complete your name, a valid email, subject and message.', 400);
  }
  await env.DB.prepare(
    "INSERT INTO messages (type, name, email, subject, message, created_at) VALUES ('contact', ?, ?, ?, ?, ?)"
  ).bind(name, email, subject, message, nowIso()).run();
  return json({ ok: true });
}

// ------------------------------------------------------------- sponsorship
async function handleSponsorship(request, env) {
  if (!env.DB) return fail('DB_NOT_CONFIGURED', 'The message store is not connected yet.', 503);
  const body = await readJson(request);
  if (!body) return fail('BAD_REQUEST', 'Invalid request.', 400);
  const organization = cleanStr(body.organization, 160);
  const contactName = cleanStr(body.contactName, 120);
  const email = cleanStr(body.email, 160);
  const phone = cleanStr(body.phone, 20);
  const tier = cleanStr(body.tier, 40);
  const message = cleanStr(body.message, 1000);
  const tiers = ['Diamond', 'Gold', 'Silver', 'Supporting Partner', 'Media Partner'];
  if (organization.length < 2 || contactName.length < 2 || !validEmail(email) || !tiers.includes(tier)) {
    return fail('MISSING_FIELDS', 'Please complete your organization, contact name, a valid email and partnership tier.', 400);
  }
  await env.DB.prepare(
    "INSERT INTO messages (type, name, email, subject, organization, phone, tier, message, created_at) VALUES ('sponsorship', ?, ?, ?, ?, ?, ?, ?, ?)"
  ).bind(contactName, email, tier + ' partnership inquiry', organization, phone, tier, message, nowIso()).run();
  return json({ ok: true });
}

// ------------------------------------------------------------------- admin
async function handleAdminLogin(request, env) {
  const body = await readJson(request);
  const err = checkAdmin(env, body);
  if (err) return err;
  return json({ ok: true, valid: true });
}

async function handleAdminList(request, env) {
  if (!env.DB) return fail('DB_NOT_CONFIGURED', 'The registrations database is not connected yet.', 503);
  const body = await readJson(request);
  const err = checkAdmin(env, body);
  if (err) return err;
  const status = ['all', 'pending', 'verified', 'rejected'].includes(body.status) ? body.status : 'all';
  const search = cleanStr(body.search, 80);
  const page = Math.max(1, parseInt(body.page, 10) || 1);
  const offset = (page - 1) * PAGE_SIZE;

  const where = [];
  const args = [];
  if (status !== 'all') { where.push('status = ?'); args.push(status); }
  if (search) {
    where.push('(full_name LIKE ? OR reg_code LIKE ? OR mobile LIKE ? OR transaction_id LIKE ?)');
    const s = '%' + search + '%';
    args.push(s, s, s, s);
  }
  const clause = where.length ? 'WHERE ' + where.join(' AND ') : '';
  const countRow = await env.DB.prepare('SELECT COUNT(*) AS n FROM registrations ' + clause).bind(...args).first();
  const total = (countRow && countRow.n) || 0;
  const rows = await env.DB.prepare(
    'SELECT * FROM registrations ' + clause + ' ORDER BY id DESC LIMIT ? OFFSET ?'
  ).bind(...args, PAGE_SIZE, offset).all();
  return json({
    ok: true,
    rows: (rows.results || []).map(adminReg),
    total,
    page,
    pages: Math.max(1, Math.ceil(total / PAGE_SIZE)),
  });
}

async function handleAdminSetStatus(request, env) {
  if (!env.DB) return fail('DB_NOT_CONFIGURED', 'The registrations database is not connected yet.', 503);
  const body = await readJson(request);
  const err = checkAdmin(env, body);
  if (err) return err;
  const id = parseInt(body.id, 10);
  const status = body.status;
  const note = cleanStr(body.note, 300);
  if (!id || !['pending', 'verified', 'rejected'].includes(status)) {
    return fail('BAD_REQUEST', 'Invalid registration or status.', 400);
  }
  const row = await env.DB.prepare('SELECT * FROM registrations WHERE id = ? LIMIT 1').bind(id).first();
  if (!row) return fail('NOT_FOUND', 'Registration not found.', 404);

  let passToken = row.pass_token;
  let action = 'UNVERIFY';
  if (status === 'verified') {
    if (!passToken) passToken = row.reg_code + '-' + randomToken(6);
    action = 'VERIFY';
  } else {
    // Rejecting or moving back to pending revokes the QR pass.
    passToken = null;
    action = status === 'rejected' ? 'REJECT' : 'UNVERIFY';
  }
  await env.DB.prepare(
    "UPDATE registrations SET status = ?, pass_token = ?, checked_in = ?, checked_in_at = NULL, admin_note = ?, updated_at = ? WHERE id = ?"
  ).bind(status, passToken, status === 'verified' ? (row.checked_in || 0) : 0, note, nowIso(), id).run();
  await logActivity(env, action, row.reg_code, row.full_name + (note ? ' — ' + note : ''));
  return json({ ok: true, regCode: row.reg_code, status, passToken: passToken || null });
}

async function doCheckin(env, row) {
  if (!row) return fail('NOT_FOUND', 'No matching pass found.', 404);
  if (row.status !== 'verified') {
    return fail('NOT_VERIFIED', row.full_name + ' (' + row.reg_code + ') is not verified — status: ' + row.status + '. Entry refused.', 403);
  }
  if (row.checked_in) {
    return fail('ALREADY_CHECKED_IN', row.full_name + ' (' + row.reg_code + ') has already entered. Double entry flagged — checked in at ' + (row.checked_in_at || 'earlier') + '.', 409);
  }
  await env.DB.prepare('UPDATE registrations SET checked_in = 1, checked_in_at = ?, updated_at = ? WHERE id = ?')
    .bind(nowIso(), nowIso(), row.id).run();
  await logActivity(env, 'CHECKIN', row.reg_code, row.full_name + ' entered at the gate.');
  return json({ ok: true, regCode: row.reg_code, fullName: row.full_name, category: row.category });
}

async function handleAdminCheckin(request, env) {
  if (!env.DB) return fail('DB_NOT_CONFIGURED', 'The registrations database is not connected yet.', 503);
  const body = await readJson(request);
  const err = checkAdmin(env, body);
  if (err) return err;
  const id = parseInt(body.id, 10);
  if (!id) return fail('BAD_REQUEST', 'Invalid registration.', 400);
  const row = await env.DB.prepare('SELECT * FROM registrations WHERE id = ? LIMIT 1').bind(id).first();
  return doCheckin(env, row);
}

async function handleAdminCheckinBypass(request, env) {
  if (!env.DB) return fail('DB_NOT_CONFIGURED', 'The registrations database is not connected yet.', 503);
  const body = await readJson(request);
  const err = checkAdmin(env, body);
  if (err) return err;
  const passText = cleanStr(body.passText, 300);
  if (passText.length < 8) return fail('BAD_REQUEST', 'Enter the full pass code from the QR pass.', 400);
  // The QR pass encodes exactly this token; a forged or revoked pass has
  // no matching verified registration, so it is refused.
  const row = await env.DB.prepare('SELECT * FROM registrations WHERE pass_token = ? LIMIT 1').bind(passText).first();
  if (!row) return fail('NOT_FOUND', 'This pass is not valid. It may be forged, revoked, or from a rejected registration — entry refused.', 404);
  return doCheckin(env, row);
}

async function handleAdminCheckinSearch(request, env) {
  if (!env.DB) return fail('DB_NOT_CONFIGURED', 'The registrations database is not connected yet.', 503);
  const body = await readJson(request);
  const err = checkAdmin(env, body);
  if (err) return err;
  const q = cleanStr(body.query, 80);
  if (q.length < 2) return fail('BAD_REQUEST', 'Type at least 2 characters to search.', 400);
  const s = '%' + q + '%';
  const rows = await env.DB.prepare(
    "SELECT * FROM registrations WHERE status = 'verified' AND (full_name LIKE ? OR reg_code LIKE ? OR mobile LIKE ?) ORDER BY id DESC LIMIT 20"
  ).bind(s, s, s).all();
  return json({ ok: true, rows: (rows.results || []).map(adminReg) });
}

async function handleAdminExport(request, env) {
  if (!env.DB) return fail('DB_NOT_CONFIGURED', 'The registrations database is not connected yet.', 503);
  const body = await readJson(request);
  const err = checkAdmin(env, body);
  if (err) return err;
  const status = ['all', 'pending', 'verified', 'rejected'].includes(body.status) ? body.status : 'all';
  const clause = status === 'all' ? '' : 'WHERE status = ?';
  const args = status === 'all' ? [] : [status];
  const rows = await env.DB.prepare(
    'SELECT * FROM registrations ' + clause + ' ORDER BY id ASC'
  ).bind(...args).all();
  const header = ['Registration Code', 'Full Name', 'Father Name', 'Gender', 'CNIC', 'Mobile', 'Email', 'Province', 'City', 'Institution', 'Category', 'Designation', 'PNMC Number', 'Period', 'Fee (Rs)', 'Payment Method', 'Transaction ID', 'Status', 'Checked In', 'Checked In At', 'Registered At'];
  const lines = [header.map(csvCell).join(',')];
  for (const r of rows.results || []) {
    lines.push([
      r.reg_code, r.full_name, r.father_name, r.gender, r.cnic, r.mobile, r.email,
      r.province, r.city, r.institution, r.category, r.designation, r.pnmc_number,
      r.period, r.fee, r.payment_method, r.transaction_id, r.status,
      r.checked_in ? 'Yes' : 'No', r.checked_in_at, r.created_at,
    ].map(csvCell).join(','));
  }
  await logActivity(env, 'EXPORT', '', 'CSV backup downloaded (' + status + ', ' + (rows.results || []).length + ' rows).');
  return json({ ok: true, csv: lines.join('\n'), count: (rows.results || []).length, status });
}

async function handleAdminActivity(request, env) {
  if (!env.DB) return fail('DB_NOT_CONFIGURED', 'The registrations database is not connected yet.', 503);
  const body = await readJson(request);
  const err = checkAdmin(env, body);
  if (err) return err;
  const limit = Math.min(200, Math.max(1, parseInt(body.limit, 10) || 100));
  const rows = await env.DB.prepare('SELECT * FROM activity_log ORDER BY id DESC LIMIT ?').bind(limit).all();
  return json({ ok: true, entries: rows.results || [] });
}

async function handleAdminInbox(request, env) {
  if (!env.DB) return fail('DB_NOT_CONFIGURED', 'The registrations database is not connected yet.', 503);
  const body = await readJson(request);
  const err = checkAdmin(env, body);
  if (err) return err;
  const rows = await env.DB.prepare('SELECT * FROM messages ORDER BY id DESC LIMIT 200').all();
  return json({ ok: true, messages: rows.results || [] });
}

async function handleAdminScreenshot(request, env) {
  if (!env.DB) return fail('DB_NOT_CONFIGURED', 'The registrations database is not connected yet.', 503);
  const body = await readJson(request);
  const err = checkAdmin(env, body);
  if (err) return err;
  const id = parseInt(body.id, 10);
  if (!id) return fail('BAD_REQUEST', 'Invalid registration.', 400);
  // Adds the screenshot_data column on older databases (no-op if present).
  await ensureScreenshotColumn(env);
  const row = await env.DB.prepare('SELECT screenshot_data, screenshot_mime FROM registrations WHERE id = ? LIMIT 1').bind(id).first();
  if (!row || !row.screenshot_data) return fail('NOT_FOUND', 'No screenshot saved for this registration.', 404);
  const dataUrl = 'data:' + (row.screenshot_mime || 'image/jpeg') + ';base64,' + row.screenshot_data;
  return json({ ok: true, dataUrl });
}

// ------------------------------------------------------------- admin/delete
// Permanently delete a registration: the row (its screenshot is stored
// in the same row), plus its audit-log entries, so the transaction ID
// and mobile number are freed for a fresh registration. The delete
// itself is then written to the audit log as the only remaining entry
// for this registration code, so the removal stays traceable.
// Requires BOTH the Admin Desk code AND a separate delete code
// (DELETE_CODE env secret). The admin code alone can never delete.
async function handleAdminDelete(request, env) {
  if (!env.DB) return fail('DB_NOT_CONFIGURED', 'The registrations database is not connected yet.', 503);
  const body = await readJson(request);
  const err = checkAdmin(env, body);
  if (err) return err;
  const delErr = checkDeleteCode(env, body);
  if (delErr) return delErr;
  const id = parseInt(body.id, 10);
  if (!id) return fail('BAD_REQUEST', 'Invalid registration.', 400);
  const row = await env.DB.prepare('SELECT * FROM registrations WHERE id = ? LIMIT 1').bind(id).first();
  if (!row) return fail('NOT_FOUND', 'Registration not found.', 404);
  const regCode = row.reg_code;
  const fullName = row.full_name;
  await env.DB.prepare('DELETE FROM activity_log WHERE reg_code = ?').bind(regCode).run();
  await env.DB.prepare('DELETE FROM registrations WHERE id = ?').bind(id).run();
  await logActivity(env, 'DELETE', regCode, fullName + ' — registration deleted permanently.');
  return json({ ok: true, regCode });
}

// ------------------------------------------------------------------ router
export async function onRequest(context) {
  const { request, env } = context;
  const segments = (context.params.path || []).filter(Boolean);
  const route = segments.join('/');
  try {
    if (request.method === 'GET' && route === 'health') {
      // "screenshots" now means screenshot storage in D1 (no R2 any more):
      // screenshots are stored as base64 TEXT in the registrations table,
      // so they are available whenever the database is.
      return json({
        ok: true,
        db: !!env.DB,
        screenshots: !!env.DB,
        adminConfigured: !!env.ADMIN_CODE,
      });
    }
    if (request.method !== 'POST') return fail('METHOD_NOT_ALLOWED', 'Use POST for this endpoint.', 405);
    switch (route) {
      case 'register': return handleRegister(request, env);
      case 'lookup': return handleLookup(request, env);
      case 'pass': return handlePass(request, env);
      case 'contact': return handleContact(request, env);
      case 'sponsorship': return handleSponsorship(request, env);
      case 'admin/login': return handleAdminLogin(request, env);
      case 'admin/registrations': return handleAdminList(request, env);
      case 'admin/set-status': return handleAdminSetStatus(request, env);
      case 'admin/checkin': return handleAdminCheckin(request, env);
      case 'admin/checkin-bypass': return handleAdminCheckinBypass(request, env);
      case 'admin/checkin-search': return handleAdminCheckinSearch(request, env);
      case 'admin/export': return handleAdminExport(request, env);
      case 'admin/activity': return handleAdminActivity(request, env);
      case 'admin/inbox': return handleAdminInbox(request, env);
      case 'admin/screenshot': return handleAdminScreenshot(request, env);
      case 'admin/delete': return handleAdminDelete(request, env);
      default: return fail('NOT_FOUND', 'Unknown API endpoint: /api/' + route, 404);
    }
  } catch (e) {
    console.error('API error on /api/' + route, e);
    return fail('SERVER_ERROR', 'Something went wrong. Please try again.', 500);
  }
}
