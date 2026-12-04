const test = require('node:test');
const assert = require('node:assert');
const { destinationFAQ } = require('../src/routes/seoLanding');

/**
 * The "best time to visit" answer carried a Salalah caveat on EVERY place
 * page, in both languages. The Ibri page therefore told readers about
 * Salalah's khareef monsoon — wrong, and on a page about a town 800 km away.
 *
 * It is also the kind of mistake nothing would have caught: the page renders,
 * returns 200 and reads fluently. Only the content is false.
 */

const IBRI = { en: 'Ibri', ar: 'عبري', region: 'Ad Dhahirah' };
const SALALAH = { en: 'Salalah', ar: 'صلالة', region: 'Dhofar' };
const MIRBAT = { en: 'Mirbat', ar: 'مرباط', region: 'Dhofar' };

for (const lang of ['ar', 'en']) {
  test(`${lang}: khareef is mentioned only where it happens`, () => {
    const KHAREEF = /khareef|الخريف/i;
    const away = destinationFAQ(IBRI, lang).map(f => f.a).join(' ');
    assert.ok(!KHAREEF.test(away),
      `the ${lang} Ibri page talks about khareef: ${away}`);

    for (const place of [SALALAH, MIRBAT]) {
      const here = destinationFAQ(place, lang).map(f => f.a).join(' ');
      assert.ok(KHAREEF.test(here),
        `the ${lang} ${place.en} page should mention khareef`);
    }
  });

  test(`${lang}: every destination still gets three real answers`, () => {
    // Calling it is the point: the Dhofar check was briefly declared above
    // the `nm` it reads, which the module loading cleanly did not reveal —
    // it would have thrown on the first request to any place page.
    for (const place of [IBRI, SALALAH, MIRBAT]) {
      const faqs = destinationFAQ(place, lang);
      assert.strictEqual(faqs.length, 3, `${place.en} has ${faqs.length} answers`);
      for (const f of faqs) {
        assert.ok(f.q && f.q.length > 10, `weak question: ${f.q}`);
        assert.ok(f.a && f.a.length > 60, `weak answer: ${f.a}`);
        assert.ok(!/undefined|null|NaN/.test(f.q + f.a), `placeholder leaked: ${f.a}`);
      }
    }
  });
}

test('the landing pages load the icon font they now use', () => {
  // The emoji sweep covered public/, so a magnifying glass and a star emoji
  // survived in these server-rendered pages. Replacing them with Bootstrap
  // Icons is only correct if the stylesheet is actually linked.
  const fs = require('fs');
  const path = require('path');
  const src = fs.readFileSync(
    path.join(__dirname, '..', 'src', 'routes', 'seoLanding.js'), 'utf8');
  const icons = [...src.matchAll(/class="bi bi-([a-z0-9-]+)"/g)].map(m => m[1]);
  assert.ok(icons.length, 'no icons here — did the emoji come back?');
  assert.match(src, /vendor\/bootstrap-icons\/bootstrap-icons\.min\.css/,
    'these pages use bi-* classes without linking the icon stylesheet');

  const css = fs.readFileSync(path.join(__dirname, '..', 'public', 'vendor',
    'bootstrap-icons', 'bootstrap-icons.min.css'), 'utf8');
  for (const name of icons) {
    assert.ok(css.includes(`.bi-${name}::before`),
      `bi-${name} is not in the font and renders as nothing`);
  }

  const emoji = /[\u{1F300}-\u{1FAFF}\u{2600}-\u{26FF}\u{2B00}-\u{2BFF}]/u;
  for (const line of src.split(/\r?\n/)) {
    if (/^\s*(\/\/|\*)/.test(line)) continue;   // a comment may quote one
    assert.ok(!emoji.test(line), `emoji left in a rendered string: ${line.trim().slice(0, 90)}`);
  }
});

const GUIDES = [
  { languages: ['Arabic', 'English'], pricePerDay: 35, isMinistryLicensed: true },
  { languages: ['Arabic', 'German'], pricePerDay: 60 },
  { languages: [], pricePerDay: 0 },
];

for (const lang of ['ar', 'en']) {
  test(`${lang}: the guide questions are answered from the guides on the page`, () => {
    const withGuides = destinationFAQ(IBRI, lang, GUIDES).map(f => f.a).join(' ');
    // Three guides, one licensed, rates 35 and 60 — the third has no rate and
    // must not drag the range to zero.
    assert.match(withGuides, /3/, 'the guide count is missing');
    assert.match(withGuides, /35\.000/);
    assert.match(withGuides, /60\.000/);
    assert.ok(!/\b0\.000/.test(withGuides),
      `a guide with no rate pulled the range to zero: ${withGuides}`);
    assert.match(withGuides, /German/);
  });

  test(`${lang}: a place with no guides yet claims nothing`, () => {
    const none = destinationFAQ(IBRI, lang, []);
    const text = none.map(f => f.q + ' ' + f.a).join(' ');
    assert.ok(!/\b0\b/.test(text), `it claims a count of zero: ${text}`);
    assert.ok(!/OMR|ر\.ع/.test(text), `it quotes a price with no guides: ${text}`);
    // And the three standing answers are still there.
    assert.strictEqual(none.length, 3);
    // Calling it with nothing at all must not throw either.
    assert.strictEqual(destinationFAQ(IBRI, lang).length, 3);
  });
}

test('the Arabic answers count the way Arabic counts', () => {
  // Arabic does not count the way a template literal does. One guide is
  // "مرشد واحد موثّق" with no numeral, two take the dual (مرشدان … يغطّيان),
  // three to ten take "مرشدين موثّقين", and only eleven and up take the
  // singular accusative "مرشدًا موثّقًا". Writing "3 مرشدًا" on every place
  // page is wrong in the first line of the answer, and no word count shows it.
  const place = { en: 'Ibri', ar: 'عبري' };
  const make = n => Array.from({ length: n },
    () => ({ languages: ['العربية'], pricePerDay: 30, isMinistryLicensed: true }));
  const answer = n => destinationFAQ(place, 'ar', make(n)).map(f => f.a).join(' ');

  const one = answer(1);
  assert.match(one, /مرشد واحد موثّق يغطّي/);
  assert.match(one, /وهو مرخّص/, 'one guide cannot be "among them"');
  assert.match(one, /ويرشد بـ/);
  assert.ok(!/^1 |\s1 مرشد/.test(one), `the numeral 1 is written out: ${one}`);

  assert.match(answer(2), /مرشدان موثّقان يغطّيان/);
  assert.match(answer(2), /ويرشدان/);
  assert.match(answer(5), /5 مرشدين موثّقين يغطّون/);
  assert.match(answer(15), /15 مرشدًا موثّقًا يغطّون/);
});
