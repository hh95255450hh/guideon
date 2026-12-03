const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const LINKS = JSON.parse(fs.readFileSync(
  path.join(ROOT, 'public', '.well-known', 'assetlinks.json'), 'utf8'));
const MANIFEST = fs.readFileSync(
  path.join(ROOT, 'mobile', 'android', 'app', 'src', 'main', 'AndroidManifest.xml'), 'utf8');
const NGINX = fs.readFileSync(path.join(ROOT, 'deploy', 'nginx.conf'), 'utf8');

/**
 * Play reported two failing deep links and the cause was not in the app at all.
 *
 * The manifest asks Android to verify guideon.om and www.guideon.om, and both
 * checks were failing:
 *
 *   1. assetlinks.json carried the UPLOAD key's fingerprint, not the one Play
 *      re-signs the app with. Play Console prints the required value under
 *      App integrity → App signing; it is the only one that verifies.
 *   2. www answered the site-wide 301 to the apex, and the App Links verifier
 *      does not follow redirects, so that host could never verify.
 *
 * Neither needs a new app build — the file and the vhost are the whole fix.
 */

// Play Console → App integrity → App signing, "App signing key certificate".
const PLAY_SIGNING_SHA256 =
  '4F:34:3F:00:50:35:CC:5D:EC:23:A7:45:FD:F8:CD:DF:E0:31:69:6B:C3:35:B7:6E:AE:9A:75:84:12:1A:73:5A';

const entry = LINKS.find(e => e.target.package_name === 'om.guideon.guideon');

test('app links: the shipped package is declared', () => {
  assert.ok(entry, 'om.guideon.guideon must be in assetlinks.json');
  assert.deepStrictEqual(entry.relation, ['delegate_permission/common.handle_all_urls']);
  assert.strictEqual(entry.target.namespace, 'android_app');
});

test("app links: Play's app-signing fingerprint is present", () => {
  // The upload key may also be listed (useful for locally built APKs), but
  // without this one every guideon.om link opens in the browser instead.
  assert.ok(entry.target.sha256_cert_fingerprints.includes(PLAY_SIGNING_SHA256),
    'assetlinks.json must carry the key Play re-signs the app with');
});

test('app links: every fingerprint is a well-formed SHA-256', () => {
  for (const e of LINKS) {
    for (const fp of e.target.sha256_cert_fingerprints) {
      assert.match(fp, /^([0-9A-F]{2}:){31}[0-9A-F]{2}$/,
        `${e.target.package_name}: ${fp} is not 32 colon-separated hex bytes`);
    }
  }
});

test('app links: every host the manifest verifies can serve the file unredirected', () => {
  const hosts = [...MANIFEST.matchAll(/android:host="([^"]+)"/g)].map(m => m[1]);
  assert.ok(hosts.includes('guideon.om'), 'manifest should still claim the apex');
  if (hosts.includes('www.guideon.om')) {
    // www redirects everything else to the apex; the verifier won't follow it.
    assert.match(NGINX, /location = \/\.well-known\/assetlinks\.json/,
      'www must serve assetlinks.json in place, or drop www from the manifest');
  }
});

test('app links: the manifest actually asks Android to verify', () => {
  assert.match(MANIFEST, /android:autoVerify="true"/,
    'without autoVerify the file is never fetched and links open in the browser');
});
