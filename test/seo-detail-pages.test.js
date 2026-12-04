const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const SEO = fs.readFileSync(path.join(ROOT, 'src', 'middleware', 'seoMeta.js'), 'utf8');
const GUIDE_HTML = fs.readFileSync(path.join(ROOT, 'public', 'guide-profile.html'), 'utf8');
const TOUR_HTML = fs.readFileSync(path.join(ROOT, 'public', 'tour-package.html'), 'utf8');

/**
 * Search Console reported every crawled guide profile as a Soft 404. The meta
 * tags were already right; the body was not. Without the page's script a
 * crawler saw a spinner ("Loading guide profile…"), a hidden "Guide not found"
 * and an em-dash where every field should be — an error page, to Google. None
 * of the guide profiles were indexed, which is the entire product.
 */

function bodyOf(fnName) {
  // Not every helper is async — tourFacts and tourFAQ are plain functions —
  // so look for either form and stop at whichever declaration comes next.
  let start = SEO.indexOf(`async function ${fnName}(`);
  if (start === -1) start = SEO.indexOf(`function ${fnName}(`);
  assert.ok(start > -1, `${fnName} must exist`);
  const ends = [SEO.indexOf('\nasync function ', start + 10),
    SEO.indexOf('\nfunction ', start + 10)].filter(i => i > -1);
  return SEO.slice(start, ends.length ? Math.min(...ends) : undefined);
}

test('guide profiles: the meta function server-renders a body', () => {
  const fn = bodyOf('guideMeta');
  // The guide profiles now carry an FAQPage next to the Person schema, so
  // pin the presence of a body rather than the exact schema list.
  assert.match(fn, /jsonld: \[jsonld, breadcrumb(?:, faqLd)?\], body/,
    'guideMeta must return a body, not meta tags alone');
});

test('guide profiles: the summary goes where a crawler can see it', () => {
  // #pageContent carries d-none until the script runs, so content placed there
  // is invisible to a crawler that does not execute JS. #loadingState is not.
  assert.match(GUIDE_HTML, /id="pageContent" class="d-none"/,
    'if this stops being hidden, the choice below can be revisited');
  const fn = bodyOf('guideMeta');
  assert.match(fn, /\['loadingState',/,
    'the summary must land in a container that is visible from the first byte');
  assert.ok(!/\['pageContent',/.test(fn),
    'filling the hidden container would leave the Soft 404 exactly as it was');
});

test('guide profiles: the name and bio reach their own containers too', () => {
  const fn = bodyOf('guideMeta');
  for (const id of ['pName', 'breadcrumbName', 'pBio']) {
    assert.ok(fn.includes(`['${id}',`), `missing ${id}`);
    assert.match(GUIDE_HTML, new RegExp(`id="${id}"`), `${id} is not in the page any more`);
  }
});

test('tour pages: the title container says "Loading..." until this fills it', () => {
  assert.match(TOUR_HTML, /id="pkgTitle"[^>]*>Loading\.\.\./,
    'the placeholder this fix exists for is gone — re-check the fix');
  const fn = bodyOf('tourMeta');
  assert.match(fn, /\['pkgTitle',/);
  assert.match(fn, /\['pkgDescription',/);
  assert.match(TOUR_HTML, /id="pkgDescription"/);
});

test('seo bodies: every injected value is escaped', () => {
  // These are provider-controlled strings going into markup.
  for (const fnName of ['guideMeta', 'tourMeta']) {
    const fn = bodyOf(fnName);
    const injected = [...fn.matchAll(/\['[a-zA-Z]+',\s*([^\]]+)\]/g)].map(m => m[1].trim());
    assert.ok(injected.length, `${fnName} injects nothing`);
    for (const v of injected) {
      // `summary`, `tourFacts(p)` and `faqHtml` are builders that escape at
      // source; the assertions below check each one's own interpolations, so
      // the guard is not loosened by naming them here.
      assert.ok(/esc\(|summary|tourFacts\(|faqHtml/.test(v),
        `${fnName}: ${v} goes into HTML without esc()`);
    }
  }

  // tourFacts and tourFAQ build the tour page's prose and its questions out
  // of provider-supplied fields, so every interpolation in them must escape.
  // Numbers are already coerced with Number()/parseFloat and cannot carry
  // markup, and `kind` is one of two hard-coded words, so those are allowed
  // by name. Anything else has to pass through esc().
  const NUM = /^\$?\{?\s*(?:price|child|max|days|kind|rate|revs|books|d|h|m)(?:\.toFixed\([13]\))?\s*\}?$/;
  for (const fnName of ['tourFacts', 'tourFAQ', 'guideFacts', 'guideFAQ']) {
    const fn = bodyOf(fnName);
    assert.ok(fn.length > 100, `${fnName} is missing`);
    for (const m of fn.matchAll(/\$\{([^{}]+)\}/g)) {
      const e = m[1].trim();
      if (NUM.test(e)) continue;
      // A bare identifier is fine when its own declaration escaped it —
      // `const nm = esc(g.fullName || 'this guide')`.
      if (/^[a-z_$][\w$]*$/i.test(e)
          && new RegExp(`const\\s+${e}\\s*=[^;]*esc\\(`).test(fn)) continue;
      // A condition that only ever yields hard-coded strings carries no user
      // data: `p.pricing_mode === 'x' ? ', charged per person' : ''`.
      const branches = e.split('?')[1];
      if (branches && /^\s*(?:'[^']*'|"[^"]*")\s*:\s*(?:'[^']*'|"[^"]*")\s*$/.test(branches)) continue;
      assert.match(e, /esc\(|\.map\(esc\)|sentences\.join|qa\.map/,
        `${fnName}: unescaped interpolation: ${e}`);
    }
  }
  // and the summary itself builds every interpolation through esc()
  const g = bodyOf('guideMeta');
  const summary = g.slice(g.indexOf('const summary'), g.indexOf('const body'));
  for (const m of summary.matchAll(/\$\{([^}]+)\}/g)) {
    // guideFacts and guideFAQ escape at source; the loop above checks each of
    // their own interpolations, so naming them here does not loosen anything.
    // guideFacts and guideFAQ escape at source; the loop above checks each of
    // their own interpolations, so naming them here does not loosen anything.
    // `q` and `a` are the already-escaped pair destructured out of guideFAQ.
    if (/^[qa]$/.test(m[1].trim()) && /guideFAQ\(g\)\.map\(\(\[q, a\]\)/.test(summary)) continue;
    assert.match(m[1], /esc\(|facts\.join|guideFacts\(|guideFAQ\(/,
      `unescaped interpolation: ${m[1]}`);
  }
});

test('a missing entity still returns a real 404, not a soft one', () => {
  assert.match(SEO, /res\.status\(404\)/);
});

test('company profiles: the summary is not hidden behind d-none either', () => {
  const COMPANY_HTML = fs.readFileSync(path.join(ROOT, 'public', 'company-profile.html'), 'utf8');
  // cName/cDescription live inside #pageContent, which is hidden until the
  // script runs — filling only those left the crawler reading "جارٍ تحميل".
  assert.match(COMPANY_HTML, /id="pageContent" class="d-none"/);
  const fn = bodyOf('companyMeta');
  assert.match(fn, /\['loadingState', summary\]/);
  const summary = fn.slice(fn.indexOf('const summary'), fn.indexOf('const body'));
  for (const m of summary.matchAll(/\$\{([^}]+)\}/g)) {
    // companyProfileFacts/FAQ escape at source, and `q`/`a` are the pair
    // destructured out of the already-escaped FAQ list.
    if (/^[qa]$/.test(m[1].trim())) continue;
    assert.match(m[1], /esc\(|companyProfileFacts\(|companyProfileFAQ\(/,
      `unescaped interpolation: ${m[1]}`);
  }
});

test('the company builders escape every interpolation of their own', () => {
  for (const fnName of ['companyProfileFacts', 'companyProfileFAQ']) {
    const fn = bodyOf(fnName);
    assert.ok(fn.length > 100, `${fnName} is missing`);
    for (const m of fn.matchAll(/\$\{([^{}]+)\}/g)) {
      const e = m[1].trim();
      // Counts are coerced with Number() and cannot carry markup.
      if (/^(?:rate|revs|books|pkgs|founded)(?:\.toFixed\(1\))?$/.test(e)) continue;
      if (/^[a-z_$][\w$]*$/i.test(e)
          && new RegExp(`const\\s+${e}\\s*=[^;]*esc\\(`).test(fn)) continue;
      const branches = e.split('?')[1];
      if (branches && /^\s*(?:'[^']*'|"[^"]*")\s*:\s*(?:'[^']*'|"[^"]*")\s*$/.test(branches)) continue;
      assert.match(e, /esc\(|\.map\(esc\)|out\.join|qa\.map/,
        `${fnName}: unescaped interpolation: ${e}`);
    }
  }
});

test('hreflang never claims two languages live at the same URL', () => {
  // The home page declared hreflang en AND ar both pointing at https://guideon.om/.
  // hreflang means "same content, DIFFERENT url for this language", and /ar/ is
  // a 404 — the home page switches language in the browser at one URL. That
  // contradiction is how a page ends up as "duplicate, Google chose a different
  // canonical".
  const fs2 = require('fs');
  const dir = path.join(ROOT, 'public');
  const offenders = [];
  for (const f of fs2.readdirSync(dir).filter(x => x.endsWith('.html'))) {
    const s = fs2.readFileSync(path.join(dir, f), 'utf8');
    const en = (s.match(/hreflang="en" href="([^"]+)"/) || [])[1];
    const ar = (s.match(/hreflang="ar" href="([^"]+)"/) || [])[1];
    if (en && ar && en === ar) offenders.push(`${f} -> ${en}`);
  }
  assert.deepStrictEqual(offenders, []);
});

test('the landing pages keep their real hreflang pair', () => {
  // Those DO have distinct /ar/ URLs, so removing the pair there would be wrong.
  const landing = fs.readFileSync(path.join(ROOT, 'src', 'routes', 'seoLanding.js'), 'utf8');
  assert.match(landing, /hreflang="ar" href="\$\{esc\(arUrl\)\}"/);
  assert.match(landing, /hreflang="en" href="\$\{esc\(enUrl\)\}"/);
});

/**
 * The tag-name capture in injectBody used [a-z]+, which cannot match a tag
 * with a digit in it. `<h1 id="pName">` captured "h", the back-reference
 * looked for `</h>`, the regex never matched, and the pair was skipped with a
 * console.warn nobody read. Three containers were affected, all of them
 * headings: the <h1> on every guide profile (which therefore shipped reading
 * "—"), the <h1> on every tour package, and #hAbout on the region pages.
 */
test('injectBody can fill a heading container', () => {
  const SEOSRC = fs.readFileSync(path.join(__dirname, '..', 'src', 'middleware', 'seoMeta.js'), 'utf8');
  assert.match(SEOSRC, /<\(\[a-z\]\[a-z0-9\]\*\)/,
    'the tag-name capture must allow a digit, or h1-h6 never match');
  assert.ok(!/<\(\[a-z\]\+\)\[\^>\]\*\\bid=/.test(SEOSRC),
    'the old digitless pattern must be gone');
});

test('every heading container named by a body actually matches', () => {
  const B = String.fromCharCode(92); // backslash
  const pairs = [
    ['guide-profile.html', 'pName'],
    ['tour-package.html', 'pkgTitle'],
    ['region.html', 'hAbout'],
  ];
  for (const [file, id] of pairs) {
    const html = fs.readFileSync(path.join(__dirname, '..', 'public', file), 'utf8');
    const re = new RegExp('(<([a-z][a-z0-9]*)[^>]*' + B + 'bid="' + id + '"[^>]*>)([' + B + 's' + B + 'S]*?)(</' + B + '2>)', 'i');
    assert.ok(re.test(html), `#${id} in ${file} must be matchable or the h1 ships empty`);
  }
});

test('the detail pages do not overwrite the server-rendered title', () => {
  // Every one of these set document.title to a shorter title of its own —
  // "Name — Guideon" instead of "Name — Tour Guide in Nizwa | Guideon".
  // Google renders the page, so the client's title is the indexed one: the
  // server-rendered title was thrown away a moment after it arrived, on
  // exactly the pages it was written for.
  assert.match(SEO, /<meta name="x-seo-title" content="1">/,
    'seoMeta must mark the pages whose title it rendered');
  for (const page of ['tour-package.html', 'guide-profile.html',
    'company-profile.html', 'region.html']) {
    const s = fs.readFileSync(path.join(ROOT, 'public', page), 'utf8');
    for (const m of s.matchAll(/^.*\bdocument\.title\s*=.*$/gm)) {
      assert.match(m[0], /x-seo-title/,
        `${page} overwrites the title unconditionally: ${m[0].trim().slice(0, 90)}`);
    }
  }
});
