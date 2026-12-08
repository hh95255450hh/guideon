const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const read = p => fs.readFileSync(path.join(root, p), 'utf8');

/**
 * One review per booking.
 *
 * submitReview refuses a second review by reading first and inserting after.
 * Two requests that arrive together both read "no review yet" and both insert
 * — a double tap on a slow connection is enough. The damage is not the extra
 * row: submitReview recomputes the provider's stored rating from every review
 * afterwards, so one tourist would be counted twice in that average and in
 * totalReviews, and again for the tour package.
 *
 * Migration 058 adds the unique index that actually stops it; the controller
 * turns the collision into the same 409 the read-check gives, and returns
 * before the rating is recomputed.
 */

test('migration 058 makes bookingId unique', () => {
  const sql = read('database/migrations/058_reviews_one_per_booking.sql');
  assert.match(sql, /CREATE UNIQUE INDEX IF NOT EXISTS uq_reviews_bookingId/);
  assert.match(sql, /ON reviews \("bookingId"\)/);
  // Partial, so rows not tied to a booking are left alone.
  assert.match(sql, /WHERE "bookingId" IS NOT NULL/);
});

test('migration 058 records itself in schema_migrations', () => {
  // CLAUDE.md: every migration from 057 on must end with this INSERT, or the
  // tracking table drifts from what is actually applied.
  const sql = read('database/migrations/058_reviews_one_per_booking.sql');
  assert.match(sql, /INSERT INTO schema_migrations \(version, filename, applied_by\)/);
  assert.match(sql, /VALUES \(58, '058_reviews_one_per_booking\.sql'/);
  assert.match(sql, /ON CONFLICT \(version\) DO NOTHING/);
});

test('a losing race answers 409, not 500', () => {
  const src = read('src/controllers/reviewController.js');
  const i = src.indexOf('await insertReviewSafe(review)');
  assert.ok(i > 0, 'the insert is gone');
  const around = src.slice(i - 400, i + 900);
  assert.match(around, /23505/, 'the unique violation is not caught');
  assert.match(around, /status\(409\)/, 'the collision does not answer 409');
  // Bilingual, like every other user-facing error in this codebase.
  assert.match(around, /لقد قيّمت هذا الحجز بالفعل/);
});

test('the duplicate returns before the rating is recomputed', () => {
  const src = read('src/controllers/reviewController.js');
  const insertAt = src.indexOf('await insertReviewSafe(review)');
  const recomputeAt = src.indexOf("reviews.findAllByField('guideId'");
  assert.ok(recomputeAt > insertAt,
    'the rating is recomputed before the insert — a duplicate would still count');
  const between = src.slice(insertAt, recomputeAt);
  assert.match(between, /return res\.status\(409\)/,
    'nothing returns on the duplicate path, so the average would double-count');
});

test('the read-then-write check is still there', () => {
  // The index is the backstop, not the replacement: the check gives the clean
  // 409 in the ordinary case without relying on an error path.
  const src = read('src/controllers/reviewController.js');
  assert.match(src, /reviews\.findByField\('bookingId', bookingId\)/);
  assert.match(src, /already reviewed this booking/);
});
