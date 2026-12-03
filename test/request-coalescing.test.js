const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const PUBLIC = path.join(__dirname, '..', 'public');
const ACTIONS = fs.readFileSync(path.join(PUBLIC, 'js', 'gd-actions.js'), 'utf8');
const WIDGETS = fs.readFileSync(path.join(PUBLIC, 'js', 'common-widgets.js'), 'utf8');
const pages = fs.readdirSync(PUBLIC).filter(f => f.endsWith('.html'));

// The Google site-verification file must stay byte-for-byte what Google issued.
const VERIFICATION = /^google[0-9a-f]+\.html$/;

/**
 * Measured on the live home page: /api/auth/me went out 3 times,
 * /api/site-settings 3 times and /api/content/regions 3 times — nine
 * round-trips for three answers, on every page view.
 *
 * A coalescer already existed in common-widgets.js and did nothing, because
 * that file loads near the END of the page while the page's own script asks
 * near the start. Where the patch is installed is the whole fix.
 */

test('coalescer lives in the script that loads first', () => {
  assert.match(ACTIONS, /__gdCoalesce/, 'gd-actions.js must carry it');
  assert.ok(!/__gdMeShared/.test(WIDGETS),
    'the late copy in common-widgets.js installed itself after the duplicates were sent');
});

test('every page loads gd-actions, at one version', () => {
  const versions = new Set();
  const missing = [];
  for (const p of pages) {
    if (VERIFICATION.test(p)) continue;
    const m = fs.readFileSync(path.join(PUBLIC, p), 'utf8').match(/gd-actions\.js\?v=(\d+)/);
    if (!m) missing.push(p); else versions.add(m[1]);
  }
  assert.deepStrictEqual(missing, [], 'these pages get no delegation runtime and no coalescing');
  assert.strictEqual(versions.size, 1, `pages disagree on the version: ${[...versions]}`);
});

test('gd-actions is in <head>, before the scripts that fetch', () => {
  // Loading it late would reproduce exactly the bug being fixed.
  for (const p of pages) {
    if (VERIFICATION.test(p)) continue;
    const s = fs.readFileSync(path.join(PUBLIC, p), 'utf8');
    const headEnd = s.search(/<\/head>/i);
    const at = s.search(/gd-actions\.js/);
    assert.ok(at > -1 && at < headEnd, `${p}: gd-actions.js must be inside <head>`);
  }
});

test('only in-flight requests are shared — nothing is cached', () => {
  // A cache would make a re-check after sign-in or sign-out return the old
  // answer. The entry must be dropped as soon as the request settles.
  assert.match(ACTIONS, /pending\.then\(release, release\)/,
    'the shared entry must be released on both success and failure');
  assert.ok(!/setTimeout\(\s*function\s*\(\)\s*\{\s*(me|inFlight)/.test(ACTIONS),
    'holding the response past settlement would be a cache, not coalescing');
});

test('each caller gets its own readable body', () => {
  // A Response body can only be read once; handing the same object to three
  // callers would break two of them.
  assert.match(ACTIONS, /return r\.clone\(\)/);
});

test('coalescing only ever applies to idempotent GETs', () => {
  assert.match(ACTIONS, /method === 'GET'/);
  const list = ACTIONS.match(/var SHARED = \[([^\]]+)\]/);
  assert.ok(list, 'the shared list must stay an explicit allow-list');
  for (const p of list[1].split(',')) {
    assert.match(p.trim(), /^'\/api\//, `unexpected entry: ${p}`);
  }
});

test('a thrown error inside the patch never breaks fetch', () => {
  const fn = ACTIONS.slice(ACTIONS.indexOf('window.fetch = function'));
  assert.match(fn.slice(0, 1400), /catch \(e\) \{[\s\S]*realFetch\.apply/,
    'any failure must fall through to the real fetch');
});
