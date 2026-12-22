/**
 * Sample data for handbook screenshots.
 *
 * The handbook's pictures must show the REAL interface — the real CSS, the
 * real Bootstrap modal, the real tab strip and the real field labels — so a
 * reader can match the picture to what is on their screen. The previous
 * generator drew look-alike HTML by hand instead, and it drifted: it
 * described a "base price covers the first two people, then a per-extra-
 * person fee" model the API never had, a 10-image cap where the server
 * allows 20, and an availability panel "on the right of the page" that is
 * actually a tab inside a modal.
 *
 * So: serve public/ as it is, and answer the pages' own /api calls from this
 * file. Nothing here touches production, needs a password, or shows a real
 * person's data. Every name, booking and figure below is invented for the
 * manual, which is what a manual should show anyway.
 */

const GUIDE = {
  id: 'gd-sample-01',
  fullName: 'سالم بن ناصر الحارثي · Salim Al Harthy',
  email: 'guide@example.om',
  phone: '+968 9000 0000',
  userType: 'guide',
  isVerified: true,
  isSuspended: false,
  nationality: 'Oman',
  city: 'Nizwa · نزوى',
  bio: 'مرشد سياحي معتمد في نزوى والجبل الأخضر · Licensed guide for Nizwa and Jabal Akhdar.',
  languages: ['Arabic', 'English', 'German'],
  specialties: ['Cultural', 'Historical', 'Mountain'],
  pricePerDay: 45,
  licenceNumber: 'MOT-2026-0417',
  isMinistryLicensed: true,
  rating: 4.9,
  totalReviews: 24,
  createdAt: '2026-03-02T08:00:00.000Z',
};

const TOURIST = {
  id: 'ts-sample-01',
  fullName: 'Anna Müller',
  email: 'tourist@example.com',
  userType: 'tourist',
  isVerified: true,
  nationality: 'Germany',
  createdAt: '2026-09-11T08:00:00.000Z',
};

const PACKAGES = [
  {
    id: 'pkg-sample-001',
    providerId: GUIDE.id, providerType: 'guide', guideId: GUIDE.id,
    title: 'قلعة نزوى والسوق التقليدي · Nizwa Fort & Souq',
    description: 'جولة نصف يوم في قلعة نزوى والسوق القديم مع مرشد معتمد.',
    destination: 'Nizwa', region: 'Ad Dakhiliyah',
    category: 'Cultural', categories: ['Cultural', 'Historical'],
    difficulty: 'easy',
    duration_days: 0, duration_hours: 4, duration_minutes: 30,
    max_group_size: 8,
    pricing_mode: 'simple',
    price_adult: 30, price_child: 15, currency: 'OMR',
    includes: ['Entry tickets', 'Bottled water', 'Hotel pickup in Nizwa'],
    excludes: ['Lunch', 'Personal expenses'],
    meeting_point: 'Nizwa Fort main gate',
    languages: ['Arabic', 'English'],
    cancellation_policy: 'flexible',
    isPublished: true, isFeatured: false,
    discountPercent: 0,
    rating: 4.9, totalReviews: 12, totalBookings: 31,
    images: ['/img/landmarks/dakhiliyah-nizwa-fort.webp',
             '/img/landmarks/dakhiliyah-nizwa-souq.webp'],
    cover_image: '/img/landmarks/dakhiliyah-nizwa-fort.webp',
    highlights: ['Guided walk inside the fort', 'The old souq at its busiest', 'Omani coffee and dates'],
    itinerary: [{ time: '09:00', activity: 'Meet at the fort gate' },
                { time: '09:30', activity: 'Fort tour and the round tower' },
                { time: '11:00', activity: 'Traditional souq' },
                { time: '12:30', activity: 'Omani coffee, then finish' }],
    createdAt: '2026-04-10T07:00:00.000Z',
  },
  {
    id: 'pkg-sample-002',
    providerId: GUIDE.id, providerType: 'guide', guideId: GUIDE.id,
    title: 'غروب الجبل الأخضر · Jabal Akhdar Sunset',
    description: 'رحلة مسائية إلى مدرجات الجبل الأخضر لمشاهدة الغروب.',
    destination: 'Jabal Akhdar', region: 'Ad Dakhiliyah',
    category: 'Nature', categories: ['Nature', 'Adventure'],
    difficulty: 'moderate',
    duration_days: 0, duration_hours: 6, duration_minutes: 0,
    max_group_size: 6,
    pricing_mode: 'simple',
    price_adult: 85, price_child: 40, currency: 'OMR',
    includes: ['4x4 transport', 'Light refreshments'],
    excludes: ['Dinner'],
    meeting_point: 'Birkat Al Mouz roundabout',
    languages: ['Arabic', 'English', 'German'],
    cancellation_policy: 'moderate',
    isPublished: false, isFeatured: false,   // shows the Draft chip
    discountPercent: 10, offerLabel: 'Early bird',
    rating: 0, totalReviews: 0, totalBookings: 0,
    images: ['/img/landmarks/dakhiliyah-jebel-akhdar-sayq.webp'],
    cover_image: '/img/landmarks/dakhiliyah-jebel-akhdar-sayq.webp',
    highlights: ['Sunset over the terraces', 'Rose-water village walk'],
    createdAt: '2026-11-28T07:00:00.000Z',
  },
];

const PUBLIC_PACKAGES = PACKAGES.filter(p => p.isPublished);

const BOOKINGS = [
  {
    id: 'bk-sample-001', bookingId: 'bk-sample-001',
    guideId: GUIDE.id, touristId: TOURIST.id,
    touristName: 'Anna Müller', touristEmail: 'tourist@example.com',
    touristPhone: '+49 170 0000000',
    guideName: GUIDE.fullName,
    destination: 'Nizwa', tourDate: '2027-01-14',
    participants: 2, groupSize: 2, numberOfPeople: 2,
    status: 'confirmed', isPaid: true,
    totalAmount: 60, currency: 'OMR',
    specialRequests: 'Arriving by taxi, please meet at the fort gate.',
    createdAt: '2026-12-18T09:20:00.000Z',
  },
  {
    id: 'bk-sample-002', bookingId: 'bk-sample-002',
    guideId: GUIDE.id, touristId: 'ts-sample-02',
    touristName: 'James Whitfield', touristEmail: 'j@example.com',
    guideName: GUIDE.fullName,
    destination: 'Jabal Akhdar', tourDate: '2027-01-22',
    participants: 4, groupSize: 4, numberOfPeople: 4,
    status: 'pending', isPaid: false,
    totalAmount: 340, currency: 'OMR',
    createdAt: '2026-12-20T14:05:00.000Z',
  },
  {
    id: 'bk-sample-003', bookingId: 'bk-sample-003',
    guideId: GUIDE.id, touristId: 'ts-sample-03',
    touristName: 'Fatima Al Balushi', guideName: GUIDE.fullName,
    destination: 'Nizwa', tourDate: '2026-11-30',
    participants: 2, groupSize: 2, numberOfPeople: 2,
    status: 'completed', isPaid: true,
    totalAmount: 60, currency: 'OMR',
    createdAt: '2026-11-20T10:00:00.000Z',
  },
];

const REVIEWS = [
  {
    reviewId: 'rv-sample-001', bookingId: 'bk-sample-003',
    guideId: GUIDE.id, touristId: 'ts-sample-03',
    touristName: 'Fatima Al Balushi',
    rating: 5,
    comment: 'مرشد ممتاز، شرح تاريخ القلعة بتفصيل رائع وكان دقيقاً في المواعيد.',
    createdAt: '2026-12-01T12:00:00.000Z',
    photos: [],
  },
];

const EARNINGS = {
  success: true,
  totalEarnings: 1240.5, pendingPayout: 318, paidOut: 922.5,
  commissionRate: 12, currency: 'OMR',
  thisMonth: 318, lastMonth: 455,
  transactions: BOOKINGS.filter(b => b.isPaid).map(b => ({
    bookingId: b.id, amount: b.totalAmount, date: b.createdAt,
    commission: Math.round(b.totalAmount * 0.12 * 1000) / 1000,
    net: Math.round(b.totalAmount * 0.88 * 1000) / 1000,
    status: 'cleared',
  })),
};

const ANALYTICS = {
  success: true,
  views: 1842, bookings: 31, conversionRate: 1.7,
  rating: 4.9, totalReviews: 24, responseRate: 96, responseTimeHours: 2,
  monthly: [
    { month: '2026-07', bookings: 3, revenue: 180 },
    { month: '2026-08', bookings: 5, revenue: 310 },
    { month: '2026-09', bookings: 4, revenue: 265 },
    { month: '2026-10', bookings: 6, revenue: 402 },
    { month: '2026-11', bookings: 7, revenue: 455 },
    { month: '2026-12', bookings: 6, revenue: 318 },
  ],
};

/**
 * url -> JSON body. Matched longest-prefix-first so '/api/guides/me/earnings'
 * wins over any shorter '/api/guides' entry.
 */
const ROUTES = {
  '/api/auth/me':                 { success: true, user: GUIDE },
  '/api/packages/mine':           { success: true, packages: PACKAGES },
  '/api/packages':                { success: true, packages: PUBLIC_PACKAGES },
  '/api/guides':                  { success: true, guides: [GUIDE], total: 1 },
  '/api/trips/mine':              { success: true, trips: [] },
  '/api/trips':                   { success: true, trips: [] },
  '/api/views':                   { success: true },
  '/api/bookings/guide':          { success: true, bookings: BOOKINGS },
  '/api/bookings/mine':           { success: true, bookings: BOOKINGS },
  '/api/guides/me/earnings':      EARNINGS,
  '/api/guides/me/analytics':     ANALYTICS,
  '/api/guide/analytics':         ANALYTICS,
  '/api/guides/me/availability':  { success: true, availability: [] },
  '/api/guides/me/assets':        { success: true, assets: [] },
  '/api/reviews/guide':           { success: true, reviews: REVIEWS },
  '/api/reviews':                 { success: true, reviews: REVIEWS },
  '/api/trips/matching':          { success: true, trips: [] },
  '/api/notifications':           { success: true, notifications: [], unread: 0 },
  '/api/messages/conversations':  { success: true, conversations: [] },
  '/api/payments/feature-status': { success: true, enabled: true, provider: 'paymob' },
};

/**
 * The dashboards redirect to the home of whatever userType /api/auth/me
 * returns, so shooting the tourist dashboard while this answers "guide"
 * silently produced another picture of the guide dashboard. Role is set by
 * the capture run before each page load.
 */
let ROLE = 'guide';
function setRole(r) { ROLE = r; }

// Routes carrying an id in the path. A prefix match alone would answer
// /api/packages/pkg-001 with the LIST shape and the page would render an
// empty tour, so these are matched before the prefix table.
const BY_ID = [
  [/^\/api\/packages\/[^/]+$/,      () => ({ success: true, package: PUBLIC_PACKAGES[0], pkg: PUBLIC_PACKAGES[0] })],
  [/^\/api\/guides\/[^/]+$/,        () => ({ success: true, guide: GUIDE, user: GUIDE })],
  [/^\/api\/reviews\/package\/.+$/, () => ({ success: true, reviews: REVIEWS })],
  [/^\/api\/ai\/reviews-summary\/.+$/, () => ({ success: true,
     summary: 'Travellers consistently praise the depth of the history and the punctuality.' })],
  [/^\/api\/messages\/thread\/.+$/, () => ({ success: true, messages: [] })],
];

function fixtureFor(pathname) {
  if (pathname.startsWith('/api/auth/me')) {
    return { success: true, user: ROLE === 'tourist' ? TOURIST : GUIDE };
  }
  for (const [re, fn] of BY_ID) if (re.test(pathname)) return fn();
  const hit = Object.keys(ROUTES)
    .filter(k => pathname.startsWith(k))
    .sort((a, b) => b.length - a.length)[0];
  // An unlisted endpoint gets a successful-but-empty answer rather than a
  // 404: a page that renders its error state is a picture of an error, not
  // of the feature being documented.
  return hit ? ROUTES[hit] : { success: true };
}

module.exports = { GUIDE, TOURIST, PACKAGES, BOOKINGS, REVIEWS, fixtureFor, setRole };
