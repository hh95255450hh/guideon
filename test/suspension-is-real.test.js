const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const read = p => fs.readFileSync(path.join(root, p), 'utf8');

/**
 * Suspension was a LISTING filter and nothing more. Every list dropped a
 * suspended provider — search, the sitemap, the teams page — so the suspension
 * looked like it worked. But their own profile URL still served them in full,
 * their published tours stayed in the public catalogue and on the homepage
 * carousel, the server still rendered their name and Person JSON-LD for
 * crawlers, and bookingService checked isVerified without ever checking
 * isSuspended.
 *
 * So an admin suspending a guide over a fraud report or a complaint stopped
 * none of the things suspension exists to stop: a tourist with the link could
 * still book and still pay.
 *
 * No database here, so these are checks on the code paths themselves.
 */

test('a booking is refused for a suspended provider', () => {
  const src = read('src/services/bookingService.js');
  const vIdx = src.indexOf('isVerified');
  const sIdx = src.indexOf('guide.isSuspended');
  assert.ok(sIdx > 0, 'bookingService never looks at isSuspended');
  assert.ok(sIdx > vIdx, 'the suspension check must sit with the other provider gates');
  // It must throw, not merely warn.
  const block = src.slice(sIdx, sIdx + 400);
  assert.match(block, /throw new BookingError/, 'it looks but does not refuse');
  assert.match(block, /PROVIDER_SUSPENDED/);
  // Tested as a value: `isSuspended: false` in an eq filter drops NULL rows,
  // which is every provider who has never been suspended.
  assert.ok(!/isSuspended\s*===\s*true/.test(block), 'strict === true misses a truthy 1/"t"');
});

test('the public endpoints 404 a suspended provider', () => {
  const cases = [
    ['src/controllers/guideController.js', 'guide.isSuspended', 'guide/company profile'],
    ['src/controllers/teamController.js', 'team.isSuspended', 'team profile'],
    ['src/controllers/packageController.js', 'provider.isSuspended', 'tour detail'],
  ];
  for (const [file, needle, label] of cases) {
    const src = read(file);
    const i = src.indexOf(needle);
    assert.ok(i > 0, `${label}: no suspension check (${needle})`);
    const block = src.slice(i, i + 300);
    assert.match(block, /status\(404\)/, `${label}: it checks but still serves the profile`);
    // The owner and support must keep their own view of what was suspended.
    assert.match(src.slice(Math.max(0, i - 400), i), /viewerMaySee/,
      `${label}: the owner and admins are locked out of it too`);
  }
});

test('the catalogue drops the tours of a suspended provider', async () => {
  const src = read('src/controllers/packageController.js');
  const m = /async function dropSuspendedProviders[\s\S]*?\n}/.exec(src);
  assert.ok(m, 'dropSuspendedProviders is gone — suspended tours are public again');

  // Both public list endpoints must call it.
  for (const endpoint of ['exports.list', 'exports.popular']) {
    const i = src.indexOf(endpoint);
    const body = src.slice(i, src.indexOf('exports.', i + 10));
    assert.match(body, /await dropSuspendedProviders\(/,
      `${endpoint} does not filter suspended providers`);
  }

  // Run the real function against a fake users table.
  const rows = [
    { id: 'g1', isSuspended: true },
    { id: 'g2', isSuspended: false },
    { id: 'g3' },                      // never set = active
  ];
  const users = { findByIds: async ids => rows.filter(r => ids.includes(r.id)) };
  // eslint-disable-next-line no-new-func
  const drop = new Function('users', m[0] + '; return dropSuspendedProviders;')(users);

  const pkgs = [{ id: 'p1', providerId: 'g1' }, { id: 'p2', providerId: 'g2' },
    { id: 'p3', providerId: 'g3' }, { id: 'p4', providerId: 'g1' }];
  const kept = (await drop(pkgs)).map(p => p.id);
  assert.deepStrictEqual(kept, ['p2', 'p3'],
    'a provider who was never suspended must survive — a NULL is active');

  // An empty input, and a lookup that fails, must not empty the catalogue.
  assert.deepStrictEqual(await drop([]), []);
  const broken = new Function('users', m[0] + '; return dropSuspendedProviders;')(
    { findByIds: async () => { throw new Error('db down'); } });
  assert.strictEqual((await broken(pkgs)).length, 4,
    'a failed lookup emptied the whole public catalogue');
});

test('a crawler is not served a suspended provider either', () => {
  const src = read('src/middleware/seoMeta.js');
  for (const [fn, needle] of [['guideMeta', "g.userType !== 'guide' || g.isSuspended"],
    ['companyMeta', "c.userType !== 'company' || c.isSuspended"]]) {
    assert.ok(src.includes(needle), `${fn} still renders a suspended provider`);
  }
  const t = src.slice(src.indexOf('async function tourMeta'));
  assert.match(t.slice(0, 500), /prov\.isSuspended[\s\S]{0,40}return null/,
    'tourMeta still renders the tour of a suspended provider');
});

test('a suspended guide cannot put themselves back on the instant map', () => {
  const src = read('src/controllers/instantController.js');
  assert.match(src, /available && me\.isSuspended/,
    'setAvailability checks verification but not suspension');
});
