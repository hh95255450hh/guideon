const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const LANDING = fs.readFileSync(path.join(ROOT, 'src', 'routes', 'seoLanding.js'), 'utf8');
const SEO = fs.readFileSync(path.join(ROOT, 'src', 'middleware', 'seoMeta.js'), 'utf8');
const REGIONS = JSON.parse(fs.readFileSync(path.join(ROOT, 'public', 'data', 'regions.json'), 'utf8'));

/**
 * A sweep of all 241 sitemap URLs found 84 with under 900 characters of
 * readable text. Nothing was broken — the content was real, there was just
 * very little of it, which is what puts pages in "crawled, currently not
 * indexed". The fix adds facts the pages already hold, never filler.
 */

test('combo pages state the facts of the guides they list', () => {
  assert.match(LANDING, /function comboFacts/);
  assert.match(LANDING, /\$\{comboFacts\(matches, place, cat, lang\)\}/,
    'defined but not rendered would change nothing');
});

test('combo facts are derived, never hardcoded prose', () => {
  const fn = LANDING.slice(LANDING.indexOf('function comboFacts'), LANDING.indexOf('function comboFAQ'));
  for (const field of ['pricePerDay', 'languages', 'isMinistryLicensed', 'rating', 'specialisations']) {
    assert.ok(fn.includes(field), `comboFacts should use ${field} from the listed guides`);
  }
  // A page with no guides must add nothing at all rather than empty headings.
  assert.match(fn, /if \(!n\) return "";/);
  assert.match(fn, /if \(!rows\.length\) return "";/);
});

test('free-text language fields are split before being listed', () => {
  // Guides type "العربية ، إنجليزي" as a single entry; printed raw it reads
  // as one language and dedupes wrongly.
  const fn = LANDING.slice(LANDING.indexOf('function comboFacts'), LANDING.indexOf('function comboFAQ'));
  assert.match(fn, /split\(\/\[,،\]\//, 'must split on the Arabic comma too');
});

test('combo FAQ answers carry the page own numbers', () => {
  const fn = LANDING.slice(LANDING.indexOf('function comboFAQ'));
  assert.match(fn.slice(0, 3000), /\$\{n\}/, 'the answers must differ per page');
  assert.match(fn.slice(0, 3000), /priceAnswer/);
});

test('FAQPage schema is emitted only when there is something to answer about', () => {
  assert.match(LANDING, /comboFaqs\.length \? \[\{[\s\S]{0,200}'FAQPage'/,
    'an FAQPage of boilerplate risks a manual action');
  assert.match(LANDING, /const comboFaqs = n \? comboFAQ\(/,
    'no guides on the page means no FAQ');
});

test('every escaped value in comboFacts goes through esc()', () => {
  const fn = LANDING.slice(LANDING.indexOf('function comboFacts'), LANDING.indexOf('function comboFAQ'));
  // Guide-supplied strings: languages and specialisations.
  assert.match(fn, /esc\(langs\.join/);
  assert.match(fn, /esc\(specs\.join/);
});

test('region pages name their sites in readable text', () => {
  const fn = SEO.slice(SEO.indexOf('async function regionMeta'));
  const body = fn.slice(fn.indexOf('const body = ['), fn.indexOf('return {'));
  assert.match(body, /landmarks\.slice\(0, 24\)/,
    'the sites were only ever in the JSON-LD, not on the page');
  // Both names per site now, each escaped inside chip().
  assert.match(body, /chip\(l\.name_en \|\| l\.name_ar/);
});

test('the regions file really holds those sites', () => {
  const arr = Array.isArray(REGIONS) ? REGIONS : REGIONS.regions;
  assert.ok(arr.length >= 11);
  const withSites = arr.filter(r => Array.isArray(r.landmarks) && r.landmarks.length);
  assert.ok(withSites.length >= 8,
    `only ${withSites.length} regions have landmarks — the fix would be empty for the rest`);
});

test('landing pages no longer pin their own asset versions', () => {
  // They shipped common-widgets.js?v=14 while the site was on v=40.
  assert.match(LANDING, /ASSET_V\.widgets/);
  assert.match(LANDING, /ASSET_V\.style/);
  // Scan the code only: the comment above the fix names the old v=14 on
  // purpose, and a scanner that reads its own explanation as a violation is
  // the same trap that blocked clean pages in the inline-handler sweep.
  const code = LANDING.replace(/\/\*[\s\S]*?\*\//g, ' ')
    .split('\n').filter(l => !l.trim().startsWith('//')).join('\n');
  assert.ok(!/common-widgets\.js\?v=\d+/.test(code),
    'a literal version here drifts silently — it is not in public/*.html');
  assert.ok(!/style\.css\?v=\d+/.test(code));
});

/**
 * Second pass. The combo pages were enriched first; the category hubs
 * (/tours/:category) and the per-place company pages were left at ~870-920
 * characters because comboFacts required both a place and a category. Both
 * arguments are now optional, so the hubs reuse the same derived facts
 * instead of growing a second copy of them.
 */

test('comboFacts works with only one facet', () => {
  const fn = LANDING.slice(LANDING.indexOf('function comboFacts'), LANDING.indexOf('function comboFAQ'));
  assert.match(fn, /place \? \(ar \? place\.ar : place\.en\) : ""/);
  assert.match(fn, /cat \? \(ar \? cat\.ar : cat\.en\) : ""/);
  // and the heading must not read "What to know about  tours in " when one is absent
  assert.match(fn, /scopeAr/);
  assert.match(fn, /scopeEn/);
});

test('category hubs render the facts and the FAQ', () => {
  const fn = LANDING.slice(LANDING.indexOf('async function renderCategory'), LANDING.indexOf('const MIN_COMBO'));
  assert.match(fn, /\$\{comboFacts\(matches, null, cat, lang\)\}/);
  assert.match(fn, /const catFaqs = n \? comboFAQ\(matches, null, cat, lang\) : \[\];/);
  assert.match(fn, /catFaqs\.length \? \[\{[\s\S]{0,200}'FAQPage'/);
});

test('company pages state facts from company fields, not guide fields', () => {
  const fn = LANDING.slice(LANDING.indexOf('function companyFacts'), LANDING.indexOf('function companyFAQ'));
  // A company row has no pricePerDay — printing OMR 0 per day would be a lie.
  assert.ok(!fn.includes('pricePerDay'), 'companies have no daily rate on the row');
  for (const field of ['isVerified', 'rating', 'totalReviews', 'city', 'languages']) {
    assert.ok(fn.includes(field), `companyFacts should use ${field}`);
  }
  assert.match(fn, /split\(\/\[,،\]\//, 'free-text city and language fields must be split');
  assert.match(fn, /if \(!n\) return "";/);
  assert.match(fn, /if \(!rows\.length\) return "";/);
  assert.match(fn, /esc\(cities\.join/);
  assert.match(fn, /esc\(langs\.join/);
});

test('company pages render their facts and FAQ', () => {
  const fn = LANDING.slice(LANDING.indexOf('async function renderCompanies'));
  assert.match(fn, /\$\{companyFacts\(matches, place, lang\)\}/);
  assert.match(fn, /const companyFaqs = n \? companyFAQ\(matches, place, lang\) : \[\];/);
  assert.match(fn, /companyFaqs\.length \? \[\{[\s\S]{0,200}'FAQPage'/);
});

test('quiet regions get a counted breakdown of what is actually there', () => {
  const fn = SEO.slice(SEO.indexOf('async function regionMeta'));
  // Counted off landmark.type, never asserted: a region whose landmarks carry
  // no recognised type must add no sentence at all.
  assert.match(fn, /const counts = \{\};/);
  assert.match(fn, /const mix = parts\.length/);
  assert.match(fn, /\['rIntro2', esc\(mix\)\]/);
});

test('the page has somewhere to put that sentence', () => {
  const html = fs.readFileSync(path.join(ROOT, 'public', 'region.html'), 'utf8');
  assert.match(html, /id="rIntro2"/,
    'a body entry for an id that does not exist renders nothing');
});

test('both site names are escaped', () => {
  const fn = SEO.slice(SEO.indexOf('async function regionMeta'));
  assert.match(fn, /const chip = \(en, ar\) =>[\s\S]{0,200}esc\(en\)[\s\S]{0,100}esc\(ar\)/);
});

test('no site-type label contains "and"', () => {
  // The sentence joins its last two parts with "and", so a label that already
  // contains one reads as a mistake: "2 towns and cities and 2 forts".
  const fn = SEO.slice(SEO.indexOf('const TYPE_EN'), SEO.indexOf('const counts'));
  const code = fn.split('\n').filter(l => !l.trim().startsWith('//')).join('\n');
  const labels = [...code.matchAll(/"([^"]+)"/g)].map(m => m[1]);
  assert.ok(labels.length > 20, 'the table should still be there');
  for (const l of labels) assert.ok(!/\band\b/.test(l), `"${l}" contains and`);
});
