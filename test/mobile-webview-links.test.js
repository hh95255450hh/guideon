const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const WEB_TAB = fs.readFileSync(
  path.join(__dirname, '..', 'mobile', 'lib', 'widgets', 'web_tab.dart'), 'utf8');

/**
 * The app is a WebView shell around guideon.om, and Android WebView can only
 * load http/https. Every tel:, mailto:, whatsapp: or sms: link ended at a raw
 * ERR_UNKNOWN_URL_SCHEME page — and those links sit in the footer that
 * common-widgets.js puts on EVERY page, so every contact button in the whole
 * app was a dead end. There is no Flutter toolchain in CI, so these pin the
 * shape of the fix rather than its behaviour.
 */

test('webview: non-web schemes are handed to the OS, not loaded in the page', () => {
  assert.match(WEB_TAB, /onNavigationRequest:\s*_routeNavigation/,
    'the delegate must actually be wired, not just defined');
  assert.match(WEB_TAB, /NavigationDecision\.prevent/);
  assert.match(WEB_TAB, /launchUrl\(uri, mode: LaunchMode\.externalApplication\)/);
  assert.match(WEB_TAB, /import 'package:url_launcher\/url_launcher\.dart';/);
});

test('webview: https keeps loading in-page, so 3-D Secure does not break', () => {
  // Paymob redirects on to the bank's own page, whose host we cannot know in
  // advance. Sending that outside would drop the session mid-payment.
  assert.match(WEB_TAB, /uri\.scheme == 'http' \|\| uri\.scheme == 'https'/);
  assert.match(WEB_TAB, /if \(isWeb && !isWhatsAppWeb\) return NavigationDecision\.navigate;/);
});

test('webview: WhatsApp links open the installed app, not its web client', () => {
  assert.match(WEB_TAB, /uri\.host == 'wa\.me'/);
  assert.match(WEB_TAB, /uri\.host\.endsWith\('whatsapp\.com'\)/);
});

test('webview: a missing dialler or mail client must not crash the tab', () => {
  const fn = WEB_TAB.slice(WEB_TAB.indexOf('_routeNavigation(NavigationRequest'));
  assert.match(fn.slice(0, 1200), /try \{[\s\S]*catch/);
});

test('mobile: the version was bumped for this build', () => {
  const pub = fs.readFileSync(
    path.join(__dirname, '..', 'mobile', 'pubspec.yaml'), 'utf8');
  const m = pub.match(/^version:\s*(\d+)\.(\d+)\.(\d+)\+(\d+)/m);
  assert.ok(m, 'pubspec must carry a version');
  // Play rejects an upload whose build number is not higher than the last one.
  assert.ok(Number(m[4]) >= 18, `build number ${m[4]} must be above the shipped 17`);
});
