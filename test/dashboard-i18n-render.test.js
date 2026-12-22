const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const read = p => fs.readFileSync(path.join(root, p), 'utf8');
const i18n  = read('public/js/i18n.js');
const guide = read('public/guide-dashboard.html');

/**
 * Three defects found while screenshotting the real dashboards for the
 * handbooks. None of them threw, which is why they survived: each one just
 * printed the wrong text and sat there.
 */

test('I18N is published on window, so the ready-guards actually fire', () => {
  // i18n.js declares `const I18N = {...}` at the top level of a CLASSIC
  // script. That binding lives in script scope, not on window — so
  // `window.I18N` was undefined, and every guard written as
  //   if (window.I18N && window.I18N.ready) await window.I18N.ready;
  // was silently falsy and awaited nothing. The pages carrying that guard
  // were never protected by it.
  assert.match(i18n, /^window\.I18N = I18N;$/m,
    'i18n.js no longer publishes I18N on window — every window.I18N guard goes dead again');

  // Everyone who guards this way depends on the line above.
  const guards = ['public/guide-profile.html', 'public/tour-package.html',
                  'public/guide-dashboard.html', 'public/tourist-dashboard.html',
                  'public/company-dashboard.html'];
  for (const f of guards) {
    assert.match(read(f), /window\.I18N && window\.I18N\.ready/,
      `${f} no longer waits for the language pack`);
  }
});

test('the dashboards wait for the language pack before painting', () => {
  // I18N.t() is a synchronous lookup that returns the KEY when the pack is
  // not in memory. The dashboards build most of their text in JS, and
  // apply() only repaints data-i18n attributes — so a key baked into
  // innerHTML stays there. Booking cards showed "persons_lbl" and
  // "full_day_lbl" to real users on a slow pack load.
  for (const [file, fn] of [['guide-dashboard', 'checkAuth'],
                            ['tourist-dashboard', 'checkAuth'],
                            ['company-dashboard', 'init']]) {
    const s = read(`public/${file}.html`);
    assert.match(s, new RegExp(`await window\\.I18N\\.ready[\\s\\S]{0,120}${fn}\\(\\)`),
      `${file}.html calls ${fn}() without awaiting I18N.ready`);
    assert.ok(!new RegExp(`^${fn}\\(\\);$`, 'm').test(s),
      `${file}.html still has a bare ${fn}() that races the pack load`);
  }
});

test('fmtDuration is defined once, so tour cards show a duration', () => {
  // guide-dashboard.html declared fmtDuration TWICE at top level: one taking
  // a tour object, one taking minutes. The later declaration won, so every
  // card in "My Tours" called the minutes version with an object, hit
  // Math.floor(object / 60) and printed "NaN ساعة" where the duration goes.
  const defs = guide.match(/function fmtDuration\b/g) || [];
  assert.strictEqual(defs.length, 1,
    `fmtDuration is declared ${defs.length} times — the last one silently wins`);

  // The slot formatter keeps its own name and is called by it.
  assert.match(guide, /function fmtSlotDuration\(min\)/);
  assert.match(guide, /fmtSlotDuration\(s\.durationMin\)/);

  // It must survive a non-number rather than render NaN.
  const body = /function fmtSlotDuration\(min\) \{[\s\S]*?\n\}/.exec(guide)[0];
  assert.match(body, /Number\.isFinite\(n\)/);
  // And be bilingual, like the rest of the product.
  assert.ok(!/' ساعة'|' دقيقة'/.test(body),
    'the slot duration hard-codes Arabic units');
  assert.match(body, /I18N\.t\('hour_short'\)/);
});

test('a verified provider with no licence number does not read "undefined"', () => {
  // 19 of the 49 verified providers have no licenceNumber on file. The badge
  // concatenated it unconditionally, so each of them saw
  // "✓ معتمد من الوزارة — الترخيص: undefined" under their own name.
  const m = /document\.getElementById\('guideVerified'\)\.textContent = [\s\S]*?;/.exec(guide);
  assert.ok(m, 'the verified badge is gone');
  assert.match(m[0], /GUIDE\.licenceNumber\s*\n?\s*\?/,
    'the licence number is appended without checking that it exists');
});

test('the handbook screenshots come from the real pages, not redrawn mockups', () => {
  // The previous generator drew look-alike HTML by hand, and the drawing
  // drifted from the product: it documented a pricing model the API never
  // had and an availability panel that is really a tab inside a modal. The
  // capture harness serves public/ as-is instead.
  const cap = read('scripts/handbook/capture.js');
  assert.match(cap, /path\.join\(ROOT, 'public'\)/,
    'the capture harness no longer serves the real public/ directory');
  assert.match(cap, /tourTab = a0 =>/,
    'the tour-modal tabs are no longer driven by the page\'s own data-a0');

  // Role matters: /api/auth/me decides where a dashboard redirects, so
  // shooting the tourist dashboard as a guide quietly yields a second
  // picture of the guide dashboard.
  const fx = read('scripts/handbook/fixtures.js');
  assert.match(fx, /function setRole\(r\)/);
  assert.match(cap, /role: 'tourist'/);
});

test('both handbooks are built, linked, and small enough to open on a phone', () => {
  const guides = path.join(root, 'public', 'guides');
  const books = [
    ['guideon-handbook.pdf',         ['guide-dashboard', 'company-dashboard']],
    ['guideon-handbook-tourist.pdf', ['tourist-dashboard']],
    // The combined book is for sharing and printing, so nothing links it
    // from a dashboard — each dashboard gets the half that concerns it.
    ['guideon-handbook-full.pdf',     []],
    ['guideon-handbook-guide-mobile.pdf', []],
  ];
  for (const [file, pages] of books) {
    const p = path.join(guides, file);
    assert.ok(fs.existsSync(p), `${file} is missing — run scripts/handbook/build.js`);
    const mb = fs.statSync(p).size / 1048576;
    // The traveller book first came to 25 MB because the 2x PNG captures
    // were embedded raw. These are read on phones; keep them encoded.
    assert.ok(mb < 8, `${file} is ${mb.toFixed(1)} MB — re-encode the screenshots`);
    for (const page of pages) {
      assert.match(read(`public/${page}.html`), new RegExp(`/guides/${file.replace('.', '\\.')}`),
        `${page}.html does not link ${file}`);
    }
  }
});

test('the handbook HTML is assembled after the screenshots are encoded', () => {
  // The document used to be built at module load, before the encoder had
  // filled its cache, so every shotFor() returned '' and a book shipped
  // with no pictures at all — while still reporting a plausible size.
  const b = read('scripts/handbook/build.js');
  assert.match(b, /const buildHtml = \(\) =>/,
    'the document is a top-level constant again; it will be built before prepareShots()');
  assert.match(b, /await prepareShots\(\);/);
  assert.ok(b.indexOf('await prepareShots()') < b.indexOf('buildHtml()'),
    'prepareShots must run before the document is assembled');
});

test('the combined book carries both parts, under one cover', () => {
  const b = read('scripts/handbook/build.js');
  assert.match(b, /BOOKS\.combined = \{/);
  // Both halves come from the same content files as the standalone books,
  // so a correction lands in all three rather than drifting between them.
  assert.match(b, /\{ file: '\.\/content',\s/);
  assert.match(b, /\{ file: '\.\/content-tourist',\s/);
  assert.match(b, /sec\.divider/, 'part divider pages are gone');
  // Assert the relationship, not a page count: a hard number would fail on
  // every new chapter without catching anything.
  const prov = require(path.join(root, 'scripts/handbook/content')).length;
  const tour = require(path.join(root, 'scripts/handbook/content-tourist')).length;
  assert.ok(prov > 0 && tour > 0, 'one of the content files is empty');
  // Every chapter of both books must be reachable from the combined one.
  for (const f of ['./content', './content-tourist'])
    assert.ok(b.includes(`file: '${f}'`), `the combined book drops ${f}`);
});

test('the phone edition is one Arabic column on a phone-shaped page', () => {
  const b = read('scripts/handbook/build.js');
  assert.match(b, /BOOKS\.guide_mobile = \{/);
  assert.match(b, /lang: 'ar'/, 'the phone edition must be single-language');
  // A4 would defeat the point: the whole reason it exists is that a guide
  // opens it on a phone and should not have to pinch.
  assert.match(b, /pageW: '108mm'/);
  assert.ok(!/pageW: '210mm'/.test(b), 'the phone page is A4-wide again');
  // It renders from ./content, so a correction to the provider book reaches
  // it too rather than leaving the WhatsApp copy stale.
  assert.match(b, /BOOKS\.guide_mobile = \{ file: '\.\/content',/);
  assert.match(b, /if \(BOOK\.lang\)/, 'the single-column branch is gone');
});

test('the page count is read from the PDF, not assumed', () => {
  // It used to print SECTIONS.length + 1, which was true by construction and
  // would have kept saying "20 pages" even if a page had silently wrapped.
  const b = read('scripts/handbook/build.js');
  assert.match(b, /Type\\s\*\\\/Page/, 'the page count is assumed again');
  assert.ok(!/pages: \$\{SECTIONS\.length \+ 1\}/.test(b));
});

test('every section screenshot named in either book exists', () => {
  const shots = path.join(root, 'scripts', 'handbook', 'shots');
  for (const book of ['content', 'content-tourist']) {
    for (const sec of require(path.join(root, 'scripts', 'handbook', book))) {
      if (!sec.shot) continue;
      for (const lang of ['ar', 'en']) {
        assert.ok(fs.existsSync(path.join(shots, `${sec.shot}-${lang}.png`)),
          `${book}: section "${sec.id}" wants ${sec.shot}-${lang}.png, which is not captured`);
      }
    }
  }
});
