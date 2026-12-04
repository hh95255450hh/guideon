const { v4: uuidv4 } = require('uuid');
const SupabaseDB = require('../models/SupabaseDB');
const { notify } = require('../services/notificationService');

const tripRequests = new SupabaseDB('trip_requests');
const users        = new SupabaseDB('users');

// Notify verified guides whose area/language matches a new trip request.
// Fire-and-forget — never blocks the tourist's response. Capped to avoid spam.
async function notifyMatchingGuides(request) {
  try {
    const guides = (await users.findAllWhere({ userType: 'guide', isVerified: true }))
      .filter(g => !g.isSuspended);   // NULL isSuspended = active (eq filter would drop NULLs)
    const dest = (request.destination || '').toLowerCase();
    const lang = (request.language || '').toLowerCase();

    const matched = guides.filter(g => {
      const destMatch = dest && (g.destinations || []).some(d => (d || '').toLowerCase().includes(dest));
      const langMatch = lang && (g.languages    || []).some(l => (l || '').toLowerCase().includes(lang));
      return destMatch || langMatch;
    }).slice(0, 25); // cap fan-out

    for (const g of matched) {
      notify({
        userId: g.id,
        type: 'trip_request',
        title:   'New trip request in your area ✈️',
        titleAr: 'طلب رحلة جديد في منطقتك ✈️',
        body:   `${request.touristName} wants a ${request.destination} trip on ${request.startDate}${request.groupSize ? ` for ${request.groupSize} people` : ''}. Open your dashboard to respond.`,
        bodyAr: `يريد ${request.touristName} رحلة إلى ${request.destination} بتاريخ ${request.startDate}${request.groupSize ? ` لـ ${request.groupSize} أشخاص` : ''}. افتح لوحتك للرد.`,
        link: '/guide-dashboard.html#trips',
        metadata: { tripRequestId: request.id },
      });
    }
  } catch (e) {
    console.error('[notifyMatchingGuides]', e.message);
  }
}

exports.createRequest = async (req, res) => {
  try {
    const touristId = req.session.userId;
    const tourist = await users.findById(touristId);
    if (!tourist) return res.status(401).json({ success: false, message: 'Not authenticated.' });

    const { destination, startDate, endDate, groupSize, language, specialisation, budget, notes } = req.body;
    if (!destination || !startDate) {
      return res.status(400).json({ success: false, message: 'Destination and start date are required.' });
    }

    // Every one of these is stored as sent AND pasted into a notification body
    // that goes out to as many as 25 guides by in-app, email, push and
    // WhatsApp. Unbounded, a single request could carry megabytes into all of
    // them. Cap each field, and bound the group size to something a guide can
    // actually take.
    const cap = (v, max) => String(v == null ? '' : v).trim().slice(0, max);

    // And bound the fan-out itself: a tourist with open requests already does
    // not need to broadcast more. Without this, posting in a loop sends an
    // unlimited number of emails and WhatsApp messages to real guides.
    const MAX_OPEN = 5;
    const mine = await tripRequests.findAllByField('touristId', touristId).catch(() => []);
    if (mine.filter(t => t.status === 'open').length >= MAX_OPEN) {
      return res.status(429).json({ success: false,
        message: `You already have ${MAX_OPEN} open trip requests. Close one before posting another. · لديك ${MAX_OPEN} طلبات رحلة مفتوحة، أغلق أحدها قبل نشر طلب جديد.` });
    }

    const request = {
      // Date.now() collides for two requests in the same millisecond — the
      // uuid import was already here, unused.
      id: 'trip-' + uuidv4(),
      touristId,
      touristName:  tourist.fullName,
      touristEmail: tourist.email,
      destination:    cap(destination, 120),
      startDate:      cap(startDate, 40),
      endDate:        cap(endDate, 40),
      groupSize:      Math.min(Math.max(parseInt(groupSize) || 1, 1), 100),
      language:       cap(language, 60),
      specialisation: cap(specialisation, 80),
      budget:         cap(budget, 60),
      notes:          cap(notes, 2000),
      status: 'open',
      createdAt: new Date().toISOString(),
    };

    await tripRequests.insert(request);

    // Proactively alert matching guides (in-app + push + email + WhatsApp).
    notifyMatchingGuides(request).catch(() => {});

    res.status(201).json({ success: true, message: 'Trip request posted.', request });
  } catch (err) {
    console.error(err);
    res.status(500).json({ success: false, message: 'Server error.' });
  }
};

exports.myRequests = async (req, res) => {
  try {
    const touristId = req.session.userId;
    const list = await tripRequests.findAllByField('touristId', touristId);
    list.sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
    res.json({ success: true, requests: list });
  } catch (err) {
    res.status(500).json({ success: false, message: 'Server error.' });
  }
};

exports.matchingRequests = async (req, res) => {
  try {
    const guideId = req.session.userId;
    const guide = await users.findById(guideId);
    if (!guide) return res.status(401).json({ success: false, message: 'Not authenticated.' });

    const open = await tripRequests.findAll(t => t.status === 'open');
    const matched = open.filter(t => {
      const destMatch = !t.destination || (guide.destinations || []).some(d => d.toLowerCase().includes(t.destination.toLowerCase()));
      const langMatch = !t.language    || (guide.languages    || []).some(l => l.toLowerCase().includes(t.language.toLowerCase()));
      return destMatch || langMatch;
    });
    matched.sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
    // Don't leak the tourist's email to matched guides — contact must go through
    // the platform (messages/booking), not a direct email before any engagement.
    const safe = matched.map(({ touristEmail, touristPhone, ...t }) => t);
    res.json({ success: true, requests: safe });
  } catch (err) {
    res.status(500).json({ success: false, message: 'Server error.' });
  }
};

exports.allRequests = async (req, res) => {
  try {
    const all = await tripRequests.readAll();
    all.sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
    res.json({ success: true, requests: all });
  } catch (err) {
    res.status(500).json({ success: false, message: 'Server error.' });
  }
};

exports.closeRequest = async (req, res) => {
  try {
    const touristId = req.session.userId;
    const request = await tripRequests.findById(req.params.id);
    if (!request) return res.status(404).json({ success: false, message: 'Request not found.' });
    if (request.touristId !== touristId) return res.status(403).json({ success: false, message: 'Forbidden.' });
    await tripRequests.update(req.params.id, { status: 'closed' });
    res.json({ success: true, message: 'Request closed.' });
  } catch (err) {
    res.status(500).json({ success: false, message: 'Server error.' });
  }
};
