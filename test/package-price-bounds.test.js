const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const src = fs.readFileSync(path.join(root, 'src/controllers/packageController.js'), 'utf8');

function lift(name) {
  const m = new RegExp(`function ${name}\\(\\w*\\)[\\s\\S]*?\\r?\\n}`).exec(src);
  assert.ok(m, `${name} is gone from packageController`);
  // eslint-disable-next-line no-new-func
  return new Function(
    'const MAX_PRICE_OMR = 100000;\n' + m[0] + `; return ${name};`)();
}

/**
 * The booking total is derived from the stored tour price — never from the
 * request — which is exactly why the stored price has to be a real number.
 * It was `parseFloat(price_adult)`: parseFloat('abc') is NaN, which Postgres
 * numeric happily stores, and a negative price was simply accepted. Either one
 * flows into the booking total, the provider's earnings and the revenue
 * ledger. sanitizeTiers, twenty lines above it, had always done this properly.
 *
 * Checked against production before shipping: 46 tours, 0 NaN, 0 negative,
 * prices 6.00–740.00 — the hole was never used.
 */

test('a tour price is always a usable amount', () => {
  const money = lift('money');

  assert.strictEqual(money(40), 40);
  assert.strictEqual(money('40.5'), 40.5);
  assert.strictEqual(money('40.1239'), 40.124);   // three decimals = baisa

  for (const bad of ['abc', '', null, undefined, {}, [], NaN, Infinity,
    -Infinity, -1, -0.001, '-50', 'NaN']) {
    const n = money(bad);
    assert.ok(Number.isFinite(n) && n >= 0,
      `${JSON.stringify(bad)} became ${n}`);
  }
  assert.strictEqual(money('abc'), 0);
  assert.strictEqual(money(-50), 0);
  assert.strictEqual(money(1e30), 100000, 'no ceiling on the price');
});

test('both the create and the update path clean the prices', () => {
  for (const field of ['price_adult', 'price_child']) {
    assert.match(src, new RegExp(`${field}: money\\(`),
      `create stores ${field} without cleaning it`);
    assert.match(src, new RegExp(`changes\\.${field} = money\\(changes\\.${field}\\)`),
      `update stores ${field} without cleaning it — a sane tour can be edited to NaN`);
  }
  // The counts that feed the capacity check and the listing filters too.
  assert.match(src, /changes\.max_group_size = Math\.min\(500/);
  assert.match(src, /changes\.discountPercent = Math\.max\(0, Math\.min\(90/);
});

test('a tour image URL is validated before it is stored', () => {
  const safeFileUrl = lift('safeFileUrl');

  // The shapes our own uploader produces — all 300 URLs live in production
  // today pass this, checked before it shipped.
  assert.strictEqual(
    safeFileUrl('https://guideon.om/storage/v1/object/public/media/a/b.webp'),
    'https://guideon.om/storage/v1/object/public/media/a/b.webp');
  assert.strictEqual(safeFileUrl('/uploads/a.webp'), '/uploads/a.webp');

  for (const bad of ['javascript:alert(1)', 'data:text/html,<script>',
    'http://x/a.png', "/a.png'); position:fixed", '/a.png?x=(1)',
    'vbscript:x', '', '   ', 42, null, {}, ['/a.png'], '/a b.png']) {
    assert.strictEqual(safeFileUrl(bad), null, `stored: ${JSON.stringify(bad)}`);
  }

  // Both paths, and the gallery keeps only strings that passed.
  assert.match(src, /images: safeFileUrls\(images, 20\)/);
  assert.match(src, /cover_image: safeFileUrl\(cover_image\)/);
  assert.match(src, /videoFileUrl: safeFileUrl\(videoFileUrl\)/);
  for (const f of ['images', 'cover_image', 'videoFileUrl']) {
    assert.match(src, new RegExp(`changes\\.${f} = safeFileUrls?\\(`),
      `update stores ${f} as sent`);
  }

  const safeFileUrls = new Function(
    'safeFileUrl',
    (/function safeFileUrls\([\s\S]*?\r?\n}/.exec(src) || [''])[0] + '; return safeFileUrls;'
  )(safeFileUrl);
  assert.deepStrictEqual(safeFileUrls(['/a.webp', 'javascript:x', null, 7], 20),
    ['/a.webp']);
  assert.deepStrictEqual(safeFileUrls('not an array', 20), []);
  assert.strictEqual(safeFileUrls(new Array(100).fill('/a.webp'), 20).length, 20);
});
