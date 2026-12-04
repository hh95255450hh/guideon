const bcrypt = require('bcryptjs');
const crypto = require('crypto');
const { v4: uuidv4 } = require('uuid');
const SupabaseDB = require('../models/SupabaseDB');
const emailService = require('../services/emailService');
const { filterOmanDestinations } = require('../utils/omanPlaces');

const users = new SupabaseDB('users');

// How many password-only logins are allowed between TOTP prompts.
// The admin asked to be prompted every 10th login rather than every time.
// The trusted window is per-device now (utils/twoFactorTrust), not a count
// of logins on the account.

function randomToken() {
  return crypto.randomBytes(32).toString('hex');
}

// Reset and verification tokens are stored as a SHA-256 hash; only the email
// carries the raw token. A leaked users table then gives no usable reset link.
const hashToken = t => crypto.createHash('sha256').update(String(t)).digest('hex');
// Lookup by hash only. No fallback to raw values: raw and hashed tokens look
// alike (64 hex chars), so a fallback would let a leaked hash work as a link.
// Links sent before this change expire within 1-24h; users can request anew.
async function findByToken(field, token) {
  if (!token || typeof token !== 'string') return null;
  return users.findByField(field, hashToken(token));
}

// Generate a short, URL-safe referral code unique per user (6 chars, uppercase).
function generateReferralCode() {
  return crypto.randomBytes(4).toString('base64url').toUpperCase().slice(0, 6);
}

// Strip every sensitive field before a user object is sent to a client (used
// by register/login/me/google/profile). Shared so no endpoint leaks tokens.
const { publicUser } = require('../utils/sanitizeUser');
const { deviceIsTrusted } = require('../utils/twoFactorTrust');

// A real bcrypt hash to compare against when an email isn't found, so login
// takes the same time whether or not the account exists (defeats timing-based
// account enumeration). Computed once at startup.
const DUMMY_HASH = bcrypt.hashSync('timing-equalizer-not-a-real-password', 10);

/**
 * Validates password strength.
 * Returns null if valid, or error message string if invalid.
 */
function validatePasswordStrength(password) {
  if (!password || typeof password !== 'string') return 'Password is required.';
  if (password.length < 8) return 'Password must be at least 8 characters.';
  if (password.length > 128) return 'Password is too long (max 128 chars).';
  // Require any TWO of: lowercase, uppercase, digit, symbol.
  // Less frustrating than mandating all four, but still rules out trivially weak passwords.
  const classes = [
    /[a-z]/.test(password),
    /[A-Z]/.test(password),
    /[0-9]/.test(password),
    /[^A-Za-z0-9]/.test(password),
  ].filter(Boolean).length;
  if (classes < 2) {
    return 'Password must include at least two of: lowercase, uppercase, number, symbol.';
  }
  // Reject common weak passwords
  const weak = ['password', '12345678', 'qwerty', 'admin123', 'password1', 'guideon', '11111111', '00000000', 'abcdefgh'];
  if (weak.includes(password.toLowerCase())) return 'Password is too common. Choose a stronger one.';
  return null;
}

exports.register = async (req, res) => {
  try {
    const { fullName, email, password, userType, phone, nationality, preferredLanguage,
            hasMinistryLicence, licenceNumber, languages, specialisations, destinations, pricePerDay, bio,
            companyName, companyRegNo, companyServices, companyDestinations, companyDescription,
            teamName, teamCategory, teamDescription, teamGovernorate, membersCount, foundedYear,
            ref } = req.body; // ref = referral code from ?ref=XXXX query param

    if (!fullName || !email || !password || !userType) {
      return res.status(400).json({ success: false, message: 'Please fill in all required fields.' });
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return res.status(400).json({ success: false, message: 'Invalid email address.' });
    }
    const pwdError = validatePasswordStrength(password);
    if (pwdError) {
      return res.status(400).json({ success: false, message: pwdError });
    }
    if (userType === 'company' && !companyName) {
      return res.status(400).json({ success: false, message: 'Company name is required.' });
    }
    if (userType === 'team' && !teamName) {
      return res.status(400).json({ success: false, message: 'Team name is required. — اسم الفريق مطلوب.' });
    }

    const existing = await users.findByField('email', email.toLowerCase());
    if (existing) {
      return res.status(409).json({ success: false, message: 'Email already registered. Please log in.' });
    }

    const hashed = await bcrypt.hash(password, 10);
    const prefix = userType === 'guide' ? 'guide' : userType === 'company' ? 'company' : userType === 'team' ? 'team' : userType === 'admin' ? 'admin' : 'tourist';
    const id = prefix + '-' + uuidv4().slice(0, 8);

    const verifyToken = randomToken();
    const verifyExpires = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();

    // Referral: resolve referrer before creating record (ignore invalid codes silently).
    let referredByUserId = null;
    if (ref && typeof ref === 'string') {
      const referrer = await users.findByField('referralCode', ref.toUpperCase().slice(0, 6));
      if (referrer && referrer.id !== id) referredByUserId = referrer.id;
    }
    // Generate a unique referral code for this new user (retry once on collision).
    let referralCode = generateReferralCode();
    const codeCollision = await users.findByField('referralCode', referralCode);
    if (codeCollision) referralCode = generateReferralCode();

    const base = {
      id, fullName, email: email.toLowerCase(), password: hashed,
      phone: phone || '', userType,
      createdAt: new Date().toISOString(), isSuspended: false,
      emailVerified: false,
      emailVerifyToken: hashToken(verifyToken),
      emailVerifyExpires: verifyExpires,
      referralCode,
      ...(referredByUserId && { referredBy: referredByUserId }),
    };

    let record;
    if (userType === 'tourist') {
      record = { ...base, nationality: nationality || '', preferredLanguage: preferredLanguage || 'English' };
    } else if (userType === 'guide') {
      const isLicensed = hasMinistryLicence === true || hasMinistryLicence === 'true';
      const langArr = Array.isArray(languages) ? languages : (languages ? languages.split(',').map(s => s.trim()) : []);
      const specArr = Array.isArray(specialisations) ? specialisations : (specialisations ? specialisations.split(',').map(s => s.trim()) : []);
      const destRaw = Array.isArray(destinations) ? destinations : (destinations ? destinations.split(',').map(s => s.trim()) : []);
      const destArr = filterOmanDestinations(destRaw);
      record = {
        ...base,
        isMinistryLicensed: isLicensed,
        licenceNumber: isLicensed ? (licenceNumber || '') : '',
        languages: langArr, specialisations: specArr, destinations: destArr,
        rating: 0, totalReviews: 0,
        pricePerDay: parseFloat(pricePerDay) || 0,
        bio: bio || '', isVerified: false, availability: [], photo: '',
      };
    } else if (userType === 'company') {
      const svcArr  = Array.isArray(companyServices)     ? companyServices     : (companyServices     ? companyServices.split(',').map(s => s.trim())     : []);
      const destArr = filterOmanDestinations(Array.isArray(companyDestinations) ? companyDestinations : (companyDestinations ? companyDestinations.split(',').map(s => s.trim()) : []));
      record = {
        ...base,
        companyName: companyName || '',
        companyRegNo: companyRegNo || '',
        companyServices: svcArr,
        companyDestinations: destArr,
        companyDescription: companyDescription || '',
        isVerified: false, photo: '',
      };
    } else if (userType === 'team') {
      record = {
        ...base,
        teamName: teamName || '',
        teamCategory: teamCategory || 'other',
        teamDescription: teamDescription || '',
        teamGovernorate: teamGovernorate || '',
        membersCount: parseInt(membersCount) || null,
        foundedYear: parseInt(foundedYear) || null,
        teamSocials: {},
        isVerified: false, photo: '',
      };
    } else {
      record = base;
    }

    // Defensive: if the schema is behind the app code (a column the app sends
    // doesn't exist yet), strip the offending column and retry — repeatedly —
    // until the insert succeeds or a non-column error surfaces. This prevents
    // signup from getting permanently blocked when multiple migrations are
    // outstanding (rather than failing on the first missing column).
    const droppedCols = [];
    let attempts = 0;
    while (true) {
      try {
        await users.insert(record);
        break;
      } catch (insertErr) {
        attempts++;
        const m = String(insertErr?.message || '').match(/Could not find the '([^']+)' column|column "([^"]+)" of relation/);
        const col = m && (m[1] || m[2]);
        if (col && record[col] !== undefined && attempts < 15) {
          console.warn('[register] Stripping missing column "' + col + '" and retrying');
          droppedCols.push(col);
          delete record[col];
          continue;
        }
        throw insertErr;
      }
    }
    if (droppedCols.length) {
      console.warn('[register] Signup succeeded after dropping columns:', droppedCols.join(', '));
    }
    req.session.userId = record.id;
    req.session.userType = record.userType;

    // Send email verification link
    emailService.sendEmailVerification({
      email: record.email,
      name: record.fullName,
      token: verifyToken,
    }).catch(() => {});

    // Send welcome email (fire-and-forget)
    if (userType === 'tourist') {
      emailService.sendTouristWelcome({ email: record.email, name: record.fullName }).catch(() => {});
    } else if (userType === 'guide') {
      emailService.sendGuideWelcome({ email: record.email, name: record.fullName }).catch(() => {});
      emailService.sendAdminNewGuide({
        guideName: record.fullName, guideEmail: record.email,
        licenceNumber: record.licenceNumber,
        isMinistryLicensed: record.isMinistryLicensed,
        destinations: record.destinations, languages: record.languages,
      }).catch(() => {});
    } else if (userType === 'company') {
      emailService.sendCompanyWelcome({ email: record.email, name: record.fullName, companyName: record.companyName }).catch(() => {});
      emailService.sendAdminNewCompany({ companyName: record.companyName, email: record.email, companyRegNo: record.companyRegNo }).catch(() => {});
    } else if (userType === 'team') {
      emailService.notifyAdmins(`[Guideon] 🎪 New event team: ${record.teamName}`, emailService.notificationEmail({
        icon: '🎪',
        title:   `New event team registered: "${record.teamName}"`,
        titleAr: `فريق فعاليّات جديد: "${record.teamName}"`,
        body:    `Category: ${record.teamCategory} · ${record.teamGovernorate || '—'} · ${record.email}`,
        bodyAr:  `التصنيف: ${record.teamCategory} · ${record.teamGovernorate || '—'} · ${record.email}`,
        link: '/admin.html',
      })).catch(() => {});
    }

    const safe = publicUser(record);
    res.status(201).json({ success: true, message: 'Account created successfully.', user: safe });
  } catch (err) {
    console.error('[register] FAILED:', err?.message || err, err?.code || '');
    // Surface specific actionable errors to the user; keep generic 500 for unknown failures.
    const msg = String(err?.message || '').toLowerCase();
    if (msg.includes('duplicate') || msg.includes('unique')) {
      return res.status(409).json({ success: false, message: 'Email already registered. Please log in.' });
    }
    if (msg.includes('column')) {
      console.error('[register] schema mismatch — run migration 012:', msg);
      return res.status(500).json({ success: false, message: 'Something went wrong creating your account. Please try again or contact support. — تعذّر إنشاء الحساب، حاول مجدداً أو تواصل مع الدعم.' });
    }
    res.status(500).json({ success: false, message: 'Server error. Please try again or contact support via WhatsApp.' });
  }
};

exports.login = async (req, res) => {
  try {
    const { email, password } = req.body;
    if (!email || !password) {
      return res.status(400).json({ success: false, message: 'Email and password are required.' });
    }

    const user = await users.findByField('email', email.toLowerCase());
    if (!user) {
      // Spend the same time as a real bcrypt check so attackers can't tell
      // registered emails from unregistered ones by response timing.
      await bcrypt.compare(password, DUMMY_HASH);
      return res.status(401).json({ success: false, message: 'Invalid email or password.' });
    }
    if (user.isSuspended) {
      return res.status(403).json({ success: false, message: 'Your account has been suspended. Please contact support.' });
    }

    const match = await bcrypt.compare(password, user.password);
    if (!match) {
      return res.status(401).json({ success: false, message: 'Invalid email or password.' });
    }

    // If 2FA is enabled, require the code unless THIS browser has passed one
    // recently. The trusted window used to be a counter on the user row, which
    // meant anyone holding the password could sign in without a code for the
    // next ten logins, from any device anywhere — two-factor in name only.
    // It is now bound to the device (see utils/twoFactorTrust).
    if (user.twoFactorEnabled) {
      if (!deviceIsTrusted(req, user)) {
        // Don't create the session yet — require the authenticator code first.
        await new Promise((resolve, reject) => {
          req.session.regenerate(err => err ? reject(err) : resolve());
        });
        req.session.pending2faUserId = user.id;
        // Bounds the half-authenticated window — see PENDING_TTL_MS in
        // twoFactorController. Without it the password alone kept this
        // session alive for its full seven days.
        req.session.pending2faAt = Date.now();
        return res.json({
          success: true,
          requires2FA: true,
          message: 'Enter your authenticator code.',
        });
      }

      // This browser has passed a code within the trust window — let it in.
    }

    // Regenerate session ID on login to prevent session fixation attacks
    await new Promise((resolve, reject) => {
      req.session.regenerate(err => err ? reject(err) : resolve());
    });
    req.session.userId = user.id;
    req.session.userType = user.userType;

    const safe = publicUser(user);
    res.json({ success: true, message: 'Login successful.', user: safe });
  } catch (err) {
    console.error(err);
    res.status(500).json({ success: false, message: 'Server error. Please try again.' });
  }
};

exports.logout = (req, res) => {
  req.session.destroy(() => {
    res.json({ success: true, message: 'Logged out.' });
  });
};

// DELETE /api/auth/account — a user permanently deletes THEIR OWN account and
// associated data (Google Play / App Store account-deletion requirement).
// Requires the current password (for password accounts) as a safety confirm.
// Google-only accounts (no password) can confirm by typing DELETE.
exports.deleteOwnAccount = async (req, res) => {
  try {
    const userId = req.session.userId;
    if (!userId) return res.status(401).json({ success: false, message: 'Not logged in.' });

    const user = await users.findById(userId);
    if (!user) return res.status(404).json({ success: false, message: 'Account not found.' });
    // Admin/staff accounts are managed by the team — not self-deletable here.
    if (user.userType === 'admin' || user.userType === 'staff') {
      return res.status(403).json({ success: false, message: 'Staff accounts are managed by the admin team.' });
    }

    const { password, confirm } = req.body || {};
    if (user.password) {
      // Password account — require the correct current password.
      const ok = password && await bcrypt.compare(password, user.password);
      if (!ok) return res.status(400).json({ success: false, message: 'كلمة المرور غير صحيحة · Incorrect password.' });
    } else {
      // Google-only account (no password) — require typing DELETE to confirm.
      if (String(confirm || '').trim().toUpperCase() !== 'DELETE') {
        return res.status(400).json({ success: false, message: 'اكتب DELETE للتأكيد · Type DELETE to confirm.' });
      }
    }

    // Best-effort cleanup of related data so nothing is left orphaned.
    try {
      const bookings = new SupabaseDB('bookings');
      const reviews  = new SupabaseDB('reviews', 'reviewId');
      const messages = new SupabaseDB('messages');
      if (user.userType === 'guide' || user.userType === 'company') {
        const packages = new SupabaseDB('packages');
        const pkgs = await packages.findAllByField('providerId', userId).catch(() => []);
        for (const p of (pkgs || [])) await packages.delete(p.id).catch(() => {});
      }
      const myBookings = await bookings.findAllWhere({ touristId: userId }).catch(() => []);
      const asGuide    = await bookings.findAllWhere({ guideId: userId }).catch(() => []);
      for (const b of [...(myBookings || []), ...(asGuide || [])]) await bookings.delete(b.id).catch(() => {});
      const myReviews  = await reviews.findAllByField('touristId', userId).catch(() => []);
      const onMe       = await reviews.findAllByField('guideId', userId).catch(() => []);
      for (const r of [...(myReviews || []), ...(onMe || [])]) await reviews.delete(r.reviewId).catch(() => {});
      const sent = await messages.findAllByField('fromId', userId).catch(() => []);
      const recv = await messages.findAllByField('toId', userId).catch(() => []);
      for (const m of [...(sent || []), ...(recv || [])]) await messages.delete(m.id).catch(() => {});
    } catch (_) { /* best-effort */ }

    await users.delete(userId);
    req.session.destroy(() => {
      res.json({ success: true, message: 'تم حذف حسابك نهائياً · Your account has been permanently deleted.' });
    });
  } catch (err) {
    console.error('[deleteOwnAccount]', err.message);
    res.status(500).json({ success: false, message: 'تعذّر حذف الحساب. حاول لاحقاً · Could not delete the account.' });
  }
};

// ── Sign in with Google (tourists) ────────────────────────────────────────────
// The frontend uses Google Identity Services to obtain an ID token (credential)
// and posts it here. We verify it against our GOOGLE_CLIENT_ID, then log the
// user in — creating a tourist account on first sign-in. No password needed.
let _googleClient = null;
function getGoogleClient() {
  if (!process.env.GOOGLE_CLIENT_ID) return null;
  if (!_googleClient) {
    const { OAuth2Client } = require('google-auth-library');
    _googleClient = new OAuth2Client(process.env.GOOGLE_CLIENT_ID);
  }
  return _googleClient;
}

// Shared helper: verify Google credential and upsert user
async function _resolveGoogleUser(credential) {
  const ticket = await getGoogleClient().verifyIdToken({
    idToken: credential,
    audience: process.env.GOOGLE_CLIENT_ID,
  });
  const payload = ticket.getPayload();

  const email = (payload.email || '').toLowerCase();
  if (!email || !payload.email_verified) throw Object.assign(new Error('A verified Google email is required.'), { status: 400 });
  const fullName = payload.name || email.split('@')[0];
  const picture  = payload.picture || '';

  let user = await users.findByField('email', email);
  if (user) {
    if (user.isSuspended) throw Object.assign(new Error('This account has been suspended.'), { status: 403 });
    const patch = {};
    if (!user.googleId) patch.googleId = payload.sub;
    if (!user.emailVerified) patch.emailVerified = true;
    if (!user.photo && picture) patch.photo = picture;
    if (Object.keys(patch).length) { try { await users.update(user.id, patch); } catch (_) {} user = { ...user, ...patch }; }
  } else {
    const randomPwd = await bcrypt.hash(crypto.randomBytes(24).toString('hex'), 10);
    const record = {
      id: 'tourist-' + uuidv4().slice(0, 8),
      fullName, email, password: randomPwd,
      phone: '', userType: 'tourist',
      nationality: '', preferredLanguage: 'English',
      createdAt: new Date().toISOString(), isSuspended: false,
      emailVerified: true,
      googleId: payload.sub,
      photo: picture,
    };
    try {
      await users.insert(record);
    } catch (insertErr) {
      const m = String(insertErr?.message || '').match(/Could not find the '([^']+)' column/);
      if (m) { delete record[m[1]]; await users.insert(record); }
      else throw insertErr;
    }
    user = record;
    emailService.sendTouristWelcome({ email, name: fullName }).catch(() => {});
  }
  return user;
}

async function _saveGoogleSession(req, user) {
  await new Promise((resolve, reject) => {
    req.session.regenerate(err => err ? reject(err) : resolve());
  });
  req.session.userId   = user.id;
  req.session.userType = user.userType;
  await new Promise((resolve, reject) => {
    req.session.save(err => err ? reject(err) : resolve());
  });
}

const GOOGLE_DASH_MAP = {
  tourist: '/tourist-dashboard.html',
  guide:   '/guide-dashboard.html',
  admin:   '/admin.html',
  staff:   '/admin.html',
  company: '/company-dashboard.html',
};

// JSON API (kept for backwards compat / non-redirect browsers)
exports.googleAuth = async (req, res) => {
  try {
    if (!process.env.GOOGLE_CLIENT_ID)
      return res.status(503).json({ success: false, message: 'Google sign-in is not configured.' });
    const { credential } = req.body;
    if (!credential) return res.status(400).json({ success: false, message: 'Missing Google credential.' });

    let user;
    try {
      user = await _resolveGoogleUser(credential);
    } catch (e) {
      return res.status(e.status || 401).json({ success: false, message: e.message || 'Invalid Google sign-in. Please try again.' });
    }

    await _saveGoogleSession(req, user);

    const safe = publicUser(user);
    res.json({ success: true, message: 'Signed in with Google.', user: safe });
  } catch (err) {
    console.error('[googleAuth]', err.message);
    res.status(500).json({ success: false, message: 'Server error during Google sign-in.' });
  }
};

// Redirect-mode handler: Google POSTs credential here, we redirect to dashboard
exports.googleRedirect = async (req, res) => {
  try {
    if (!process.env.GOOGLE_CLIENT_ID)
      return res.redirect('/login.html?g_error=not_configured');

    const credential = req.body.credential;
    if (!credential) return res.redirect('/login.html?g_error=no_credential');

    let user;
    try {
      user = await _resolveGoogleUser(credential);
    } catch (e) {
      const code = e.status === 403 ? 'suspended' : 'invalid_token';
      return res.redirect(`/login.html?g_error=${code}`);
    }

    await _saveGoogleSession(req, user);
    res.redirect(GOOGLE_DASH_MAP[user.userType] || '/');
  } catch (err) {
    console.error('[googleRedirect]', err.message);
    res.redirect('/login.html?g_error=server_error');
  }
};

exports.updateProfile = async (req, res) => {
  try {
    if (!req.session.userId) return res.status(401).json({ success: false, message: 'Not authenticated.' });
    const {
      fullName, phone, nationality, preferredLanguage,
      companyName, companyRegNo, companyServices, companyDestinations, companyDescription, packages, videoUrl, videoFileUrl,
      maxConcurrentTours,
    } = req.body;
    const changes = {};
    // The bounding helpers are declared below for the company fields; these
    // four were left unbounded, which is the same oversized-row problem one
    // scroll further up the same function.
    const cap = (v, max) => String(v == null ? '' : v).slice(0, max);
    if (fullName)                 changes.fullName = cap(fullName, 120);
    if (phone !== undefined)      changes.phone = cap(phone, 40);
    if (nationality)              changes.nationality = cap(nationality, 80);
    if (preferredLanguage)        changes.preferredLanguage = cap(preferredLanguage, 40);
    // Company-specific fields
    // These went into the database exactly as sent, and the admin panel used to
    // render several of them as raw HTML — a provider could store a script in
    // its own profile and have it run in a super-admin's session. The panel now
    // escapes on output, which is the real fix; this bounds what gets stored so
    // a future unescaped sink is not instantly exploitable, and keeps one
    // oversized field from bloating every row.
    const text  = (v, max) => (v == null ? '' : String(v).slice(0, max));
    const list  = (v, max, each) => (Array.isArray(v) ? v : String(v ?? '').split(','))
      .map(x => String(x ?? '').trim().slice(0, each))
      .filter(Boolean)
      .slice(0, max);

    if (companyName !== undefined)        changes.companyName = text(companyName, 160);
    if (companyRegNo !== undefined)       changes.companyRegNo = text(companyRegNo, 60);
    if (companyServices !== undefined)    changes.companyServices = list(companyServices, 30, 80);
    if (companyDestinations !== undefined)changes.companyDestinations = list(companyDestinations, 40, 80);
    if (companyDescription !== undefined) changes.companyDescription = text(companyDescription, 4000);
    if (packages !== undefined)           changes.packages = packages;
    // videoFileUrl was scheme-checked below and videoUrl was not, though both
    // end up in the markup of a public profile.
    if (videoUrl !== undefined)           changes.videoUrl =
      (typeof videoUrl === 'string' && /^https?:\/\//i.test(videoUrl)) ? videoUrl.slice(0, 600) : '';
    if (videoFileUrl !== undefined)       changes.videoFileUrl = (typeof videoFileUrl === 'string' && /^https?:\/\//.test(videoFileUrl)) ? videoFileUrl : '';
    // Company concurrency capacity: how many tours it can run simultaneously
    // (it has multiple guides). Empty/0 = unlimited; otherwise min 1.
    if (maxConcurrentTours !== undefined) {
      const n = parseInt(maxConcurrentTours);
      changes.maxConcurrentTours = (Number.isFinite(n) && n > 0) ? n : null;
    }

    // Resilient update: drop any field the DB doesn't have a column for and
    // retry, so an outstanding migration on one new field (e.g. `packages`)
    // doesn't take the whole profile-save offline.
    let updated;
    const droppedCols = [];
    let attempts = 0;
    while (true) {
      try {
        updated = await users.update(req.session.userId, changes);
        break;
      } catch (e) {
        attempts++;
        const m = String(e?.message || '').match(/Could not find the '([^']+)' column|column "([^"]+)" of relation/);
        const col = m && (m[1] || m[2]);
        if (col && changes[col] !== undefined && attempts < 15) {
          console.warn('[updateProfile] Stripping missing column "' + col + '" and retrying');
          droppedCols.push(col);
          delete changes[col];
          continue;
        }
        throw e;
      }
    }
    if (!updated) return res.status(404).json({ success: false, message: 'User not found.' });
    const safe = publicUser(updated);
    if (droppedCols.length) {
      // Admin-actionable detail goes to the logs, not the user's screen.
      console.warn('[updateProfile] columns not yet in DB (run migration 034):', droppedCols.join(', '));
    }
    res.json({ success: true, message: 'Profile updated. — تم تحديث الملف.', user: safe });
  } catch (err) {
    console.error('[updateProfile]', err.message);
    res.status(500).json({ success: false, message: "Couldn't save your changes. Please try again. — تعذّر حفظ التعديلات، حاول مجدداً." });
  }
};

exports.changePassword = async (req, res) => {
  try {
    if (!req.session.userId) return res.status(401).json({ success: false, message: 'Not authenticated.' });
    const { currentPassword, newPassword } = req.body;
    if (!currentPassword) {
      return res.status(400).json({ success: false, message: 'Current password required.' });
    }
    const pwdError = validatePasswordStrength(newPassword);
    if (pwdError) {
      return res.status(400).json({ success: false, message: pwdError });
    }
    const user = await users.findById(req.session.userId);
    if (!user) return res.status(404).json({ success: false, message: 'User not found.' });
    const match = await bcrypt.compare(currentPassword, user.password);
    if (!match) return res.status(401).json({ success: false, message: 'Current password is incorrect.' });
    const hashed = await bcrypt.hash(newPassword, 10);
    await users.update(req.session.userId, { password: hashed });
    res.json({ success: true, message: 'Password changed successfully.' });
  } catch (err) {
    console.error(err);
    res.status(500).json({ success: false, message: 'Server error. Please try again.' });
  }
};

const { uploadBuffer, deleteByUrl } = require('../services/storageService');

exports.uploadPhoto = async (req, res) => {
  try {
    if (!req.session.userId) return res.status(401).json({ success: false, message: 'Not authenticated.' });
    if (!req.file) return res.status(400).json({ success: false, message: 'No file uploaded.' });

    const user = await users.findById(req.session.userId);
    if (user?.photo) deleteByUrl(user.photo).catch(() => {});

    const { url } = await uploadBuffer({
      buffer: req.file.buffer,
      originalName: req.file.originalname,
      folder: `avatars/${req.session.userId}`,
      contentType: req.file.mimetype,
    });
    await users.update(req.session.userId, { photo: url });
    res.json({ success: true, photo: url });
  } catch (err) {
    console.error(err);
    res.status(500).json({ success: false, message: 'Upload failed. Please try again.' });
  }
};

exports.me = async (req, res) => {
  try {
    if (!req.session.userId) {
      return res.status(401).json({ success: false, message: 'Not authenticated.' });
    }
    const user = await users.findById(req.session.userId);
    if (!user) return res.status(401).json({ success: false, message: 'User not found.' });
    const safe = publicUser(user);
    // Flag (not the hash) so the client knows whether to ask for a password
    // vs a typed confirmation on the account-deletion page. publicUser strips
    // the password itself, so this is safe to expose.
    safe.hasPassword = !!user.password;
    res.json({ success: true, user: safe });
  } catch (e) {
    console.error('[auth:me]', e.message);
    res.status(500).json({ success: false, message: 'Failed to load user.' });
  }
};

exports.saveFcmToken = async (req, res) => {
  try {
    if (!req.session.userId) return res.status(401).json({ success: false });
    const { token } = req.body;
    if (!token) return res.status(400).json({ success: false, message: 'Token required.' });
    await users.update(req.session.userId, { fcm_token: token });
    res.json({ success: true });
  } catch (err) {
    console.error(err);
    res.status(500).json({ success: false, message: 'Server error. Please try again.' });
  }
};

// POST /api/auth/forgot-password
exports.forgotPassword = async (req, res) => {
  try {
    const { email } = req.body;
    if (!email) return res.status(400).json({ success: false, message: 'Email is required.' });

    const normalized = String(email).trim().toLowerCase();
    const user = await users.findByField('email', normalized);

    // Always return success to avoid email enumeration — but log server-side
    // so we can diagnose "no email arrived" reports from the server logs.
    if (!user) {
      console.warn(`[forgot-password] No account found for "${normalized}" — no email sent.`);
      return res.json({ success: true, message: 'If that email is registered, you will receive a reset link shortly.' });
    }

    const token = randomToken();
    const expires = new Date(Date.now() + 60 * 60 * 1000).toISOString();
    await users.update(user.id, {
      resetPasswordToken: hashToken(token),
      resetPasswordExpires: expires,
    });

    // Await the send so failures are logged (the email service logs Sent/Failed).
    try {
      await emailService.sendPasswordReset({
        email: user.email,
        name: user.fullName || 'there',
        token,
      });
      console.log(`[forgot-password] Reset email dispatched to ${user.email}`);
    } catch (mailErr) {
      console.error(`[forgot-password] Failed to send reset email to ${user.email}:`, mailErr.message);
    }

    res.json({ success: true, message: 'If that email is registered, you will receive a reset link shortly.' });
  } catch (err) {
    console.error('[forgot-password]', err);
    res.status(500).json({ success: false, message: 'Server error. Please try again.' });
  }
};

// POST /api/auth/reset-password
exports.resetPassword = async (req, res) => {
  try {
    const { token, newPassword } = req.body;
    if (!token) {
      return res.status(400).json({ success: false, message: 'Reset token required.' });
    }
    const pwdError = validatePasswordStrength(newPassword);
    if (pwdError) {
      return res.status(400).json({ success: false, message: pwdError });
    }

    const user = await findByToken('resetPasswordToken', token);
    if (!user) {
      return res.status(400).json({ success: false, message: 'Invalid or expired reset link. Please request a new one.' });
    }
    if (!user.resetPasswordExpires || new Date(user.resetPasswordExpires) < new Date()) {
      return res.status(400).json({ success: false, message: 'Reset link has expired. Please request a new one.' });
    }

    const hashed = await bcrypt.hash(newPassword, 10);
    await users.update(user.id, {
      password: hashed,
      resetPasswordToken: null,
      resetPasswordExpires: null,
    });

    res.json({ success: true, message: 'Password reset successfully. You can now log in with your new password.' });
  } catch (err) {
    console.error(err);
    res.status(500).json({ success: false, message: 'Server error. Please try again.' });
  }
};

// GET /api/auth/verify-email/:token
exports.verifyEmail = async (req, res) => {
  try {
    const { token } = req.params;
    const user = await findByToken('emailVerifyToken', token);

    if (!user) {
      return res.status(400).send('<h2>Invalid verification link</h2><p>This link is invalid or has already been used.</p>');
    }
    if (user.emailVerifyExpires && new Date(user.emailVerifyExpires) < new Date()) {
      return res.status(400).send('<h2>Verification link expired</h2><p>Please request a new verification email.</p>');
    }

    await users.update(user.id, {
      emailVerified: true,
      emailVerifyToken: null,
      emailVerifyExpires: null,
    });

    res.send(`
      <!DOCTYPE html><html><head><meta charset="UTF-8"><title>Email Verified</title></head>
      <body style="font-family:sans-serif;text-align:center;padding:60px 20px;background:#f0f4f3">
        <h1 style="color:#0f7b6c">✓ Email Verified!</h1>
        <p>Your email has been verified. You can now use all features of Guideon.</p>
        <a href="/login.html" style="display:inline-block;margin-top:20px;background:#0f7b6c;color:#fff;padding:12px 28px;border-radius:8px;text-decoration:none">Continue to Login</a>
      </body></html>
    `);
  } catch (err) {
    console.error(err);
    res.status(500).send('<h2>Server error</h2><p>Please try again later.</p>');
  }
};

// POST /api/auth/resend-verification
exports.resendVerification = async (req, res) => {
  try {
    const { email } = req.body;
    if (!email) return res.status(400).json({ success: false, message: 'Email is required.' });

    const user = await users.findByField('email', email.toLowerCase());
    if (!user) {
      return res.json({ success: true, message: 'If that email is registered, a verification link has been sent.' });
    }
    if (user.emailVerified) {
      return res.json({ success: true, message: 'Email is already verified.' });
    }

    const token = randomToken();
    const expires = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
    await users.update(user.id, {
      emailVerifyToken: hashToken(token),
      emailVerifyExpires: expires,
    });

    emailService.sendEmailVerification({
      email: user.email,
      name: user.fullName,
      token,
    }).catch(() => {});

    res.json({ success: true, message: 'Verification email sent.' });
  } catch (err) {
    console.error(err);
    res.status(500).json({ success: false, message: 'Server error. Please try again.' });
  }
};
