/**
 * "Trust this device" for two-factor login.
 *
 * What this replaces: the trusted window used to be a counter on the user row
 * (loginsSince2FA). Entering a code reset it to 0, and the next ten logins
 * skipped the second factor — from ANY device, ANY network. So anyone holding
 * the password alone could sign in without a code nine times out of ten, and
 * their logins consumed the counter, so the real owner saw nothing unusual
 * beyond being asked for a code slightly sooner. Two-factor was, in practice,
 * one factor most of the time.
 *
 * The window belongs to a device, not to the account. It rides in a signed,
 * httpOnly cookie, so a login from a browser that has never passed a code is
 * always challenged — which is the whole point of the second factor.
 *
 * The signature covers the end of the password hash, so changing the password
 * revokes every trusted device at once without storing a list of them.
 * Nothing is persisted server-side, so this needs no migration.
 */
const crypto = require('crypto');

const COOKIE = 'gd_2fa_trust';
const DAYS = parseInt(process.env.TWOFA_TRUST_DAYS, 10) || 30;
const MAX_AGE_MS = DAYS * 24 * 60 * 60 * 1000;
const SECRET = () => process.env.SESSION_SECRET || '';

/** One cookie out of the request header; we do not load cookie-parser. */
function readCookie(req, name) {
  const raw = (req && req.headers && req.headers.cookie) || '';
  for (const part of raw.split(';')) {
    const eq = part.indexOf('=');
    if (eq < 0) continue;
    if (part.slice(0, eq).trim() !== name) continue;
    try { return decodeURIComponent(part.slice(eq + 1).trim()); } catch { return null; }
  }
  return null;
}

function sign(userId, issuedAt, passwordHash) {
  // The tail of the hash is enough to bind the token to the current password
  // without putting a credential anywhere near the cookie.
  const bound = `${userId}|${issuedAt}|${String(passwordHash || '').slice(-16)}`;
  return crypto.createHmac('sha256', SECRET()).update(bound).digest('base64url').slice(0, 43);
}

/** Mark this browser as having passed a code. Call it right after verifying one. */
function trustDevice(res, user) {
  if (!SECRET()) return;
  const at = Date.now();
  res.cookie(COOKIE, `${at}.${sign(user.id, at, user.password)}`, {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'lax',
    maxAge: MAX_AGE_MS,
    path: '/',
  });
}

/** Has THIS browser passed a code for THIS user, recently enough? */
function deviceIsTrusted(req, user) {
  if (!SECRET() || !user) return false;
  const raw = readCookie(req, COOKIE);
  if (!raw || raw.indexOf('.') < 0) return false;
  const [at, mac] = raw.split('.');
  const issued = Number(at);
  if (!Number.isFinite(issued)) return false;
  // Reject a future timestamp too: without this, a clock-skewed or crafted
  // value could sit outside the expiry check forever.
  const age = Date.now() - issued;
  if (age < 0 || age > MAX_AGE_MS) return false;
  const expected = sign(user.id, at, user.password);
  const a = Buffer.from(mac || '', 'utf8');
  const b = Buffer.from(expected, 'utf8');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

/** Used on logout-everywhere and when 2FA is switched off. */
function clearTrust(res) {
  res.clearCookie(COOKIE, { path: '/' });
}

module.exports = { trustDevice, deviceIsTrusted, clearTrust, COOKIE, DAYS };
