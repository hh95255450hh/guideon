const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

/**
 * `new URL(u).searchParams.get('v')` DECODES percent-encoding. So a provider
 * could save a video URL of
 *   https://youtube.com/watch?v=a%22%3E%3Ciframe src=https://evil.example%3E
 * and the "id" came back as  a"><iframe src=https://evil.example>  — which
 * went straight into src="…" on their public profile. The attribute closed
 * early and the rest became markup of their choosing.
 *
 * The CSP sets scriptSrcAttr to 'none', so an injected onerror= would not have
 * run. The HTML injection on a public page is the defect.
 *
 * A YouTube id is exactly 11 characters of [A-Za-z0-9_-], which is both the
 * fix and all the validation needed.
 */

const FILES = [
  ['public/guide-profile.html', 'getYouTubeEmbedUrl'],
  ['public/company-dashboard.html', 'getYouTubeEmbedUrl'],
  ['public/company-profile.html', 'getYouTubeEmbed'],
];

function extract(file, fn) {
  const src = fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
  // The pages are CRLF, so the closing brace is preceded by \r\n.
  const re = new RegExp('function ' + fn + '\\(url\\)[\\s\\S]*?\\r?\\n}');
  const m = re.exec(src);
  assert.ok(m, fn + ' is gone from ' + file);
  // eslint-disable-next-line no-new-func
  return new Function(m[0] + '; return ' + fn + ';')();
}

for (const [file, fn] of FILES) {
  test(`${file}: only a real YouTube id becomes an embed`, () => {
    const embed = extract(file, fn);

    assert.strictEqual(embed('https://www.youtube.com/watch?v=dQw4w9WgXcQ'),
      'https://www.youtube.com/embed/dQw4w9WgXcQ');
    assert.strictEqual(embed('https://youtu.be/dQw4w9WgXcQ'),
      'https://www.youtube.com/embed/dQw4w9WgXcQ');

    // The breakout: encoded in the URL, decoded by searchParams.
    const payloads = [
      'https://www.youtube.com/watch?v=' + encodeURIComponent('a"><iframe src=https://evil.example>'),
      'https://www.youtube.com/watch?v=' + encodeURIComponent('a"><img src=x onerror=alert(1)>'),
      'https://www.youtube.com/watch?v=' + encodeURIComponent("a'></iframe><form action=https://evil.example>"),
      'https://youtu.be/' + encodeURIComponent('a"><iframe src=https://evil.example>'),
      'https://www.youtube.com/watch?v=short',
      'https://www.youtube.com/watch?v=waytoolongtobeanid',
      'https://www.youtube.com/watch',           // no v at all
      'https://evil.example/watch?v=dQw4w9WgXcQ',
      'javascript:alert(1)',
      'not a url',
      '',
      null,
    ];
    for (const p of payloads) {
      const out = embed(p);
      assert.strictEqual(out, null, `accepted: ${p} -> ${out}`);
    }

    // Belt and braces: whatever comes back is an embed URL and nothing else.
    for (const good of ['https://www.youtube.com/watch?v=dQw4w9WgXcQ',
      'https://youtu.be/_-AbcDef123']) {
      const out = embed(good);
      assert.match(out, /^https:\/\/www\.youtube\.com\/embed\/[\w-]{11}$/,
        `not a clean embed URL: ${out}`);
    }
  });
}

test('the one helper that already did this is unchanged', () => {
  // dynamic-homepage.js got it right from the start, with the 11-character
  // class in the regex itself; the three profile helpers copied the shape
  // without the check.
  const src = fs.readFileSync(
    path.join(__dirname, '..', 'public', 'js', 'dynamic-homepage.js'), 'utf8');
  assert.ok(src.includes('{11}'), 'dynamic-homepage.js lost its 11-character id guard');
});

test('the second profile-update path bounds what it stores', () => {
  // PUT /api/guides/me/profile is a second, older update path. It bounded
  // nothing: the bio and phone went in at whatever length arrived, and
  // pricePerDay went through a bare parseFloat — so a negative rate, 1e308,
  // or NaN (stored as null) all landed in the column the non-package booking
  // total is computed from.
  const src = fs.readFileSync(
    path.join(__dirname, '..', 'src', 'controllers', 'guideController.js'), 'utf8');
  const i = src.indexOf('exports.updateProfile');
  const body = src.slice(i, i + 2000);
  assert.ok(!/changes\.pricePerDay = parseFloat\(pricePerDay\)/.test(body),
    'the bare parseFloat is back — the daily rate is unbounded again');
  assert.match(body, /Number\.isFinite\(n\)/, 'the rate is not checked for NaN');
  assert.match(body, /n < 0 \|\| n > \d+/, 'the rate has no range');
  assert.match(body, /status\(400\)/, 'a bad rate is detected but still stored');
  for (const f of ['bio', 'phone']) {
    const line = body.split('\n').find(l => l.includes('changes.' + f + ' ='));
    assert.ok(line && /text\(/.test(line), `${f} is still stored unbounded: ${line}`);
  }
});

test('videoUrl is scheme-checked like videoFileUrl', () => {
  // videoFileUrl was checked and videoUrl was not, two lines apart, though
  // both end up in the markup of a public profile.
  const src = fs.readFileSync(
    path.join(__dirname, '..', 'src', 'controllers', 'authController.js'), 'utf8');
  const line = src.split('\n').find(l => l.includes('changes.videoUrl ='));
  assert.ok(line, 'the videoUrl assignment is gone');
  const near = src.slice(src.indexOf(line), src.indexOf(line) + 200);
  assert.match(near, /https\?:/, 'videoUrl is stored without a scheme check');
});
