const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const PUBLIC = path.join(__dirname, '..', 'public');
const SRC = fs.readFileSync(path.join(PUBLIC, 'js', 'gd-app-banner.js'), 'utf8');

/**
 * The banner exists because the Play listing converts well (33%) but almost
 * nobody reaches it — 9 visitors in a month against a far busier website.
 *
 * The failure that would actually embarrass us is showing "install our app"
 * to somebody who is already inside the app, since it displays guideon.om in
 * a WebView. These tests pin the guards that prevent it.
 */

test('install banner: never shows inside our own app', () => {
  assert.match(SRC, /window\.GUIDEON_APP/,
    'must honour the flag the app sets on the page');
  assert.match(SRC, /\\bwv\\b/,
    'must detect Android WebView by its user-agent token, for builds that predate the flag');
  assert.match(SRC, /display-mode: standalone/,
    'must stay away when the site is already installed as a PWA');
});

test('install banner: Android only', () => {
  // The iOS app is not released; offering it would send people nowhere.
  assert.match(SRC, /\/Android\/i\.test/);
});

test('install banner: stays out of the way mid-task', () => {
  for (const p of ['/checkout', '/login', '/register', '/two-factor']) {
    assert.ok(SRC.includes(`'${p}'`), `must not interrupt ${p}`);
  }
});

test('install banner: a dismissal sticks, and blocked storage does not break the page', () => {
  assert.match(SRC, /localStorage\.setItem\(KEY/);
  const guard = SRC.slice(SRC.indexOf('function shouldShow'), SRC.indexOf('function dismiss'));
  assert.match(guard, /try\s*\{[\s\S]*catch/,
    'localStorage throws in a private window — the check must swallow that and simply not show');
});

test('install banner: no inline handler, per the site CSP', () => {
  // script-src-attr is 'none' site-wide; an inline onclick here would be a
  // close button that silently does nothing.
  const EVENTS = 'click|change|input|submit|keyup|keydown|focus|blur|load|error';
  const inline = new RegExp('\\son(?:' + EVENTS + ')=', 'g');
  const code = SRC.replace(/\/\*[\s\S]*?\*\//g, ' ')
    .split('\n').filter(l => !l.trim().startsWith('//') && !l.trim().startsWith('*')).join('\n');
  assert.deepStrictEqual([...code.matchAll(inline)].map(m => m[0].trim()), []);
  assert.match(SRC, /data-act-click="gdAppBannerClose"/);
  assert.match(SRC, /gdAction\('gdAppBannerClose'/);
});

test('install banner: the Play link is tagged so the traffic is attributable', () => {
  assert.match(SRC, /utm_source=guideon\.om/,
    'without a utm tag there is no way to tell whether this banner did anything');
  assert.match(SRC, /id=om\.guideon\.guideon/);
});

test('install banner: every page loads it, and the cache version was bumped', () => {
  const widgets = fs.readFileSync(path.join(PUBLIC, 'js', 'common-widgets.js'), 'utf8');
  assert.match(widgets, /gd-app-banner\.js/, 'common-widgets must inject the banner');
  assert.match(widgets, /loadAppBanner\(\);/, 'and actually call it on page load');

  // Editing a shared script without bumping ?v= leaves every browser on the
  // old copy — the trap CLAUDE.md documents.
  const pages = fs.readdirSync(PUBLIC).filter(f => f.endsWith('.html'));
  const versions = new Set();
  for (const p of pages) {
    const m = fs.readFileSync(path.join(PUBLIC, p), 'utf8').match(/common-widgets\.js\?v=(\d+)/);
    if (m) versions.add(m[1]);
  }
  assert.strictEqual(versions.size, 1,
    `pages disagree on the common-widgets version (${[...versions].join(', ')}) — they would cache two copies`);
  assert.ok(Number([...versions][0]) >= 38, 'bump ?v= after changing common-widgets.js');
});

test('install banner: the app sets the flag it relies on', () => {
  const webTab = fs.readFileSync(
    path.join(__dirname, '..', 'mobile', 'lib', 'widgets', 'web_tab.dart'), 'utf8');
  assert.match(webTab, /window\.GUIDEON_APP = true/);
  assert.match(webTab, /_markAsApp\(\);/, 'and calls it once the page has loaded');
});

test("install banner: the entrance does not depend on requestAnimationFrame", () => {
  // rAF does not run in a background tab, so a page opened in one kept the
  // banner parked off-screen until the tab was focused. Caught live.
  // The comment explaining the choice names rAF, so read the code only.
  const code = SRC.replace(/\/\*[\s\S]*?\*\//g, ' ')
    .split('\n').filter(l => !l.trim().startsWith('//') && !l.trim().startsWith('*')).join('\n');
  assert.ok(!/requestAnimationFrame/.test(code),
    'use a forced reflow, not rAF, to start the entrance transition');
  assert.match(code, /getBoundingClientRect\(\)/);
});

test("install banner: waits for the cookie notice to be answered", () => {
  // Both are fixed to the bottom of the screen and a first-time visitor gets
  // both at once. The cookie notice is a legal one and goes first. Caught by
  // looking at the rendered page, not by reading the code.
  assert.match(SRC, /guideon-cookie-consent-v1/,
    "must not stack on top of the cookie bar");
});

test("install banner: clears the sites own bottom bar", () => {
  // The site pins a Plan My Trip bar to the bottom on phones. At bottom:12px
  // this banner landed exactly behind it: correctly positioned and entirely
  // invisible. Measured, not hard-coded, and retried because that bar is
  // injected by another script that may load later.
  assert.match(SRC, /gd-nav-bottom-cta/);
  assert.match(SRC, /clearOfBottomBar/);
});
