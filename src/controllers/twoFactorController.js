/**
 * Two-Factor Authentication (TOTP)
 * Compatible with Google Authenticator, Authy, 1Password, etc.
 */
const speakeasy = require('speakeasy');
const { trustDevice, clearTrust } = require('../utils/twoFactorTrust');
const { publicUser } = require('../utils/sanitizeUser');
const QRCode = require('qrcode');
const crypto = require('crypto');
const SupabaseDB = require('../models/SupabaseDB');

const users = new SupabaseDB('users');

// ── Per-ACCOUNT throttle on the second factor ───────────────────────────────
// The route carries loginLimiter, which is 10 failures per 15 minutes per IP.
// A six-digit code with window:1 leaves roughly three codes valid at any
// moment, so one IP is nowhere near a threat — but the limit is per IP, and an
// attacker who already has the password can spread attempts across hosts: a
// thousand of them is ~960,000 tries a day, which beats a six-digit code
// several times over. The code being brute-forced belongs to ONE account, so
// the counter has to live on the account too.
//
// Also bounds the half-authenticated window: pending2faUserId used to sit in
// the session for its full seven-day life, so a password on its own bought
// unlimited time to work on the second factor.
const MAX_2FA_FAILURES = 10;
const FAILURE_WINDOW_MS = 15 * 60 * 1000;
const PENDING_TTL_MS = 10 * 60 * 1000;
const failures = new Map();
exports._failures = failures;

function failureState(userId) {
  const now = Date.now();
  const f = failures.get(userId);
  if (!f || now - f.first > FAILURE_WINDOW_MS) return null;
  return f;
}
function lockedOut(userId) {
  const f = failureState(userId);
  return !!(f && f.count >= MAX_2FA_FAILURES);
}
function recordFailure(userId) {
  const now = Date.now();
  const f = failureState(userId);
  if (f) { f.count += 1; return; }
  if (failures.size > 5000) failures.clear();
  failures.set(userId, { count: 1, first: now });
}
function clearFailures(userId) { failures.delete(userId); }
exports.clear2faFailures = clearFailures;

function genBackupCodes(n = 10) {
  return Array.from({ length: n }, () =>
    crypto.randomBytes(5).toString('hex').toUpperCase().match(/.{1,5}/g).join('-')
  );
}

// POST /api/2fa/setup — generate a new secret + QR (pending verification)
exports.setup = async (req, res) => {
  try {
    if (!req.session.userId) return res.status(401).json({ success: false, message: 'Not authenticated.' });

    const user = await users.findById(req.session.userId);
    if (!user) return res.status(404).json({ success: false, message: 'User not found.' });

    if (user.twoFactorEnabled) {
      return res.status(400).json({ success: false, message: 'Two-factor is already enabled. Disable it first.' });
    }

    const secret = speakeasy.generateSecret({
      name: `Guideon (${user.email})`,
      issuer: 'Guideon',
      length: 20,
    });

    // Store the secret temporarily in the session — only persisted to DB after verification
    req.session.pending2faSecret = secret.base32;

    const qrDataUrl = await QRCode.toDataURL(secret.otpauth_url);

    res.json({
      success: true,
      secret: secret.base32,
      qrCode: qrDataUrl,
      otpauth: secret.otpauth_url,
    });
  } catch (err) {
    console.error('[2FA setup]', err);
    res.status(500).json({ success: false, message: 'Server error.' });
  }
};

// POST /api/2fa/enable — verify a TOTP code and persist the secret
exports.enable = async (req, res) => {
  try {
    if (!req.session.userId) return res.status(401).json({ success: false, message: 'Not authenticated.' });
    const { code } = req.body;
    const secret = req.session.pending2faSecret;
    if (!secret) return res.status(400).json({ success: false, message: 'Run setup first.' });
    if (!code || !/^\d{6}$/.test(code)) {
      return res.status(400).json({ success: false, message: 'Invalid code format.' });
    }

    const ok = speakeasy.totp.verify({ secret, encoding: 'base32', token: code, window: 1 });
    if (!ok) return res.status(401).json({ success: false, message: 'Wrong code. Try again.' });

    const backupCodes = genBackupCodes();
    await users.update(req.session.userId, {
      twoFactorSecret: secret,
      twoFactorEnabled: true,
      twoFactorBackupCodes: backupCodes,
    });
    // A code was just proved on this browser, so do not challenge it again on
    // the very next login. The token is signed over the password hash, so it
    // has to be read back after the update rather than assumed.
    const fresh = await users.findById(req.session.userId);
    if (fresh) trustDevice(res, fresh);

    delete req.session.pending2faSecret;
    res.json({ success: true, message: 'Two-factor enabled.', backupCodes });
  } catch (err) {
    console.error('[2FA enable]', err);
    res.status(500).json({ success: false, message: 'Server error.' });
  }
};

// POST /api/2fa/verify — used during login (with tempToken in session)
exports.verifyLogin = async (req, res) => {
  try {
    const { code } = req.body;
    const pendingId = req.session.pending2faUserId;
    if (!pendingId) return res.status(401).json({ success: false, message: 'No pending login.' });

    // A password alone must not buy an open-ended window on the second factor.
    const startedAt = Number(req.session.pending2faAt) || 0;
    if (!startedAt || Date.now() - startedAt > PENDING_TTL_MS) {
      delete req.session.pending2faUserId;
      delete req.session.pending2faAt;
      return res.status(401).json({ success: false,
        message: 'This sign-in has expired. Please log in again. · انتهت صلاحية هذا الدخول، سجّل الدخول من جديد.' });
    }

    if (lockedOut(pendingId)) {
      return res.status(429).json({ success: false,
        message: 'Too many incorrect codes. Please wait 15 minutes. · محاولات خاطئة كثيرة، انتظر 15 دقيقة.' });
    }

    if (!code) return res.status(400).json({ success: false, message: 'Code required.' });

    const user = await users.findById(pendingId);
    if (!user || !user.twoFactorEnabled) return res.status(401).json({ success: false, message: 'Invalid state.' });

    let valid = false;
    if (/^\d{6}$/.test(code)) {
      valid = speakeasy.totp.verify({
        secret: user.twoFactorSecret, encoding: 'base32', token: code, window: 1,
      });
    } else {
      // Try as a backup code
      const normalized = code.toUpperCase().replace(/\s/g, '');
      const remaining = (user.twoFactorBackupCodes || []).filter(c => c !== normalized);
      if (remaining.length < (user.twoFactorBackupCodes || []).length) {
        valid = true;
        await users.update(user.id, { twoFactorBackupCodes: remaining });
      }
    }

    if (!valid) {
      recordFailure(pendingId);
      return res.status(401).json({ success: false, message: 'Wrong code.' });
    }
    clearFailures(pendingId);

    // Remember THIS browser, so the next login from it is not challenged.
    // Bound to the device, never to the account — see utils/twoFactorTrust.
    trustDevice(res, user);

    // Promote the pending login into a real session
    await new Promise((resolve, reject) => req.session.regenerate(err => err ? reject(err) : resolve()));
    req.session.userId = user.id;
    req.session.userType = user.userType;

    const safe = publicUser(user);
    res.json({ success: true, message: 'Login successful.', user: safe });
  } catch (err) {
    console.error('[2FA verifyLogin]', err);
    res.status(500).json({ success: false, message: 'Server error.' });
  }
};

// POST /api/2fa/disable — requires current password and TOTP code
exports.disable = async (req, res) => {
  try {
    if (!req.session.userId) return res.status(401).json({ success: false, message: 'Not authenticated.' });
    const { password, code } = req.body;
    const bcrypt = require('bcryptjs');
    const user = await users.findById(req.session.userId);
    if (!user || !user.twoFactorEnabled) {
      return res.status(400).json({ success: false, message: '2FA not enabled.' });
    }

    if (!password || !(await bcrypt.compare(password, user.password))) {
      return res.status(401).json({ success: false, message: 'Wrong password.' });
    }

    if (!code || !speakeasy.totp.verify({ secret: user.twoFactorSecret, encoding: 'base32', token: code, window: 1 })) {
      return res.status(401).json({ success: false, message: 'Wrong code.' });
    }

    // No second factor any more — the trust cookie must not linger.
    clearTrust(res);
    await users.update(user.id, {
      twoFactorEnabled: false,
      twoFactorSecret: null,
      twoFactorBackupCodes: null,
    });
    res.json({ success: true, message: 'Two-factor disabled.' });
  } catch (err) {
    console.error('[2FA disable]', err);
    res.status(500).json({ success: false, message: 'Server error.' });
  }
};

// GET /api/2fa/status
exports.status = async (req, res) => {
  try {
    if (!req.session.userId) return res.status(401).json({ success: false });
    const user = await users.findById(req.session.userId);
    res.json({ success: true, enabled: !!user?.twoFactorEnabled });
  } catch (e) {
    console.error('[2fa:status]', e.message);
    res.status(500).json({ success: false, message: 'Failed to check 2FA status.' });
  }
};
