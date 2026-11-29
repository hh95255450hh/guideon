const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const PUBLIC = path.join(__dirname, '..', 'public');
const APP = fs.readFileSync(path.join(__dirname, '..', 'src', 'app.js'), 'utf8');

const EVENTS = 'click|dblclick|change|input|submit|keyup|keydown|keypress|focus|blur|mouseover|mouseenter|mouseleave';
const INLINE = new RegExp('\\son(' + EVENTS + ')=(["\'])', 'g');

/** The pages app.js serves with script-src-attr 'none'. */
function strictPages() {
  const block = APP.slice(APP.indexOf('const CSP_STRICT_PAGES'), APP.indexOf(']);', APP.indexOf('const CSP_STRICT_PAGES')));
  return [...block.matchAll(/'([^']+)'/g)].map(m => m[1])
    .filter(p => p.endsWith('.html'))
    .map(p => p.replace(/^\//, ''));
}

test('csp: a page served script-src-attr none has no inline handlers left', () => {
  for (const page of strictPages()) {
    const file = path.join(PUBLIC, page);
    assert.ok(fs.existsSync(file), `CSP_STRICT_PAGES lists ${page}, which does not exist`);
    const src = fs.readFileSync(file, 'utf8');
    const found = [...src.matchAll(INLINE)].map(m => m[0].trim());
    assert.deepStrictEqual(found, [],
      `${page} is served with script-src-attr 'none' but still has inline handlers — they will silently stop working`);
  }
});

test('csp: every data-act name on a converted page is registered', () => {
  // The one real regression risk of the conversion: markup points at a handler
  // name that nothing registers, and the control is simply dead. This checks
  // names written into template literals too, which no amount of loading the
  // page in a browser would reach without being signed in.
  for (const page of strictPages()) {
    const src = fs.readFileSync(path.join(PUBLIC, page), 'utf8');
    const used = new Set([...src.matchAll(/data-act-[a-z]+="([^"]+)"/g)].map(m => m[1]));
    const registered = new Set([...src.matchAll(/gdAction\(\s*["']([^"']+)["']/g)].map(m => m[1]));
    const orphans = [...used].filter(u => !registered.has(u));
    assert.deepStrictEqual(orphans, [],
      `${page}: these controls are wired to handlers nothing registers`);
  }
});

test('csp: a converted page loads the delegation runtime', () => {
  for (const page of strictPages()) {
    const src = fs.readFileSync(path.join(PUBLIC, page), 'utf8');
    if (!/data-act-/.test(src)) continue;   // a page may simply have had none
    assert.ok(/gd-actions\.js/.test(src),
      `${page} uses data-act-* but never loads gd-actions.js, so nothing is bound`);
  }
});

test('csp: the directive is set to none, not merely removed', () => {
  // Deleting script-src-attr does NOT block inline handlers — CSP falls back
  // to script-src, which still allows 'unsafe-inline'.
  assert.ok(/script-src-attr 'none'/.test(APP),
    "the override must set script-src-attr to 'none'");
  assert.ok(/scriptSrcAttr:\s*\[/.test(APP),
    'the base policy must keep declaring scriptSrcAttr while pages are still being converted');
});

test('csp: progress is visible — how much of the site is still exempt', () => {
  const pages = fs.readdirSync(PUBLIC).filter(f => f.endsWith('.html'));
  const strict = new Set(strictPages());
  let remaining = 0;
  const worst = [];
  for (const p of pages) {
    if (strict.has(p)) continue;
    const n = [...fs.readFileSync(path.join(PUBLIC, p), 'utf8').matchAll(INLINE)].length;
    remaining += n;
    if (n) worst.push([n, p]);
  }
  worst.sort((a, b) => b[0] - a[0]);
  console.log(`      inline handlers still to convert: ${remaining} across ${worst.length} pages`);
  console.log('      largest: ' + worst.slice(0, 5).map(([n, p]) => `${p} (${n})`).join(', '));
  // Not an assertion on the count — this test documents the remaining work so
  // it cannot quietly stall. It fails only if the work goes backwards.
  assert.ok(strict.size > 0, 'no page has been converted yet');
});
