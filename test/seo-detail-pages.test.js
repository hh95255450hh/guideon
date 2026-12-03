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
  const start = SEO.indexOf(`async function ${fnName}(`);
  assert.ok(start > -1, `${fnName} must exist`);
  const next = SEO.indexOf('async function ', start + 10);
  return SEO.slice(start, next === -1 ? undefined : next);
}

test('guide profiles: the meta function server-renders a body', () => {
  const fn = bodyOf('guideMeta');
  assert.match(fn, /jsonld: \[jsonld, breadcrumb\], body/,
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
      assert.ok(/esc\(|summary/.test(v),
        `${fnName}: ${v} goes into HTML without esc()`);
    }
  }
  // and the summary itself builds every interpolation through esc()
  const g = bodyOf('guideMeta');
  const summary = g.slice(g.indexOf('const summary'), g.indexOf('const body'));
  for (const m of summary.matchAll(/\$\{([^}]+)\}/g)) {
    assert.match(m[1], /esc\(|facts\.join/, `unescaped interpolation: ${m[1]}`);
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
    assert.match(m[1], /esc\(/, `unescaped interpolation: ${m[1]}`);
  }
});
