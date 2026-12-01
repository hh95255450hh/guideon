const test = require('node:test');
const assert = require('node:assert');

process.env.SESSION_SECRET = process.env.SESSION_SECRET || 'test-secret-for-login-smoke';
process.env.SUPABASE_URL = process.env.SUPABASE_URL || 'https://invalid.test';
process.env.SUPABASE_ANON_KEY = process.env.SUPABASE_ANON_KEY || 'test';
process.env.SUPABASE_SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || 'test';

/**
 * Why this file exists.
 *
 * A change to the login path referenced deviceIsTrusted without requiring it.
 * Everything green: the module loaded, the app booted, and a test asserted the
 * call appeared in the source — because a ReferenceError inside a function body
 * does not fire until the function RUNS. The first thing to run it was the
 * owner signing in, and login returned 500 for everyone.
 *
 * So this actually calls the handler. It needs no database: it stops at the
 * validation and lookup stages, which is far enough to execute the module's
 * top-level bindings and catch a missing import.
 */
function invoke(handler, req) {
  return new Promise(resolve => {
    const res = {
      statusCode: 200,
      set() { return this; },
      cookie() { return this; },
      clearCookie() { return this; },
      status(c) { this.statusCode = c; return this; },
      json(body) { resolve({ code: this.statusCode, body }); },
    };
    Promise.resolve(handler(req, res)).catch(err => resolve({ threw: err }));
  });
}

const baseReq = over => ({
  body: {}, query: {}, params: {}, headers: {},
  session: { regenerate: cb => cb(null), destroy: cb => cb(null) },
  ...over,
});

test('login: the handler runs without a missing binding', async () => {
  const auth = require('../src/controllers/authController');
  const r = await invoke(auth.login, baseReq({ body: { email: 'nobody@example.invalid', password: 'x' } }));
  assert.ok(!r.threw, `login threw before answering: ${r.threw && r.threw.message}`);
  assert.ok(r.code, 'login never answered');
  // Any answer is fine — 400/401/500 all mean the function body executed.
  // What must never happen is a ReferenceError, which `threw` would carry.
});

test('login: a missing field is rejected, not crashed on', async () => {
  const auth = require('../src/controllers/authController');
  const r = await invoke(auth.login, baseReq({ body: {} }));
  assert.ok(!r.threw, `login threw on an empty body: ${r.threw && r.threw.message}`);
  assert.ok(r.code >= 400 && r.code < 500, `expected a client error, got ${r.code}`);
});

test('2fa: verifyLogin and the trust helpers run without a missing binding', async () => {
  const tfa = require('../src/controllers/twoFactorController');
  const r = await invoke(tfa.verifyLogin, baseReq({ body: { code: '123456' }, session: { } }));
  assert.ok(!r.threw, `verifyLogin threw: ${r.threw && r.threw.message}`);
  assert.strictEqual(r.code, 401, 'no pending login should be a clean 401');
});

// Every name a controller calls out of utils/twoFactorTrust must be imported
// there. This is the cheap, direct version of the check that was missing.
test('auth controllers import every trust helper they call', () => {
  const fs = require('fs');
  const path = require('path');
  const helpers = Object.keys(require('../src/utils/twoFactorTrust'));
  for (const file of ['authController.js', 'twoFactorController.js']) {
    const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'controllers', file), 'utf8');
    const requireLine = (src.match(/const\s*\{[^}]*\}\s*=\s*require\(['"][^'"]*twoFactorTrust['"]\)/) || [''])[0];
    for (const name of helpers) {
      if (typeof require('../src/utils/twoFactorTrust')[name] !== 'function') continue;
      // Called as a function somewhere outside a comment?
      const called = src.split('\n').some(l => !l.trim().startsWith('//') && !l.trim().startsWith('*')
        && l.includes(name + '('));
      if (!called) continue;
      assert.ok(requireLine.includes(name),
        `${file} calls ${name}() but does not require it — this is a 500 at request time, not at boot`);
    }
  }
});
