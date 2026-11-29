const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

process.env.SESSION_SECRET = process.env.SESSION_SECRET || 'test-secret-for-2fa-device-trust';
const { trustDevice, deviceIsTrusted, COOKIE } = require('../src/utils/twoFactorTrust');

// A fake res that just records the cookie, and a req built from it.
function capture() {
  const jar = {};
  const res = { cookie: (n, v) => { jar[n] = v; }, clearCookie: n => { delete jar[n]; } };
  const reqWith = extra => ({ headers: { cookie: Object.entries({ ...jar, ...extra })
    .map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join('; ') } });
  return { res, reqWith, jar };
}

const USER = { id: 'user-1', password: '$2a$10$abcdefghijklmnopqrstuv' };
const OTHER = { id: 'user-2', password: '$2a$10$abcdefghijklmnopqrstuv' };

test('2fa: a browser that never passed a code is not trusted', () => {
  assert.strictEqual(deviceIsTrusted({ headers: {} }, USER), false);
  assert.strictEqual(deviceIsTrusted({ headers: { cookie: '' } }, USER), false);
});

test('2fa: a browser that passed a code is trusted', () => {
  const { res, reqWith } = capture();
  trustDevice(res, USER);
  assert.strictEqual(deviceIsTrusted(reqWith(), USER), true);
});

// This is the bug the whole change exists to close: the trusted window used to
// live on the user row, so passing a code on ONE device let the password alone
// in from every other device for the next ten logins.
test('2fa: trusting one device does not trust another', () => {
  const alice = capture();
  trustDevice(alice.res, USER);
  const attackerBrowser = { headers: {} };   // same account, different browser
  assert.strictEqual(deviceIsTrusted(attackerBrowser, USER), false,
    'a second browser must still be challenged');
});

test('2fa: a token for one account does not work for another', () => {
  const { res, reqWith } = capture();
  trustDevice(res, USER);
  assert.strictEqual(deviceIsTrusted(reqWith(), OTHER), false);
});

test('2fa: changing the password revokes every trusted device', () => {
  const { res, reqWith } = capture();
  trustDevice(res, USER);
  const afterChange = { ...USER, password: '$2a$10$ZZZZZZZZZZZZZZZZZZZZZZ' };
  assert.strictEqual(deviceIsTrusted(reqWith(), afterChange), false);
});

test('2fa: a forged or tampered token is rejected', () => {
  const { res, jar, reqWith } = capture();
  trustDevice(res, USER);
  const good = jar[COOKIE];
  const [at, mac] = good.split('.');
  const flip = c => (c === 'A' ? 'B' : 'A');
  for (const bad of [
    'garbage',
    `${at}.`,
    `${at}.${mac.slice(0, -1)}${flip(mac.slice(-1))}`,   // tampered signature
    `${Number(at) + 1}.${mac}`,                          // timestamp moved
    `${Date.now() + 60 * 60 * 1000}.${mac}`,             // issued in the future
    `${Date.now() - 400 * 24 * 60 * 60 * 1000}.${mac}`,  // long expired
  ]) {
    assert.strictEqual(deviceIsTrusted(reqWith({ [COOKIE]: bad }), USER), false,
      `accepted a bad token: ${String(bad).slice(0, 24)}`);
  }
});

test('2fa: the cookie is httpOnly and same-site', () => {
  let opts = null;
  trustDevice({ cookie: (n, v, o) => { opts = o; } }, USER);
  assert.ok(opts.httpOnly, 'the trust cookie must not be readable from JavaScript');
  assert.strictEqual(opts.sameSite, 'lax');
  assert.ok(opts.maxAge > 0);
});

test('2fa: login no longer counts logins on the account', () => {
  const auth = fs.readFileSync(path.join(__dirname, '..', 'src', 'controllers', 'authController.js'), 'utf8');
  assert.ok(!/loginsSince2FA/.test(auth),
    'the per-account counter let the password alone through on any device');
  assert.ok(/deviceIsTrusted\(req, user\)/.test(auth),
    'login must decide on the device, not on a counter');
});
