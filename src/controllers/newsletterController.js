const { v4: uuidv4 } = require('uuid');
const SupabaseDB = require('../models/SupabaseDB');
const emailService = require('../services/emailService');

const subs = new SupabaseDB('newsletter_subscribers');

// POST /api/newsletter/subscribe
exports.subscribe = async (req, res) => {
  try {
    const { email, name, language, source } = req.body;
    // The pattern alone passes an address of any length: it has no bound, and
    // this is a public endpoint whose rows become email recipients.
    if (typeof email !== 'string' || email.length > 254 ||
        !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return res.status(400).json({ success: false, message: 'A valid email is required. — يلزم بريد إلكتروني صحيح.' });
    }
    const normalized = email.toLowerCase();
    const existing = await subs.findByField('email', normalized);
    if (existing) {
      if (!existing.isActive) {
        await subs.update(existing.id, { isActive: true });
      }
      return res.json({ success: true, message: 'You are already subscribed. Welcome back!' });
    }

    const record = {
      id: 'sub-' + uuidv4().slice(0, 10),
      email: normalized,
      // The name is rendered in the newsletter emails we send, and all three
      // were stored exactly as sent — including a non-string.
      name: typeof name === 'string' ? name.trim().slice(0, 120) : '',
      language: /^[a-z]{2}$/i.test(String(language || '')) ? String(language).toLowerCase() : 'en',
      source: typeof source === 'string' ? source.trim().slice(0, 60) : 'website',
      isActive: true,
      createdAt: new Date().toISOString(),
    };
    try {
      await subs.insert(record);
    } catch (insErr) {
      // Never show a visitor a scary 500 for a newsletter sign-up. Log it
      // for ops and respond gracefully — worst case is a missed subscription.
      console.error('[newsletter:insert]', insErr.message);
      return res.json({ success: true, message: 'Thanks! We\'ll be in touch.' });
    }

    // Welcome email
    if (emailService.send) {
      emailService.send(
        normalized,
        'Welcome to Guideon 🌿',
        `<h2 style="font-family:sans-serif;color:#0f7b6c">Welcome!</h2><p>Thanks for subscribing. You'll get the best of Oman travel — tips, hidden gems, and exclusive deals — straight to your inbox.</p><p><a href="${process.env.APP_URL || 'https://guideon.om'}">Visit Guideon</a></p>`
      ).catch(() => {});
    }

    res.status(201).json({ success: true, message: '🎉 You\'re subscribed! Check your inbox.' });
  } catch (err) {
    console.error(err);
    res.status(500).json({ success: false, message: 'Subscription failed.' });
  }
};

// POST /api/newsletter/unsubscribe
/**
 * Unsubscribe links must prove they came from an email WE sent.
 *
 * This endpoint used to deactivate any address given to it, with no proof of
 * ownership and no login — anyone who knew or guessed an address could remove
 * it, and the whole list could be wiped by replaying known addresses.
 *
 * The token is derived, not stored, so no migration is needed: it is an HMAC
 * of the address under the server secret, carried together with the address in
 * one opaque value. Comparison is constant-time so the endpoint cannot be used
 * to discover a valid token byte by byte.
 */
const crypto = require('crypto');
const SECRET = process.env.SESSION_SECRET || process.env.JWT_SECRET || '';
const b64u = b => Buffer.from(b).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const unb64u = s => Buffer.from(String(s).replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8');

function sign(email) {
  return b64u(crypto.createHmac('sha256', SECRET).update(String(email).toLowerCase()).digest()).slice(0, 32);
}
/** The value to put in an unsubscribe link: `?t=<token>`. */
function unsubToken(email) {
  return `${b64u(String(email).toLowerCase())}.${sign(email)}`;
}
/** The address a token vouches for, or null. */
function readUnsubToken(t) {
  if (!SECRET || typeof t !== 'string' || !t.includes('.')) return null;
  const [enc, mac] = t.split('.');
  let email;
  try { email = unb64u(enc); } catch { return null; }
  // Node's base64 decoder skips characters it does not recognise, so several
  // different encodings decode to the same address. Demand the canonical one,
  // otherwise the token is malleable: an attacker can mint endless variants
  // that all validate.
  if (b64u(email) !== enc) return null;
  const expected = sign(email);
  const a = Buffer.from(mac || ''), b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  return email;
}

exports.unsubToken = unsubToken;

exports.unsubscribe = async (req, res) => {
  try {
    const t = req.body?.t || req.body?.token || req.query?.t;
    let email = t ? readUnsubToken(t) : null;

    // A signed-in user may always unsubscribe their own address without a link.
    if (!email && req.session?.userId && req.user?.email) {
      const asked = String(req.body?.email || '').toLowerCase();
      if (!asked || asked === String(req.user.email).toLowerCase()) email = req.user.email;
    }

    if (!email) {
      return res.status(403).json({
        success: false,
        message: 'رابط إلغاء الاشتراك غير صالح · This unsubscribe link is invalid or has expired.',
      });
    }

    const sub = await subs.findByField('email', String(email).toLowerCase());
    if (sub) await subs.update(sub.id, { isActive: false });
    // Same answer whether or not the address was on the list: the endpoint must
    // not report who is subscribed.
    res.json({ success: true, message: 'You have been unsubscribed.' });
  } catch (err) {
    res.status(500).json({ success: false, message: 'Server error.' });
  }
};
