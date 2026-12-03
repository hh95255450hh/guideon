const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const PUBLIC = path.join(__dirname, '..', 'public');
const NAVBAR = fs.readFileSync(path.join(PUBLIC, 'js', 'gd-navbar.js'), 'utf8');
const WIDGETS = fs.readFileSync(path.join(PUBLIC, 'js', 'common-widgets.js'), 'utf8');

/**
 * The navbar paired logo-nav.png — which is the FULL lockup, pin and the word
 * "Guideon" set in navy — with a white <span>Guideon</span>. Every page on the
 * site therefore read "Guideon Guideon", and the image's own wordmark was navy
 * on the navy bar, so it showed as a grey ghost rather than as branding.
 */

test('the navbar uses the mark, not the full lockup', () => {
  const brand = NAVBAR.slice(NAVBAR.indexOf('class="gd-nav-brand"'));
  const tag = brand.slice(0, brand.indexOf('</a>'));
  assert.match(tag, /src="\/logo-mark\.png"/);
  assert.ok(!/src="\/logo-nav\.png"/.test(tag),
    'logo-nav.png carries its own "Guideon" and would duplicate the span');
  assert.match(tag, /<span>Guideon<\/span>/, 'the readable white wordmark stays');
});

test('the mark file exists and is only the pin', () => {
  const p = path.join(PUBLIC, 'logo-mark.png');
  assert.ok(fs.existsSync(p), 'logo-mark.png is missing — the navbar would show a broken image');
  // Cropped at the gutter the artwork already has: 52x72 against the lockup's 182x72.
  const size = fs.statSync(p).size;
  assert.ok(size > 500 && size < 60000, `unexpected size ${size}`);
});

test('the original lockup is kept', () => {
  // It is the right asset elsewhere (light backgrounds, emails, the store).
  assert.ok(fs.existsSync(path.join(PUBLIC, 'logo-nav.png')));
});

test('the image is decorative, so the brand is not announced twice', () => {
  // The <span> already gives the accessible name; alt text here would make a
  // screen reader read "Guideon Guideon" exactly as the eye saw it.
  const brand = NAVBAR.slice(NAVBAR.indexOf('class="gd-nav-brand"'));
  const tag = brand.slice(0, brand.indexOf('</a>'));
  assert.match(tag, /alt=""/);
  assert.match(tag, /aria-hidden="true"/);
});

test('the navbar cache version was bumped with it', () => {
  // common-widgets injects gd-navbar by URL; without a bump every browser
  // keeps the old copy and the duplicate stays on screen.
  const m = WIDGETS.match(/gd-navbar\.js\?v=(\d+)/);
  assert.ok(m, 'common-widgets must load gd-navbar with a version');
  assert.ok(Number(m[1]) >= 23, `bump gd-navbar ?v= past 22 (found ${m[1]})`);
});
