const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const read = p => fs.readFileSync(path.join(root, p), 'utf8');

/**
 * A URL interpolated into style="background-image:url('…')" is NOT protected
 * by an HTML escaper. The HTML parser decodes &#39; back to an apostrophe
 * before the CSS parser ever sees the attribute, so a single quote in the URL
 * closes the CSS string and everything after it becomes further CSS
 * declarations on that element — a full-viewport overlay, or a remote
 * background-image that leaks every visitor's IP to the attacker's host.
 *
 * Team cover images and provider photos are reachable this way, so this is a
 * provider-controlled value on three public pages. gdCssUrl is the only
 * correct way to build that token.
 */

// ── The helper itself, evaluated out of the real file ────────────────────────
function loadHelper() {
  const src = read('public/js/common-widgets.js');
  const safe = /window\.gdSafeUrl = function[\s\S]*?\n  \};/.exec(src);
  const css = /window\.gdCssUrl = function[\s\S]*?\n  \};/.exec(src);
  assert.ok(safe, 'gdSafeUrl is gone');
  assert.ok(css, 'gdCssUrl is gone — the CSS url() guard was removed');
  const window = {};
  // eslint-disable-next-line no-new-func
  new Function('window', safe[0] + '\n' + css[0])(window);
  return window.gdCssUrl;
}

test('gdCssUrl cannot be broken out of', () => {
  const gdCssUrl = loadHelper();

  assert.strictEqual(gdCssUrl('/uploads/a.webp'), "url('/uploads/a.webp')");
  assert.strictEqual(gdCssUrl('https://cdn.example.com/a.png'),
    "url('https://cdn.example.com/a.png')");

  // Nothing at all for an unsafe or absent URL, so the declaration is empty
  // rather than malformed.
  for (const bad of ['javascript:alert(1)', 'data:text/html,<script>', '', null,
    undefined, 'vbscript:x', 'VBScript:x', ' JaVaScRiPt:alert(1)']) {
    assert.strictEqual(gdCssUrl(bad), '', `let through: ${bad}`);
  }

  // The breakout payloads. Each one must come back with no live apostrophe,
  // paren, backslash or newline left in it.
  const attacks = [
    "/a.png'); position:fixed; top:0; left:0; width:100vw; height:100vh; z-index:99999; background:red; background-image:url('/b.png",
    "/a.png'); background-image: url(https://attacker.example/beacon.png",
    "/a.png\\'); color:red; x:url('",
    "/a.png')\n;position:fixed;top:0",
  ];
  for (const a of attacks) {
    const out = gdCssUrl(a);
    assert.ok(out.startsWith("url('") && out.endsWith("')"),
      `not a single token: ${out}`);
    const inner = out.slice(5, -2);
    assert.ok(!/['()\\\r\n\t]/.test(inner),
      `a breakout character survived: ${inner}`);
    // And exactly one declaration's worth: no semicolon-separated extras that
    // the browser would read as CSS of their own.
    assert.strictEqual(out.split("url('").length, 2, `two url() tokens: ${out}`);
  }
});

// ── No page may build the token by hand any more ─────────────────────────────
test('no page interpolates a URL into url() itself', () => {
  const files = [];
  for (const dir of ['public', 'public/js']) {
    for (const f of fs.readdirSync(path.join(root, dir))) {
      if (/\.(html|js)$/.test(f)) files.push(path.join(dir, f).replace(/\\/g, '/'));
    }
  }
  assert.ok(files.length > 20, 'found almost no pages — the glob is wrong');

  // `url('` immediately followed by an interpolation is the whole bug.
  const BAD = /url\(\s*['"]?\s*(\$\{|'\s*\+)/;
  const offenders = [];
  for (const f of files) {
    if (f.endsWith('js/gd-cine.js')) continue;   // has its own equivalent cssUrl
    const src = read(f);
    src.split(/\r?\n/).forEach((line, i) => {
      if (BAD.test(line)) offenders.push(`${f}:${i + 1}  ${line.trim().slice(0, 110)}`);
    });
  }
  assert.deepStrictEqual(offenders, [],
    'these build url() from a value instead of calling gdCssUrl:\n' + offenders.join('\n'));
});

// ── The duplicate-attribute bug that hid alongside it ───────────────────────
test('no element carries two style attributes', () => {
  // The team avatars had a static style attribute AND a second one holding the
  // photo. The HTML parser keeps the first and silently drops the second, so
  // every team avatar on these pages was an empty circle. It renders, it logs
  // nothing, and no test would have noticed.
  for (const f of ['public/teams.html', 'public/team-profile.html',
    'public/team-dashboard.html']) {
    const src = read(f);
    for (const tag of src.match(/<div[^>]*>/g) || []) {
      const n = (tag.match(/\bstyle\s*=/g) || []).length;
      assert.ok(n <= 1, `${f}: two style attributes, the second is ignored:\n${tag}`);
    }
  }
});

// ── And the server must not store an unsafe URL in the first place ──────────
test('a team cover image is validated before it is stored', () => {
  const src = read('src/controllers/teamController.js');
  const m = /function safeImageUrl\(u\)[\s\S]*?\n}/.exec(src);
  assert.ok(m, 'safeImageUrl is gone — team image URLs are stored as sent');
  // eslint-disable-next-line no-new-func
  const safeImageUrl = new Function(m[0] + '; return safeImageUrl;')();

  assert.strictEqual(safeImageUrl('/uploads/a.webp'), '/uploads/a.webp');
  assert.strictEqual(safeImageUrl('https://cdn.example.com/a.png'),
    'https://cdn.example.com/a.png');
  for (const bad of ['javascript:alert(1)', 'data:text/html,x', 'http://x/a.png',
    '  ', 42, null, {}, ['/a.png'], "/a.png'); color:red"]) {
    assert.strictEqual(safeImageUrl(bad), null, `stored: ${JSON.stringify(bad)}`);
  }

  // Both fields must go through it, and the gallery must not keep non-strings.
  assert.match(src, /coverImage:\s*safeImageUrl\(b\.coverImage\)/);
  assert.match(src, /gallery:[\s\S]{0,80}\.map\(safeImageUrl\)\.filter\(Boolean\)/);
});

test('a card with no image gets no style attribute, not an empty one', () => {
  // Routing these through gdCssUrl made the declaration unconditional, so a
  // post or trail with no cover rendered style="background-image:" — which
  // the browser parses and throws away. Harmless to look at, wrong to ship,
  // and it was my own regression from the fix above.
  const files = [];
  for (const dir of ['public', 'public/js']) {
    for (const f of fs.readdirSync(path.join(root, dir))) {
      if (/\.(html|js)$/.test(f)) files.push(dir + '/' + f);
    }
  }
  const offenders = [];
  for (const f of files) {
    read(f).split(/\r?\n/).forEach((line, i) => {
      // background-image: followed by an interpolation that ends the
      // declaration — nothing between it and the closing quote or semicolon.
      if (/^\s*(\/\/|\*)/.test(line)) return;      // a comment may quote one
      if (/background-image:\s*(;|")/.test(line)) {
        offenders.push(`${f}:${i + 1}  ${line.trim().slice(0, 100)}`);
      }
    });
  }
  assert.deepStrictEqual(offenders, [],
    'these emit an empty background-image declaration:\n' + offenders.join('\n'));
});

test('gdBg returns a whole attribute, or nothing at all', () => {
  const src = read('public/js/common-widgets.js');
  const safe = /window\.gdSafeUrl = function[\s\S]*?\n  \};/.exec(src);
  const css = /window\.gdCssUrl = function[\s\S]*?\n  \};/.exec(src);
  const bg = /window\.gdBg = function[\s\S]*?\n  \};/.exec(src);
  assert.ok(bg, 'gdBg is gone');
  const window = {};
  // eslint-disable-next-line no-new-func
  new Function('window', [safe[0], css[0], bg[0]].join('\n'))(window);

  assert.strictEqual(window.gdBg('/a.webp'), ' style="background-image:url(\'/a.webp\')"');
  for (const none of ['', null, undefined, 'javascript:alert(1)', 'data:text/html,x']) {
    assert.strictEqual(window.gdBg(none), '', `emitted an attribute for ${none}`);
  }
  // It starts with a space, so it can sit straight after a class attribute.
  assert.match(window.gdBg('/a.webp'), /^ style=/);
});
