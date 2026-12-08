const { v4: uuidv4 } = require('uuid');
const SupabaseDB = require('../models/SupabaseDB');
const email = require('../services/emailService');
const { notify } = require('../services/notificationService');

const reviews  = new SupabaseDB('reviews', 'reviewId');
const bookings = new SupabaseDB('bookings');
const users    = new SupabaseDB('users');

// Only accept photo URLs that are https or site-relative. A review photo is
// rendered in <img src> on the public profile; a javascript:/data: scheme (or
// any attacker-supplied string) would be stored XSS. The client uploads via
// /upload-photo and passes back the returned storage URL — anything else is
// rejected here.
function safePhotoUrl(u) {
  if (typeof u !== 'string') return null;
  const s = u.trim();
  if (!s) return null;
  if (s.startsWith('/')) return s.slice(0, 500);           // site-relative
  if (/^https:\/\//i.test(s)) return s.slice(0, 500);      // https only
  return null;                                             // drop everything else
}
// Exported for unit tests (regression guard against stored-XSS via photo URLs).
exports.safePhotoUrl = safePhotoUrl;

// Columns the app writes that may be missing from older `reviews` tables.
// Migration 022 adds them; until it runs we strip them so reviews still save.
const OPTIONAL_REVIEW_COLS = ['packageId', 'touristPhoto'];
const isMissingColumnError = (msg) =>
  /Could not find the '\w+' column|column \S+ does not exist|schema cache/i.test(msg || '');
async function insertReviewSafe(record) {
  try { return await reviews.insert(record); }
  catch (e) {
    if (isMissingColumnError(e.message)) {
      const clean = { ...record };
      OPTIONAL_REVIEW_COLS.forEach(c => delete clean[c]);
      return await reviews.insert(clean);
    }
    throw e;
  }
}

// An average is only as good as its worst row. Ratings were stored unbounded
// for a while, so a single out-of-range row would keep a provider at 500
// stars even after the write path was fixed. Clamp on READ as well, and
// ignore a row whose rating is not a number at all rather than turning the
// whole average into NaN.
function avgRating(list) {
  const vals = (list || [])
    .map(r => Number(r && r.rating))
    .filter(n => Number.isFinite(n) && n > 0)
    .map(n => Math.min(5, Math.max(1, n)));
  if (!vals.length) return 0;
  return Math.round((vals.reduce((s, n) => s + n, 0) / vals.length) * 10) / 10;
}
exports.avgRating = avgRating;

exports.submitReview = async (req, res) => {
  try {
    const { bookingId, rating, comment, photos } = req.body;
    const touristId = req.session.userId;

    const booking = await bookings.findById(bookingId);
    if (!booking) return res.status(404).json({ success: false, message: 'Booking not found.' });
    if (booking.touristId !== touristId) return res.status(403).json({ success: false, message: 'Access denied.' });
    // The authoritative signal that a tour happened is the provider marking
    // the booking 'completed'. We deliberately do NOT also check the
    // calendar date: a provider can legitimately complete a same-day or
    // evening tour before midnight, and server/clock/timezone differences
    // were producing a false "Tour has not taken place yet" rejection even
    // for tours the guide had already closed out.
    if (booking.status !== 'completed') {
      return res.status(400).json({ success: false, message: 'You can only review completed tours.' });
    }

    // The rating went straight into parseInt and then into the guide's stored
    // average, unbounded. One request with rating: 500 set a provider's rating
    // to 500 permanently and put them at the top of every search sorted by
    // rating; a non-numeric value made the average NaN and wiped it instead.
    const stars = Number(rating);
    if (!Number.isInteger(stars) || stars < 1 || stars > 5) {
      return res.status(400).json({ success: false,
        message: 'Rating must be a whole number from 1 to 5. · التقييم يجب أن يكون رقمًا من 1 إلى 5.' });
    }

    const existing = await reviews.findByField('bookingId', bookingId);
    if (existing) return res.status(409).json({ success: false, message: 'You have already reviewed this booking.' });

    const tourist = await users.findById(touristId);
    const photoList = Array.isArray(photos)
      ? photos.map(safePhotoUrl).filter(Boolean).slice(0, 3)
      : [];

    const review = {
      reviewId: 'rv-' + uuidv4().slice(0, 8),
      bookingId, touristId,
      guideId: booking.guideId,
      packageId: booking.packageId || null,  // tie to the specific tour package
      rating: stars,
      comment: String(comment || '').slice(0, 4000),
      photos: photoList,
      helpfulCount: 0,
      touristName: tourist ? tourist.fullName : 'Anonymous',
      touristPhoto: tourist?.photo || null,
      createdAt: new Date().toISOString(),
    };
    try {
      await insertReviewSafe(review);
    } catch (e) {
      // Migration 058 puts a unique index on reviews."bookingId". The check
      // above is a read-then-write, so two requests that arrive together both
      // see "no review yet"; the index is what actually stops the second one.
      // Answer it the same way as the check does rather than with a 500 — and
      // return before the rating is recomputed, so one opinion is never
      // counted twice in the provider's average.
      if (e?.code === '23505' || /duplicate key|unique/i.test(String(e?.message))) {
        return res.status(409).json({ success: false,
          message: 'You have already reviewed this booking. · لقد قيّمت هذا الحجز بالفعل.' });
      }
      throw e;
    }

    const guideReviews = await reviews.findAllByField('guideId', booking.guideId);
    const avg = avgRating(guideReviews);
    const guide = await users.findById(booking.guideId);
    await users.update(booking.guideId, {
      rating: Math.round(avg * 10) / 10,
      totalReviews: guideReviews.length,
    });

    // Keep the tour_package's stored rating/totalReviews in sync too (they were
    // never updated → all packages sat at 0 despite having reviews). Best-effort.
    if (review.packageId) {
      try {
        const pkgs = new SupabaseDB('tour_packages');
        const pkgReviews = await reviews.findAllByField('packageId', review.packageId);
        const pAvg = pkgReviews.length
          ? avgRating(pkgReviews) : 0;
        await pkgs.update(review.packageId, {
          rating: Math.round(pAvg * 10) / 10,
          totalReviews: pkgReviews.length,
        }).catch(() => {});
      } catch (_) { /* non-critical */ }
    }

    // Notify guide of new review (email + in-app)
    if (guide) {
      email.sendGuideNewReview({
        email: guide.email, name: guide.fullName,
        touristName: review.touristName,
        rating: review.rating, comment: review.comment,
        destination: booking.destination,
      }).catch(() => {});
      notify({
        userId: guide.id,
        type: 'review',
        title:   `New ${review.rating}-star review`,
        titleAr: `تقييم جديد ${review.rating} نجوم`,
        body:   `${review.touristName} left a review for your ${booking.destination} tour.`,
        bodyAr: `قام ${review.touristName} بترك تقييم لرحلة ${booking.destination}.`,
        link: '/guide-dashboard.html#reviews',
        metadata: { reviewId: review.reviewId, rating: review.rating },
      });
    }

    res.status(201).json({ success: true, message: 'Review submitted. Thank you!', review });
  } catch (err) {
    console.error(err);
    res.status(500).json({ success: false, message: 'Server error.' });
  }
};

exports.guideReviews = async (req, res) => {
  try {
    const { guideId } = req.params;
    const list = await reviews.findAllByField('guideId', guideId);
    list.sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));

    // Every review is tied to a COMPLETED booking, so mark it as a verified
    // trip and attach the destination (batch-fetched, no N+1).
    const bookingIds = [...new Set(list.map(r => r.bookingId).filter(Boolean))];
    const bookingList = await bookings.findByIds(bookingIds);
    const bookingMap = Object.fromEntries(bookingList.map(b => [b.id, b]));
    const enriched = list.map(r => {
      const bk = bookingMap[r.bookingId];
      return { ...r, verified: !!bk, destination: bk ? bk.destination : null, tourDate: bk ? bk.tourDate : null };
    });

    res.json({ success: true, reviews: enriched });
  } catch (err) {
    console.error(err);
    res.status(500).json({ success: false, message: 'Server error.' });
  }
};

// PATCH /api/reviews/:reviewId/reply — guide replies to a review on them.
exports.replyToReview = async (req, res) => {
  try {
    const { reviewId } = req.params;
    const reply = (req.body.reply || '').trim();
    if (!reply) return res.status(400).json({ success: false, message: 'Reply cannot be empty.' });

    const review = await reviews.findById(reviewId);
    if (!review) return res.status(404).json({ success: false, message: 'Review not found.' });
    if (review.guideId !== req.session.userId) {
      return res.status(403).json({ success: false, message: 'You can only reply to reviews about you.' });
    }

    const updated = await reviews.update(reviewId, {
      guideReply: reply.slice(0, 1000),
      guideReplyAt: new Date().toISOString(),
    });

    // Notify the tourist that the guide responded.
    notify({
      userId: review.touristId,
      type: 'review_reply',
      title:   'The guide replied to your review 💬',
      titleAr: 'ردّ المرشد على تقييمك 💬',
      body:   reply.slice(0, 160),
      bodyAr: reply.slice(0, 160),
      link: '/tourist-dashboard.html#bookings',
      metadata: { reviewId },
    });

    res.json({ success: true, message: 'Reply posted.', review: updated });
  } catch (err) {
    console.error('[replyToReview]', err.message);
    res.status(500).json({ success: false, message: 'Server error.' });
  }
};

// GET /api/reviews/package/:packageId — reviews for a specific tour package
exports.packageReviews = async (req, res) => {
  try {
    const { packageId } = req.params;
    const list = await reviews.findAllByField('packageId', packageId);
    list.sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
    const avg = avgRating(list);
    res.json({
      success: true,
      count: list.length,
      averageRating: Math.round(avg * 10) / 10,
      reviews: list,
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ success: false, message: 'Server error.' });
  }
};
