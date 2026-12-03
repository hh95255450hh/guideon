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
  assert.match(body, /esc\(nm\)/);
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
