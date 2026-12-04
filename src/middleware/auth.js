const SupabaseDB = require('../models/SupabaseDB');
const users = new SupabaseDB('users');

// Lightweight req.user loader — call early to make req.user available across handlers.
// Doesn't enforce auth, just hydrates if logged in.
exports.loadUser = async (req, res, next) => {
  if (!req.session?.userId) return next();
  if (req.user) return next();
  try {
    const u = await users.findById(req.session.userId);
    if (u) {
      const { password, resetPasswordToken, emailVerifyToken, ...safe } = u;
      req.user = safe;
    }
  } catch (e) { /* ignore — handlers will fall back to session */ }
  next();
};

// ── Suspension takes effect now, not at the next login ──────────────────────
// Suspension used to be checked in ONE place: the login handler. Sessions last
// seven days, so an account suspended mid-session kept full write access —
// messaging tourists, accepting bookings, publishing tours — for up to a week.
// Hiding a suspended provider from the listings (which the public paths now do)
// does nothing about what they can still DO.
//
// So every authenticated request checks it. The lookup is cached per user for a
// minute, which keeps it to roughly one read per user per minute, and a lookup
// that FAILS allows the request: a database blip must not lock every user out
// of the platform. Worst case suspension lags by the cache TTL.
const SUSPEND_TTL_MS = 60 * 1000;
const suspendCache = new Map();
exports._suspendCache = suspendCache;

async function isSuspended(userId) {
  const hit = suspendCache.get(userId);
  if (hit && Date.now() - hit.at < SUSPEND_TTL_MS) return hit.suspended;
  let suspended = false;
  try {
    const u = await users.findById(userId);
    // A missing record is not a suspension — the account may simply be gone,
    // which the handlers already deal with.
    suspended = !!(u && u.isSuspended);
  } catch (e) {
    return false;                       // fail open, see above
  }
  if (suspendCache.size > 5000) suspendCache.clear();
  suspendCache.set(userId, { suspended, at: Date.now() });
  return suspended;
}
exports.forgetSuspension = (userId) => suspendCache.delete(userId);

const SUSPENDED_BODY = {
  success: false,
  code: 'ACCOUNT_SUSPENDED',
  message: 'This account has been suspended. Please contact admin@guideon.om. · تم إيقاف هذا الحساب، تواصل مع admin@guideon.om',
};

// Builds a guard: logged in, then (optionally) one of these user types, then
// not suspended.
function gate(types, denial) {
  return async (req, res, next) => {
    if (!req.session.userId) {
      return res.status(401).json({ success: false, message: 'Please log in to continue.' });
    }
    if (types && !types.includes(req.session.userType)) {
      return res.status(403).json({ success: false, message: denial });
    }
    if (await isSuspended(req.session.userId)) {
      // Drop the session too, so the browser stops acting signed in.
      try { req.session.destroy(() => {}); } catch { /* ignore */ }
      return res.status(403).json(SUSPENDED_BODY);
    }
    next();
  };
}

exports.requireLogin = gate(null);

exports.requireGuide = gate(['guide'], 'Guide access required.');

// A "provider" is anyone who can receive bookings and sell tours:
// solo guides AND tour companies. Use this for booking-management
// routes so companies aren't locked out the way requireGuide does.
exports.requireProvider = gate(['guide', 'company'], 'Guide or company access required.');

// Event teams — a separate provider vertical that runs events/activities.
exports.requireTeam = gate(['team'], 'Team access required.');

exports.requireTourist = gate(['tourist'], 'Tourist access required.');

exports.requireAdmin = gate(['admin', 'staff'], 'Admin or staff access required.');

// Strict: only super admin (userType=admin) — used for managing staff
exports.requireSuperAdmin = gate(['admin'], 'Super admin access required.');

/**
 * Enforces email verification for sensitive actions (bookings, payments, etc.).
 * Admins are exempted (we control admin accounts directly).
 * Pre-existing accounts without emailVerified flag are also exempted (grandfathered).
 */
exports.requireVerifiedEmail = async (req, res, next) => {
  if (!req.session.userId) {
    return res.status(401).json({ success: false, message: 'Please log in to continue.' });
  }
  if (req.session.userType === 'admin') return next();
  try {
    const u = req.user || await users.findById(req.session.userId);
    if (!u) return res.status(401).json({ success: false, message: 'User not found.' });
    // Grandfather older accounts that don't have the field at all (undefined)
    if (u.emailVerified === false) {
      return res.status(403).json({
        success: false,
        code: 'EMAIL_NOT_VERIFIED',
        message: 'Please verify your email before continuing. Check your inbox for the verification link.',
      });
    }
    next();
  } catch (e) {
    next(e);
  }
};
