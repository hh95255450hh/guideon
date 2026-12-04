const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const read = p => fs.readFileSync(path.join(root, p), 'utf8');
const guard = require('../src/middleware/uploadGuard');

/**
 * The self-hosted Supabase storage, both Postgres databases and the Rushd ERP
 * stack share one 50 GB volume. Measured 2026-12-05: 19 GB free, media bucket
 * 424 MB. Nothing bounded what one account could add.
 *
 * Images are self-limiting — storageService re-encodes every one to WebP
 * inside a preset ceiling, so a 25 MB phone photo lands as a few hundred KB.
 * Videos are stored exactly as uploaded, 50 MB each, publisher accounts only,
 * and nothing ever deletes them. About 380 of them fills the volume, which
 * stops Postgres for Guideon AND for Rushd, and recovery means clearing disk
 * by hand. The general 100-requests-a-minute API limiter does not bound a
 * total measured in gigabytes.
 */

function reset() {
  guard._state.day = guard._omanDay();
  guard._state.files = 0;
  guard._state.videoBytes = 0;
  guard._state.perUser.clear();
}

const req = (userId, size) => ({ session: { userId }, file: { size } });

test('the uncompressed video path has a per-account daily allowance', () => {
  reset();
  const max = guard.LIMITS.videosPerUserPerDay();
  assert.ok(max > 0 && max <= 20, `a daily video allowance of ${max} is not a limit`);

  for (let i = 0; i < max; i++) {
    assert.strictEqual(guard.chargeUpload(req('g1', 5 * guard.MB), 'video'), null,
      `video ${i + 1} was refused`);
  }
  const over = guard.chargeUpload(req('g1', 5 * guard.MB), 'video');
  assert.ok(over && over.status === 429, 'a provider can upload videos without limit');
  assert.match(over.body.message, /[؀-ۿ]/, 'the refusal is not bilingual');

  // Another provider is unaffected — this is a per-account allowance, not a
  // platform outage.
  assert.strictEqual(guard.chargeUpload(req('g2', 5 * guard.MB), 'video'), null);
});

test('the video allowance is by bytes as well as by count', () => {
  reset();
  // One account must not be able to spend the whole byte allowance under the
  // file count, by uploading a few very large clips.
  const big = 49 * guard.MB;
  let refused = null, n = 0;
  while (n < 50 && !refused) { refused = guard.chargeUpload(req('g3', big), 'video'); n++; }
  assert.ok(refused, 'large videos are never refused');
  assert.ok(guard._state.perUser.get('g3').videoBytes <= guard.LIMITS.videoBytesPerUser(),
    'an account went over its byte allowance');
});

test('no combination of accounts can fill the disk in a day', () => {
  reset();
  const big = 49 * guard.MB;
  for (let u = 0; u < 400; u++) {
    for (let i = 0; i < 10; i++) guard.chargeUpload(req('u' + u, big), 'video');
  }
  assert.ok(guard._state.videoBytes <= guard.LIMITS.videoBytesGlobal(),
    `${Math.round(guard._state.videoBytes / guard.MB)} MB got through the global ceiling`);
  // And that ceiling has to be small against the free space it protects.
  assert.ok(guard.LIMITS.videoBytesGlobal() <= 4096 * guard.MB,
    'the global video ceiling is larger than the headroom on the volume');
});

test('images are counted but not throttled like videos', () => {
  reset();
  // A provider photographing a tour uploads many images in a sitting; the
  // count is generous because every one is re-encoded small.
  const files = guard.LIMITS.filesPerUserPerDay();
  assert.ok(files >= 50, `a daily cap of ${files} files is too tight for real use`);
  for (let i = 0; i < files; i++) {
    assert.strictEqual(guard.chargeUpload(req('g4', 20 * guard.MB), 'image'), null,
      `image ${i + 1} was refused`);
  }
  assert.ok(guard.chargeUpload(req('g4', 1), 'image'), 'the file count is not enforced');
  // Images never touch the video byte budget.
  assert.strictEqual(guard._state.videoBytes, 0);
});

test('the counters roll over at midnight Oman time', () => {
  reset();
  for (let i = 0; i < 5; i++) guard.chargeUpload(req('g5', guard.MB), 'video');
  assert.ok(guard._state.files > 0);
  guard._state.day = '1999-01-01';
  guard._rollover(Date.now());
  assert.strictEqual(guard._state.files, 0, 'the counters never reset');
  assert.strictEqual(guard._state.videoBytes, 0);
  assert.strictEqual(guard._state.perUser.size, 0);
});

test('an unauthenticated or empty request is left to the handler', () => {
  reset();
  assert.strictEqual(guard.chargeUpload({ session: {}, file: { size: 1 } }, 'video'), null);
  assert.strictEqual(guard.chargeUpload({ session: { userId: 'x' } }, 'video'), null);
  assert.strictEqual(guard._state.files, 0, 'a request with no file was charged');
});

test('every upload endpoint is behind the quota', () => {
  const src = read('src/routes/upload.js');
  assert.match(src, /require\('\.\.\/middleware\/uploadGuard'\)/);
  const mounted = (src.match(/uploadQuota\('(image|video)'\)/g) || []);
  assert.strictEqual(mounted.length, 5,
    `${mounted.length} of the 5 upload endpoints carry the quota`);
  assert.ok(src.includes("uploadVid.single('video')), uploadQuota('video')"),
    'the video endpoint is not charged as a video');
  // It has to run AFTER multer, or req.file.size does not exist yet.
  assert.ok(!/uploadQuota\([^)]*\),\s*safeMulter/.test(src),
    'the quota runs before multer, so it sees no file');
});

test('a stored video URL is bounded and https-only', () => {
  const src = read('src/routes/upload.js');
  const i = src.indexOf("router.post('/video'");
  const body = src.slice(i, i + 1400);
  assert.ok(!/\^https\?:/.test(body), 'a plain http host is still accepted');
  assert.match(body, /slice\(0, 600\)/, 'the URL is stored with no length bound');
  // Both of the two URLs live in production pass the new shape — checked
  // before shipping, so no provider loses their video.
  const ok = /^(https:\/\/|\/)[^\s'"()\\]*$/;
  assert.ok(ok.test('https://guideon.om/storage/v1/object/public/media/homepage/guide-4a61c08f/90f32b0b-3cb1-4dfb-9d84-4f347ec425ff.mp4'));
  assert.ok(!ok.test('http://attacker.example/x.mp4'));
  assert.ok(!ok.test("https://x/a.mp4'); color:red"));
});
