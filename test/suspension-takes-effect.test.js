const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const Module = require('module');

const root = path.join(__dirname, '..');
const read = p => fs.readFileSync(path.join(root, p), 'utf8');

/**
 * Suspension used to be checked in exactly one place: the login handler.
 * Sessions last seven days (app.js cookie.maxAge), so an account suspended
 * mid-session kept FULL write access until it happened to log out — messaging
 * tourists, accepting bookings, publishing tours. The public-facing work that
 * hides a suspended provider from the listings does nothing about that: it
 * controls what others see, not what the suspended account can do.
 *
 * Now every authenticated request checks it, through one shared gate.
 */

// Load auth.js with a stubbed users model so no database is needed.
function loadAuth(record) {
  const dbPath = require.resolve('../src/models/SupabaseDB');
  const authPath = require.resolve('../src/middleware/auth');
  const savedDb = require.cache[dbPath];
  const calls = { findById: 0 };

  class FakeDB {
    findById(id) { calls.findById++; return Promise.resolve(record(id)); }
  }
  require.cache[dbPath] = new Module(dbPath, null);
  require.cache[dbPath].filename = dbPath;
  require.cache[dbPath].loaded = true;
  require.cache[dbPath].exports = FakeDB;
  delete require.cache[authPath];
  const auth = require(authPath);
  delete require.cache[authPath];
  if (savedDb) require.cache[dbPath] = savedDb; else delete require.cache[dbPath];
  return { auth, calls };
}

function run(guard, session) {
  return new Promise((resolve) => {
    let destroyed = false;
    const req = {
      session: Object.assign({
        destroy(cb) { destroyed = true; if (cb) cb(); },
      }, session),
    };
    const res = {
      status(code) { this._code = code; return this; },
      json(body) { resolve({ code: this._code, body, destroyed }); },
    };
    Promise.resolve(guard(req, res, () => resolve({ code: 'next', destroyed })));
  });
}

test('a suspended account is stopped on its very next request', async () => {
  const { auth } = loadAuth(() => ({ id: 'bad', isSuspended: true }));
  for (const name of ['requireLogin', 'requireGuide', 'requireProvider',
    'requireTeam', 'requireTourist', 'requireAdmin', 'requireSuperAdmin']) {
    auth._suspendCache.clear();
    // Give each guard a userType it accepts, so only suspension can stop it.
    const type = { requireGuide: 'guide', requireProvider: 'company',
      requireTeam: 'team', requireTourist: 'tourist', requireAdmin: 'staff',
      requireSuperAdmin: 'admin' }[name] || 'tourist';
    const r = await run(auth[name], { userId: 'bad', userType: type });
    assert.strictEqual(r.code, 403, `${name} let a suspended account through`);
    assert.strictEqual(r.body.code, 'ACCOUNT_SUSPENDED');
    assert.match(r.body.message, /[؀-ۿ]/, `${name}: the message is not bilingual`);
    assert.ok(r.destroyed, `${name} left the session alive`);
  }
});

test('an active account is unaffected, NULL included', async () => {
  for (const rec of [{ isSuspended: false }, { isSuspended: null }, {}]) {
    const { auth } = loadAuth(() => Object.assign({ id: 'ok' }, rec));
    const r = await run(auth.requireLogin, { userId: 'ok', userType: 'tourist' });
    assert.strictEqual(r.code, 'next',
      `isSuspended ${JSON.stringify(rec.isSuspended)} blocked an active user`);
  }
});

test('the check is cached, so it is not a read per request', async () => {
  const { auth, calls } = loadAuth(() => ({ id: 'ok', isSuspended: false }));
  for (let i = 0; i < 20; i++) {
    await run(auth.requireLogin, { userId: 'ok', userType: 'tourist' });
  }
  assert.strictEqual(calls.findById, 1, `${calls.findById} lookups for 20 requests`);

  // …and suspending drops the entry, so it takes effect at once rather than
  // when the TTL happens to expire.
  auth.forgetSuspension('ok');
  await run(auth.requireLogin, { userId: 'ok', userType: 'tourist' });
  assert.strictEqual(calls.findById, 2, 'forgetSuspension did not invalidate the entry');
});

test('a failed lookup lets the request through', async () => {
  // Failing closed would turn a database blip into a total platform outage
  // for every signed-in user. A minute of suspension lag is the better trade.
  const { auth } = loadAuth(() => { throw new Error('connection reset'); });
  const r = await run(auth.requireLogin, { userId: 'x', userType: 'tourist' });
  assert.strictEqual(r.code, 'next', 'a database error locks every user out');
});

test('a missing user record is not treated as a suspension', async () => {
  const { auth } = loadAuth(() => null);
  const r = await run(auth.requireLogin, { userId: 'gone', userType: 'tourist' });
  assert.strictEqual(r.code, 'next');
});

test('the admin suspend endpoints invalidate the cache', () => {
  const src = read('src/controllers/adminController.js');
  assert.match(src, /forgetSuspension.*require\('\.\.\/middleware\/auth'\)/);
  for (const fn of ['suspendUser', 'unsuspendUser']) {
    const i = src.indexOf(`exports.${fn} =`);
    assert.ok(i > 0, `${fn} is gone`);
    const body = src.slice(i, i + 900);
    assert.match(body, /forgetSuspension\(id\)/,
      `${fn} does not invalidate the cache — the change lags by the TTL`);
  }
});

test('login still refuses a suspended account', () => {
  // The gate is in addition to the login check, not instead of it.
  const src = read('src/controllers/authController.js');
  assert.ok((src.match(/user\.isSuspended/g) || []).length >= 2,
    'the login-time suspension check was dropped');
});
