const test = require('node:test');
const assert = require('node:assert');
const seo = require('../src/middleware/seoMeta');

/**
 * These builders fill the guide profiles and the tour pages. If one of them
 * throws, seoMeta catches it and serves the un-rendered page — so the thin
 * version simply comes back and nothing goes red. That is how the <h1> bug
 * lived for weeks, and how guideFAQ was briefly called while its definition
 * had not been written to disk at all.
 *
 * Reading the module does not exercise them. These tests call them.
 */

const FULL_GUIDE = {
  fullName: 'Adil Said Alwahaibi',
  bio: 'A Muscat-based guide with fifteen years in the Hajar mountains and a '
     + 'particular love of the old falaj systems around Birkat al Mouz.',
  destinations: ['Muscat', 'Nizwa'],
  languages: ['Arabic', 'English'],
  specialisations: ['Heritage sites', 'Mountain trekking'],
  pricePerDay: 45,
  rating: 4.8,
  totalReviews: 12,
  totalBookings: 20,
  isVerified: true,
  isMinistryLicensed: true,
};

// The guide that exposed the weak-description problem: a 43-character bio,
// one destination, one language, no price, no reviews.
const BARE_GUIDE = {
  fullName: 'علي هلال مبارك المقبالي',
  bio: 'مرشد سياحي في ولايه نزوى وبتحديد حاره العقر',
  destinations: ['نزوى'],
  languages: ['العربيه'],
  specialisations: ['المواقع التراثيه في ولايه نزوى'],
  pricePerDay: 0,
  rating: 0,
  totalReviews: 0,
  isVerified: true,
};

const EMPTY_GUIDE = { fullName: 'No Fields At All' };

const FULL_TOUR = {
  title: 'Nizwa fort and the Friday souq',
  destination: 'Nizwa',
  duration_hours: 8,
  max_group_size: 7,
  price_adult: 80,
  price_child: 25,
  languages: ['Arabic', 'English'],
  includes: ['Transport', 'Entry tickets'],
  excludes: ['Lunch'],
  highlights: ['Nizwa fort', 'The livestock market'],
  itinerary: [{}, {}],
  meeting_point: 'Nizwa fort car park',
  cancellation_policy: 'flexible',
  difficulty: 'easy',
  providerType: 'guide',
};
const EMPTY_TOUR = { title: 'A tour with nothing filled in' };

test('guideFacts works for a full row, a bare one and an empty one', () => {
  for (const g of [FULL_GUIDE, BARE_GUIDE, EMPTY_GUIDE]) {
    const s = seo._guideFacts(g);
    assert.ok(s.length > 80, `too short for ${g.fullName}: ${s}`);
    assert.ok(!/undefined|NaN|\[object/.test(s), `placeholder leaked: ${s}`);
    assert.ok(s.includes(g.fullName), 'the guide is not named');
  }
});

test('guideFacts never invents a figure that is not in the row', () => {
  const bare = seo._guideFacts(BARE_GUIDE);
  // pricePerDay is 0 and there are no reviews, so neither may be stated.
  assert.ok(!/day rate/i.test(bare), `a rate appeared from nowhere: ${bare}`);
  assert.ok(!/out of 5/.test(bare), `a rating appeared from nowhere: ${bare}`);
  assert.match(bare, /new to the platform/, 'should say it has no reviews yet');

  const full = seo._guideFacts(FULL_GUIDE);
  assert.match(full, /45\.000 OMR/);
  assert.match(full, /4\.8 out of 5 across 12 reviews/);
  assert.match(full, /Ministry of Heritage and Tourism licence/);
});

test('guideFacts does not claim a licence the guide does not hold', () => {
  assert.ok(!/licence/i.test(seo._guideFacts(BARE_GUIDE)),
    'a guide without isMinistryLicensed must not be described as licensed');
});

test('guideFAQ answers only what the row can answer', () => {
  const bare = seo._guideFAQ(BARE_GUIDE);
  assert.ok(bare.length >= 2, 'too few questions');
  for (const [q, a] of bare) {
    assert.ok(q.endsWith('?'), `not a question: ${q}`);
    // "In نزوى." is a complete answer in eight characters.
    assert.ok(a.trim().length > 5, `empty answer to ${q}`);
    assert.ok(!/undefined|NaN/.test(q + a), `placeholder leaked: ${a}`);
  }
  assert.ok(!bare.some(([q]) => /how much/i.test(q)),
    'a guide with no day rate must not be asked how much a day costs');
  assert.ok(seo._guideFAQ(FULL_GUIDE).some(([q]) => /how much/i.test(q)));
});

test('a one-line bio is topped up, a full one is left alone', () => {
  const tail = 'Book this verified local guide on Guideon.';
  const padded = seo._padDescription(BARE_GUIDE.bio, tail);
  assert.ok(padded.startsWith(BARE_GUIDE.bio), 'the guide\'s own words come first');
  assert.ok(padded.length >= 50, `still too short for a search result: ${padded.length}`);

  const kept = seo._padDescription(FULL_GUIDE.bio, tail);
  assert.ok(!kept.includes(tail), 'a bio long enough on its own must not be padded');
  assert.ok(kept.length <= 200);

  // No bio at all: the tail stands alone rather than leading with a space.
  const none = seo._padDescription('', tail);
  assert.strictEqual(none, tail);
});

test('tourFacts and tourFAQ survive a row with almost nothing in it', () => {
  for (const p of [FULL_TOUR, EMPTY_TOUR]) {
    const s = seo._tourFacts(p);
    assert.ok(s.length > 60, `too short: ${s}`);
    assert.ok(!/undefined|NaN|\[object/.test(s), `placeholder leaked: ${s}`);
    for (const [q, a] of seo._tourFAQ(p)) {
      assert.ok(q.endsWith('?'), `not a question: ${q}`);
      assert.ok(!/undefined|NaN/.test(q + a), `placeholder leaked: ${a}`);
    }
  }
  const full = seo._tourFacts(FULL_TOUR);
  assert.match(full, /80\.000 OMR/);
  assert.match(full, /up to 7 people/);
  assert.match(full, /8 hours/);
  assert.match(full, /Not included: Lunch/);
  // A one-day tour must not be described as an itinerary "over 1 days".
  assert.ok(!/over 1 days/.test(seo._tourFacts({ ...FULL_TOUR, itinerary: [{}] })));
});

test('a provider name with markup in it cannot reach the page as markup', () => {
  const nasty = '<img src=x onerror=alert(1)>';
  const s = seo._guideFacts({ ...FULL_GUIDE, fullName: nasty, destinations: [nasty] });
  assert.ok(!s.includes('<img'), `unescaped markup in the facts: ${s}`);
  const q = seo._guideFAQ({ ...FULL_GUIDE, fullName: nasty }).map(x => x.join(' ')).join(' ');
  assert.ok(!q.includes('<img'), `unescaped markup in the questions: ${q}`);
  const t = seo._tourFacts({ ...FULL_TOUR, meeting_point: nasty, destination: nasty });
  assert.ok(!t.includes('<img'), `unescaped markup in the tour facts: ${t}`);
});

test('a short description is padded in the language it was written in', () => {
  // The first live check of padDescription produced one description in two
  // languages: "مرشد سياحي في ولايه نزوى … Book أشرف …, a verified local tour
  // guide in نزوى on Guideon". It reads as broken to exactly the reader it is
  // aimed at, and Google shows it to them verbatim.
  const seoMod = require('../src/middleware/seoMeta');
  const AR = /[\u0600-\u06FF]/;
  const src = require('fs').readFileSync(
    require('path').join(__dirname, '..', 'src', 'middleware', 'seoMeta.js'), 'utf8');
  // Every place that pads a provider-written description goes through
  // describe(own, ar, en), which picks the tail by script.
  assert.match(src, /function describe\(own, ar, en\)/);
  const pads = [...src.matchAll(/(?<!function )padDescription\(/g)].length;
  assert.strictEqual(pads, 1,
    'padDescription should be called once, by describe() — otherwise a call site can pick the wrong language');
  for (const name of ['g.bio', 'c.companyDescription', 'p.description']) {
    assert.ok(src.includes(`describe(${name}`), `${name} is not padded through describe()`);
  }
  // And the helper itself picks by script.
  assert.ok(AR.test(seoMod._padDescription('نص قصير', 'نهاية عربية')));
});

// ── injectBody: nesting ───────────────────────────────────────────────────
const inject = require('../src/middleware/seoMeta')._injectBody;

test('injectBody replaces a nested container whole, not up to the first </div>', () => {
  // #loadingState on the guide profiles holds two nested divs. The old lazy
  // regex stopped at the SPINNER's </div>, so "Loading guide profile…" was
  // left stranded outside the container. The page hides #loadingState when
  // the profile arrives — but that div was no longer inside it, so every
  // visitor read "Loading guide profile…" above a fully loaded profile, and
  // the crawler read the same skeleton phrase the server-rendering existed
  // to remove.
  const html = '<body><div id="loadingState" class="t">'
    + '<div class="spinner"></div>'
    + '<div data-i18n="gp_loading">Loading guide profile…</div>'
    + '</div><p>after</p></body>';
  const out = inject(html, [['loadingState', '<p>SUMMARY</p>']]);
  assert.ok(!/Loading guide profile/.test(out), `the skeleton text survived:\n${out}`);
  assert.ok(!/spinner/.test(out), 'the spinner survived');
  assert.match(out, /<div id="loadingState" class="t"><p>SUMMARY<\/p><\/div><p>after<\/p>/);
});

test('injectBody fills a heading whose tag name has a digit in it', () => {
  // `[a-z]+` read `<h1 id="pName">` as tag "h" and looked for `</h>`, so every
  // heading container was skipped — silently, with a console.warn nobody read.
  const out = inject('<h1 id="pName">—</h1>', [['pName', 'Adil Said Alwahaibi']]);
  assert.strictEqual(out, '<h1 id="pName">Adil Said Alwahaibi</h1>');
  const h2 = inject('<h2 id="hAbout">x</h2>', [['hAbout', 'About Muscat']]);
  assert.strictEqual(h2, '<h2 id="hAbout">About Muscat</h2>');
});

test('injectBody leaves the page alone when it cannot find a balanced container', () => {
  const html = '<div id="nope">unclosed';
  assert.strictEqual(inject(html, [['nope', 'X']]), html);
  const missing = '<div id="other">y</div>';
  assert.strictEqual(inject(missing, [['absent', 'X']]), missing);
});

test('injectBody is not confused by a void tag inside the container', () => {
  const html = '<div id="c"><img src="a.png"><div><br></div></div>';
  assert.strictEqual(inject(html, [['c', 'Z']]), '<div id="c">Z</div>');
});

// ── company profiles ──────────────────────────────────────────────────────
const FULL_CO = {
  companyName: 'دروب عمان للسياحة',
  companyDescription: 'شركة سياحة عُمانية تقدّم رحلات يومية ومخصّصة.',
  companyDestinations: ['مسقط', 'نزوى'],
  companyServices: ['رحلات يومية', 'نقل'],
  companyRegNo: '664465',
  foundedYear: 2019,
  isVerified: true,
  rating: 4.6,
  totalReviews: 5,
  totalBookings: 9,
  packages: [{}, {}, {}],
};
const BARE_CO = { companyName: 'A Company With Nothing Filled In' };

test('companyProfileFacts states only what the company row holds', () => {
  const full = seo._companyProfileFacts(FULL_CO);
  assert.match(full, /commercial number 664465/);
  assert.match(full, /operating since 2019/);
  assert.match(full, /3 tours are published/);
  assert.match(full, /4\.6 out of 5 across 5 reviews/);

  const bare = seo._companyProfileFacts(BARE_CO);
  assert.ok(bare.length > 80, `too short: ${bare}`);
  assert.ok(!/commercial number/.test(bare), 'a registration number appeared from nowhere');
  assert.ok(!/operating since/.test(bare), 'a founding year appeared from nowhere');
  assert.ok(!/out of 5/.test(bare), 'a rating appeared from nowhere');
  for (const s of [full, bare]) {
    assert.ok(!/undefined|NaN|\[object/.test(s), `placeholder leaked: ${s}`);
  }
});

test('companyProfileFAQ asks nothing the row cannot answer', () => {
  const bare = seo._companyProfileFAQ(BARE_CO);
  assert.ok(!bare.some(([q]) => /registered company/.test(q)),
    'a company with no registration number must not be asked about one');
  assert.ok(bare.length >= 2);
  for (const [q, a] of [...bare, ...seo._companyProfileFAQ(FULL_CO)]) {
    assert.ok(q.endsWith('?'), `not a question: ${q}`);
    assert.ok(a.trim().length > 5, `empty answer to ${q}`);
    assert.ok(!/undefined|NaN/.test(q + a), `placeholder leaked: ${a}`);
  }
});

test('a company name with markup in it cannot reach the page as markup', () => {
  const nasty = '<img src=x onerror=alert(1)>';
  const s = seo._companyProfileFacts({ ...FULL_CO, companyName: nasty, companyRegNo: nasty });
  assert.ok(!s.includes('<img'), `unescaped markup: ${s}`);
  const q = seo._companyProfileFAQ({ ...FULL_CO, companyName: nasty })
    .map(x => x.join(' ')).join(' ');
  assert.ok(!q.includes('<img'), `unescaped markup: ${q}`);
});

// ── region pages ──────────────────────────────────────────────────────────
test('every region page answers its questions from its own row', async () => {
  // The quiet governorates stayed thin even after every site name went in:
  // Al Wusta reached the crawler as 184 words. The answers must come from
  // regions.json — a region with no recorded best_time must not be given one.
  const ids = ['buraimi', 'wusta', 'batinah-north', 'muscat'];
  for (const id of ids) {
    const m = await seo._regionMeta(id);
    assert.ok(m, `${id} has no meta`);
    const faq = m.body.find(b => b[0] === 'rFaq');
    assert.ok(faq && faq[1].length > 200, `${id} has no questions`);
    assert.ok(!/undefined|NaN|\[object/.test(faq[1]), `${id}: placeholder leaked`);
    // The FAQPage must be emitted alongside the TouristDestination schema.
    assert.ok(m.jsonld.some(j => j && j['@type'] === 'FAQPage'), `${id}: no FAQPage`);
  }
});

test('regionFAQ states nothing a thin region row does not hold', () => {
  const bare = { name_en: 'Nowhere' };
  const qa = seo._regionFAQ(bare, 'Nowhere', [], []);
  assert.ok(!qa.some(([q]) => /best time/i.test(q)),
    'a region with no best_time must not be asked when to visit');
  assert.ok(!qa.some(([q]) => /how many places/i.test(q)),
    'a region with no landmarks must not be given a site count');
  assert.ok(qa.length >= 2, 'the booking questions always apply');
  for (const [q, a] of qa) {
    assert.ok(q.endsWith('?'), `not a question: ${q}`);
    assert.ok(!/undefined|NaN/.test(q + a), `placeholder leaked: ${a}`);
  }
});

test('a region name with markup in it cannot reach the page as markup', () => {
  const nasty = '<img src=x onerror=alert(1)>';
  const qa = seo._regionFAQ({ best_time_en: nasty }, nasty,
    [{ name_en: nasty }], [nasty]);
  const all = qa.map(x => x.join(' ')).join(' ');
  assert.ok(!all.includes('<img'), `unescaped markup: ${all}`);
});
