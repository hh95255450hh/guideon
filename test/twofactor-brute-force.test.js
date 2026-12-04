const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const read = p => fs.readFileSync(path.join(root, p), 'utf8');
const tfa = require('../src/controllers/twoFactorController');

/**
 * The second factor had one defence: loginLimiter on the route, which is 10
 * failures per 15 minutes PER IP. A six-digit code with window:1 leaves about
 * three codes valid at any moment, so one IP is no threat at all — but the
 * limit is per IP and the code belongs to one account. An attacker who
 * already has the password can spread the work: a thousand hosts is roughly
 * 960,000 tries a day against a space of a million, which beats the code
 * several times over. So the counter has to live on the account.
 *
 * And pending2faUserId sat in the session for its full seven-day life, so a
 * password on its own bought unlimited time to keep trying.
 *
 * Checked live: exactly one account has 2FA enabled — the super admin. This
 * is the only second factor on the platform.
 */

function reset() { tfa._failures.clear(); }

// The constants are written as expressions (10 * 60 * 1000), so read the
// expression and evaluate it rather than scraping the first integer.
function constant(name) {
  const src = read('src/controllers/twoFactorController.js');
  const m = new RegExp(`const ${name} = ([^;]+);`).exec(src);
  assert.ok(m, `${name} is gone from twoFactorController`);
  // eslint-disable-next-line no-new-func
  return new Function('return ' + m[1])();
}

// A request in the half-authenticated state, as authController leaves it.
const pending = (userId, ageMs = 0) => ({
  session: { pending2faUserId: userId, pending2faAt: Date.now() - ageMs },
  body: { code: '000000' },
});

function run(handler, req) {
  return new Promise((resolve) => {
    const res = {
      status(c) { this._c = c; return this; },
      json(b) { resolve({ code: this._c || 200, body: b }); },
    };
    Promise.resolve(handler(req, res)).catch(e => resolve({ error: e }));
  });
}

test('the account is locked out after repeated wrong codes, whatever the IP', async () => {
  reset();
  // Drive the counter directly: the handler needs a database for the rest,
  // and what is under test is the per-account counter, not the TOTP maths.
  const src = read('src/controllers/twoFactorController.js');
  const max = constant('MAX_2FA_FAILURES');
  assert.ok(max > 0 && max <= 20, `a lockout at ${max} failures is not a limit`);

  const f = tfa._failures;
  for (let i = 0; i < max; i++) f.set('admin-1', { count: i + 1, first: Date.now() });

  const r = await run(tfa.verifyLogin, pending('admin-1'));
  assert.strictEqual(r.code, 429, 'the account is never locked out');
  assert.match(r.body.message, /[؀-ۿ]/, 'the refusal is not bilingual');

  // Another account is unaffected — this is a per-account lockout, not an
  // outage for everyone.
  reset();
  f.set('admin-1', { count: max, first: Date.now() });
  const other = await run(tfa.verifyLogin, { session: { pending2faUserId: 'u2',
    pending2faAt: Date.now() }, body: {} });
  assert.notStrictEqual(other.code, 429, 'one locked account locks out the rest');
});

test('the lockout is a window, not permanent', () => {
  reset();
  const src = read('src/controllers/twoFactorController.js');
  const win = constant('FAILURE_WINDOW_MS');
  assert.ok(win >= 5 * 60 * 1000 && win <= 60 * 60 * 1000,
    `a ${win} ms window is not a sensible lockout`);
  // A count from before the window must not still be holding the account.
  tfa._failures.set('admin-1', { count: 99, first: Date.now() - win - 1000 });
  assert.match(src, /now - f\.first > FAILURE_WINDOW_MS/,
    'old failures are never forgotten — the lockout is permanent');
});

test('a half-authenticated session expires', async () => {
  reset();
  const src = read('src/controllers/twoFactorController.js');
  const ttl = constant('PENDING_TTL_MS');
  assert.ok(ttl <= 30 * 60 * 1000, `a ${ttl / 60000}-minute pending window is too long`);

  const req = pending('admin-1', ttl + 1000);
  const r = await run(tfa.verifyLogin, req);
  assert.strictEqual(r.code, 401, 'an expired sign-in is still accepted');
  assert.match(r.body.message, /[؀-ۿ]/);
  // And the stale state is cleared, not left for the next attempt.
  assert.strictEqual(req.session.pending2faUserId, undefined);
  assert.strictEqual(req.session.pending2faAt, undefined);
});

test('a session with no timestamp at all is refused', async () => {
  // Sessions created before this shipped carry pending2faUserId and no
  // timestamp. Treating a missing one as fresh would leave the old behaviour
  // in place for exactly the sessions that have it.
  reset();
  const r = await run(tfa.verifyLogin,
    { session: { pending2faUserId: 'admin-1' }, body: { code: '000000' } });
  assert.strictEqual(r.code, 401, 'a missing timestamp is treated as fresh');
});

test('login records when the second factor was demanded', () => {
  const src = read('src/controllers/authController.js');
  const i = src.indexOf('req.session.pending2faUserId = user.id');
  assert.ok(i > 0, 'the pending-login state is gone');
  assert.match(src.slice(i, i + 400), /req\.session\.pending2faAt = Date\.now\(\)/,
    'login does not stamp the pending login, so it can never expire');
});

test('a correct code clears the count', () => {
  const src = read('src/controllers/twoFactorController.js');
  const i = src.indexOf('if (!valid)');
  const body = src.slice(i, i + 300);
  assert.match(body, /recordFailure\(pendingId\)/, 'a wrong code is not counted');
  assert.match(body, /clearFailures\(pendingId\)/,
    'a correct code leaves the count standing, so a user locks themselves out');
  // The route keeps its per-IP limiter too: this is in addition, not instead.
  assert.match(read('src/routes/twoFactor.js'), /'\/verify',\s*loginLimiter/);
});
