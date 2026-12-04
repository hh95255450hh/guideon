const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const src = fs.readFileSync(
  path.join(__dirname, '..', 'src', 'controllers', 'reviewController.js'), 'utf8');

/**
 * The rating a tourist submits went straight into parseInt and from there into
 * the provider's STORED average, with no bounds anywhere. One request with
 * rating: 500 on a completed booking set that provider's rating to 500
 * permanently and put them first in every search sorted by rating — and a
 * non-numeric value made the average NaN, which wiped the rating instead.
 *
 * The booking checks around it were all correct (own booking, completed, not
 * already reviewed), so the exploit needed nothing but one real tour.
 */

test('a rating outside 1–5 is refused', () => {
  const i = src.indexOf('exports.submitReview');
  const body = src.slice(i, src.indexOf('exports.', i + 20));

  assert.ok(!/rating:\s*parseInt\(rating\)/.test(body),
    'the raw parseInt is back — the rating is unbounded again');
  assert.match(body, /Number\.isInteger\(stars\)/, 'no integer check');
  assert.match(body, /stars < 1 \|\| stars > 5/, 'no range check');
  // The check must come BEFORE the row is built, not after it is stored.
  assert.ok(body.indexOf('stars > 5') < body.indexOf('reviewId:'),
    'it validates after writing the review');
  assert.match(body, /status\(400\)/, 'it detects a bad rating but still saves it');

  // The comment had no cap either — an arbitrarily large body went into the row.
  assert.match(body, /String\(comment \|\| ''\)\.slice\(0, \d+\)/, 'the comment is uncapped');
});

test('the average ignores a bad row instead of being poisoned by it', () => {
  const { avgRating } = require('../src/controllers/reviewController');
  assert.strictEqual(typeof avgRating, 'function', 'avgRating is gone');

  assert.strictEqual(avgRating([{ rating: 5 }, { rating: 4 }]), 4.5);
  assert.strictEqual(avgRating([]), 0);
  assert.strictEqual(avgRating(null), 0);
  assert.strictEqual(avgRating(undefined), 0);

  // A row written before the bounds existed must not keep the provider at 500.
  assert.strictEqual(avgRating([{ rating: 500 }]), 5);
  assert.strictEqual(avgRating([{ rating: -20 }, { rating: 5 }]), 5,
    'a negative rating must be clamped, not averaged in');

  // And nothing may come back NaN, whatever the row holds.
  for (const bad of [[{ rating: 'x' }], [{ rating: null }], [{ rating: undefined }],
    [{}], [{ rating: NaN }], [null], [{ rating: {} }]]) {
    const out = avgRating(bad);
    assert.ok(Number.isFinite(out), `NaN from ${JSON.stringify(bad)}: ${out}`);
    assert.ok(out >= 0 && out <= 5, `out of range: ${out}`);
  }
  // One good row among the junk still counts.
  assert.strictEqual(avgRating([{ rating: 'x' }, { rating: 4 }]), 4);
});

test('every stored average goes through it', () => {
  // Three places recomputed an average by hand: the provider's rating, the
  // tour package's rating, and the one returned by GET /api/reviews/package.
  // All occurrences minus the one in the declaration itself.
  assert.strictEqual((src.match(/avgRating\(/g) || []).length - 1, 3,
    'an average is still being computed by hand somewhere');
  assert.ok(!/reduce\(\(s, r\) => s \+ r\.rating/.test(src),
    'a hand-rolled rating average is still in the file');
});
