const test = require('node:test');
const assert = require('node:assert');
const { sanitizeContact, PUBLIC_PROFILE_FIELDS } = require('../src/utils/sanitizeContact');

// A real-shaped guide row with every kind of field the users table holds.
const ROW = {
  id: 'g1', userType: 'guide', fullName: 'Salim', photo: '/p.jpg', bio: 'Nizwa historian',
  pricePerDay: 40, rating: 4.9, totalReviews: 12, isVerified: true, licenceNumber: 'MHT-123',
  languages: ['ar', 'en'], destinations: ['Nizwa'], instantAvailable: true, instantHourlyRate: 8,
  availableCount: 3,
  // private
  password: 'hash', email: 'salim@example.com', phone: '+96890000000',
  instantLat: 22.9333, instantLng: 57.5333, instantUpdatedAt: '2026-10-14T08:00:00Z',
  fcmToken: 'device-token', googleId: 'g-123', referralCode: 'SALIM10', referredBy: 'x',
  commissionRate: 0.05, twoFactorEnabled: true, twoFactorSecret: 'S', loginsSince2FA: 3,
  emailVerified: true, notifPrefs: {}, permissions: ['all'], staffRole: 'owner',
  isSuspended: false, createdBy: 'admin', resetPasswordToken: 't',
};

test('public profile: a visitor sees only public fields', () => {
  const out = sanitizeContact({ ...ROW }, null);
  for (const k of Object.keys(out)) assert.ok(PUBLIC_PROFILE_FIELDS.includes(k), `${k} must not be public`);
  for (const k of ['instantLat', 'instantLng', 'fcmToken', 'googleId', 'referralCode', 'commissionRate',
                   'twoFactorEnabled', 'permissions', 'email', 'phone', 'password', 'isSuspended']) {
    assert.ok(!(k in out), `${k} leaked to a visitor`);
  }
  assert.strictEqual(out.fullName, 'Salim');
  assert.strictEqual(out.availableCount, 3, 'computed fields the cards need still pass');
  assert.strictEqual(out.instantAvailable, true, 'availability is public; location is not');
});

test('public profile: an unknown future column stays private by default', () => {
  const out = sanitizeContact({ ...ROW, bankIban: 'OM00...', internalNotes: 'x' }, null);
  assert.ok(!('bankIban' in out) && !('internalNotes' in out));
});

test('public profile: the owner and admins keep their full view, minus secrets', () => {
  for (const viewer of [{ id: 'g1', userType: 'guide' }, { id: 'a', userType: 'admin' }]) {
    const out = sanitizeContact({ ...ROW }, viewer);
    assert.strictEqual(out.commissionRate, 0.05);
    assert.strictEqual(out.email, 'salim@example.com');
    for (const secret of ['password', 'twoFactorSecret', 'resetPasswordToken', 'fcmToken', 'googleId']) {
      assert.ok(!(secret in out), `${secret} must never be sent, even to ${viewer.userType}`);
    }
  }
});

test('a nested object does not smuggle contact details past the allow-list', () => {
  // A field allow-list checks KEYS. `teamSocials` is a single allowed key
  // holding an object of its own — {instagram, x, youtube, tiktok, website,
  // whatsapp} — so a team's WhatsApp number and off-platform booking site
  // went out to every anonymous visitor, while a guide's phone was correctly
  // stripped. The policy is the same for both.
  const team = {
    id: 't1', userType: 'team', teamName: 'Crew',
    teamSocials: {
      instagram: '@crew', youtube: 'c/crew', tiktok: '@crew',
      whatsapp: '+968 9000 0000', website: 'https://crew.om/book',
    },
  };

  const anon = sanitizeContact(team, null).teamSocials;
  assert.ok(anon, 'the socials object disappeared entirely');
  for (const k of ['whatsapp', 'website']) {
    assert.ok(!(k in anon), `${k} reached an anonymous visitor: ${JSON.stringify(anon)}`);
  }
  // The promotional profiles are the point of listing a team — they stay.
  for (const k of ['instagram', 'youtube', 'tiktok']) {
    assert.ok(k in anon, `${k} should still be public`);
  }
  // No value anywhere in the public copy may look like a phone number.
  assert.ok(!/\+?\d[\d\s-]{6,}/.test(JSON.stringify(anon)),
    `a phone number survived: ${JSON.stringify(anon)}`);

  // The owner and an admin still see all of it.
  for (const viewer of [{ id: 't1' }, { id: 'a', userType: 'admin' }, { id: 's', userType: 'staff' }]) {
    const seen = sanitizeContact(team, viewer).teamSocials;
    assert.strictEqual(seen.whatsapp, '+968 9000 0000',
      `the owner/admin lost their own socials: ${JSON.stringify(seen)}`);
    assert.strictEqual(seen.website, 'https://crew.om/book');
  }

  // A tourist is not the owner.
  const tourist = sanitizeContact(team, { id: 'other', userType: 'tourist' }).teamSocials;
  assert.ok(!('whatsapp' in tourist), 'a signed-in tourist still sees the number');
});
