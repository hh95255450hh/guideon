-- 058 — one review per booking, enforced by the database.
--
-- submitReview already refuses a second review, but it does it by reading
-- first and inserting after:
--
--   const existing = await reviews.findByField('bookingId', bookingId);
--   if (existing) return 409;
--   ... await insertReviewSafe(review);
--
-- Two requests that arrive together both read "no review yet" and both insert.
-- A double tap on a slow connection is enough. The consequence is not just a
-- duplicate row: submitReview recomputes the provider's stored rating from
-- every review afterwards, so one tourist's opinion would be counted twice in
-- that average and in totalReviews — and the same for the tour package.
--
-- Checked on production 2026-12-08 before adding this: 3 reviews across 3
-- distinct bookings, so there is nothing to clean up and the index builds.
-- If a future run of this file fails, duplicates exist; list them with
--   SELECT "bookingId", count(*) FROM reviews GROUP BY 1 HAVING count(*) > 1;
-- and delete all but the earliest "createdAt" of each before retrying.
--
-- Rows with a NULL bookingId are not constrained by a unique index, which is
-- the behaviour we want: they are not tied to a booking at all.

CREATE UNIQUE INDEX IF NOT EXISTS uq_reviews_bookingId
  ON reviews ("bookingId")
  WHERE "bookingId" IS NOT NULL;

INSERT INTO schema_migrations (version, filename, applied_by)
VALUES (58, '058_reviews_one_per_booking.sql', 'claude')
ON CONFLICT (version) DO NOTHING;
