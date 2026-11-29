const test = require('node:test');
const assert = require('node:assert');
process.env.SESSION_SECRET = process.env.SESSION_SECRET || 'test-secret-for-unsubscribe-tokens';
const nl = require('../src/controllers/newsletterController');

// The endpoint used to deactivate any address handed to it, with no proof of
// ownership and no login: the entire list could be wiped by replaying known
// addresses. It now requires a token that only we can mint.
function run(req) {
  return new Promise(resolve => {
    const res = { statusCode: 200, status(c) { this.statusCode = c; return this; },
                  json(b) { resolve({ code: this.statusCode, body: b }); } };
    nl.unsubscribe({ query: {}, body: {}, session: {}, ...req }, res);
  });
}

test('unsubscribe: refuses a bare address with no token', async () => {
  const r = await run({ body: { email: 'victim@example.com' } });
  assert.strictEqual(r.code, 403, 'anyone could unsubscribe anyone else');
  assert.strictEqual(r.body.success, false);
});

test('unsubscribe: refuses a forged or tampered token', async () => {
  const good = nl.unsubToken('victim@example.com');
  // Flip the last character to something it definitely is not, so the mutation
  // can never reproduce the original token by chance.
  const flipped = good.slice(0, -1) + (good.slice(-1) === 'A' ? 'B' : 'A');
  assert.notStrictEqual(flipped, good);
  for (const bad of ['', 'x', 'abc.def', flipped, good.replace('.', 'X.'), good + 'A', good.split('.')[0]]) {
    const r = await run({ body: { t: bad } });
    assert.strictEqual(r.code, 403, `token "${bad.slice(0, 12)}…" was accepted`);
  }
});

test('unsubscribe: a token is bound to one address', async () => {
  const [a, b] = ['a@example.com', 'b@example.com'].map(nl.unsubToken);
  assert.notStrictEqual(a, b, 'tokens must differ per address');
  const swapped = a.split('.')[0] + '.' + b.split('.')[1];
  assert.strictEqual((await run({ body: { t: swapped } })).code, 403,
    'a signature from one address must not validate another');
});
