const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const read = p => fs.readFileSync(path.join(root, p), 'utf8');

/**
 * Two endpoints that need no account and write a database row per request, on
 * a volume that also carries both Postgres databases and the Rushd stack.
 * Each capped the field someone had already thought about and left the rest
 * stored exactly as sent.
 */

const ID_CHECK = "/^[\\w-]{3,64}$/.test(v)";

test('the public analytics event validates the ids it stores', () => {
  const src = read('src/controllers/guideAnalyticsController.js');
  const body = src.slice(src.indexOf('exports.recordEvent'),
    src.indexOf('exports.guideAnalytics'));

  // meta was already capped at 2000 bytes — packageId and guideId were not
  // bounded at all, and a non-string was stored as-is.
  assert.ok(body.includes(ID_CHECK), 'the ids are stored unchecked');
  assert.match(body, /packageId:\s*id\(packageId\)/);
  assert.match(body, /guideId:\s*id\(guideId\)/);
  // The guards that were already right must stay.
  assert.match(body, /ALLOWED_EVENTS\.has\(event\)/);
  assert.match(body, /JSON\.stringify\(meta\)\.length <= 2000/);

  const m = /const id = (v =>[^;]*);/.exec(body);
  assert.ok(m, 'the id helper is gone');
  // eslint-disable-next-line no-new-func
  const id = new Function('return ' + m[1])();
  assert.strictEqual(id('pkg-abc123'), 'pkg-abc123');
  for (const bad of ['', 'x', 'a'.repeat(200), null, undefined, 42, {}, ['a'],
    'has space', "quote'", '../../etc']) {
    assert.strictEqual(id(bad), null, `stored: ${JSON.stringify(bad)}`);
  }
});

test('a newsletter sign-up is bounded in every field', () => {
  const src = read('src/controllers/newsletterController.js');
  const body = src.slice(src.indexOf('exports.subscribe'),
    src.indexOf('exports.list') > 0 ? src.indexOf('exports.list') : src.length);

  // The address pattern passes a string of any length, and the row becomes an
  // email recipient.
  assert.match(body, /email\.length > 254/, 'the address has no length bound');
  assert.match(body, /typeof email !== 'string'/);

  // The name is rendered in the newsletter emails we send.
  assert.match(body, /typeof name === 'string'/, 'the name is stored unchecked');
  assert.match(body, /slice\(0, 120\)/);
  assert.match(body, /typeof source === 'string'/);
  assert.match(body, /\[a-z\]\{2\}\$/, 'the language is stored unchecked');

  // The refusal stayed bilingual.
  const refusal = /A valid email is required[^']*/.exec(body);
  assert.ok(refusal && /[؀-ۿ]/.test(refusal[0]),
    'the refusal is not bilingual');
});
