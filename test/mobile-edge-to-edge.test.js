const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const mobile = path.join(__dirname, '..', 'mobile');
const read = p => fs.readFileSync(path.join(mobile, p), 'utf8');

/**
 * Edge-to-edge (Android 15 / API 35).
 *
 * Play Console flagged production 1.1.0 (versionCode 139) with "the
 * edge-to-edge feature may not be enabled for all your users". Android 15
 * draws every app behind the status and navigation bars and ignores
 * attempts to colour them; an app that does not opt in gets a compatibility
 * letterbox, and one that opts in without insetting its own content shows
 * the page sliding under the clock.
 *
 * So the fix is two halves, and half of it is worse than neither:
 *   1. opt in explicitly, so Android 10-14 behaves the same as 15, and
 *   2. inset every surface that is not already inset by an AppBar.
 *
 * These assertions pin both halves. They are source checks, not widget
 * tests — the Flutter toolchain is not installed on the deploy host, and
 * the npm suite gates the deploy.
 */

test('the app opts into edge-to-edge explicitly', () => {
  const src = read('lib/main.dart');
  assert.match(src, /SystemChrome\.setEnabledSystemUIMode\(SystemUiMode\.edgeToEdge\)/,
    'main() no longer opts in — Android 15 will letterbox the app');
  // Transparent bars, or the opt-in shows as black bands over our content.
  assert.match(src, /statusBarColor:\s*Colors\.transparent/);
  assert.match(src, /systemNavigationBarColor:\s*Colors\.transparent/);
  // Android 10+ otherwise paints its own scrim behind the gesture bar.
  assert.match(src, /systemNavigationBarContrastEnforced:\s*false/);
});

test('nobody re-adds the Android 15 opt-OUT flag', () => {
  for (const f of ['android/app/src/main/res/values/styles.xml',
                   'android/app/src/main/res/values-night/styles.xml']) {
    assert.ok(!/windowOptOutEdgeToEdgeEnforcement/.test(read(f)),
      `${f} opts out of edge-to-edge — Google removes that escape hatch in a ` +
      'later release, and Play Console flags it meanwhile');
  }
});

test('the web shell insets itself from the status bar', () => {
  const src = read('lib/screens/home_shell.dart');
  const i = src.indexOf('body: SafeArea(');
  assert.ok(i > 0, 'the tab body is no longer inset — guideon.om\'s header ' +
    'will render underneath the clock');
  // bottom:false is deliberate: the nav bar below carries its own SafeArea,
  // and insetting twice leaves a white strip above it.
  assert.match(src.slice(i, i + 120), /bottom:\s*false/);
  assert.match(src, /bottomNavigationBar:[\s\S]{0,400}SafeArea\(/,
    'the bottom nav no longer clears the gesture bar');
});

test('the pop-up web sheet clears the gesture bar', () => {
  const src = read('lib/widgets/web_sheet.dart');
  // top:false — the AppBar already covers the status bar there.
  assert.match(src, /SafeArea\(\s*top:\s*false,\s*child:\s*WebViewWidget/,
    'the sheet\'s page footer (and the Paymob pay button) would sit under ' +
    'the gesture bar');
});

test('status-bar icons stay visible over the dark AppBars', () => {
  const src = read('lib/theme/app_theme.dart');
  // The AppBars are teal / dark navy. With a transparent status bar the icons
  // must be forced light or the clock renders dark-on-dark and disappears.
  assert.match(src, /statusBarIconBrightness:\s*Brightness\.light/);
  const overlays = src.match(/systemOverlayStyle:\s*_barsOverDarkAppBar/g) || [];
  assert.strictEqual(overlays.length, 2,
    'both the light and the dark AppBarTheme need the overlay style');
});

test('every full-screen scroller pads for the gesture bar', () => {
  const files = ['lib/screens/guide_detail_screen.dart',
                 'lib/screens/trip_planner_screen.dart',
                 'lib/screens/login_screen.dart',
                 'lib/screens/search_screen.dart'];
  for (const f of files) {
    assert.match(read(f), /MediaQuery\.of\(context\)\.padding\.bottom/,
      `${f}: its last row would sit under the gesture bar`);
  }
  for (const f of ['lib/screens/account_screen.dart',
                   'lib/screens/bookings_screen.dart']) {
    assert.match(read(f), /SafeArea\(\s*top:\s*false,/, `${f} is not inset`);
  }
});
