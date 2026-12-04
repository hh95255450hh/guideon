const { v4: uuidv4 } = require('uuid');
const SupabaseDB = require('../models/SupabaseDB');
const { sanitizeContact } = require('../utils/sanitizeContact');

const shared = new SupabaseDB('shared_wishlists');
const users  = new SupabaseDB('users');

// POST /api/wishlist/share — create a shareable wishlist from guide IDs
exports.share = async (req, res) => {
  try {
    const { guideIds, title } = req.body;
    if (!Array.isArray(guideIds) || guideIds.length === 0) {
      return res.status(400).json({ success: false, message: 'guideIds array is required.' });
    }
    // Both of these are rendered on a public page and were stored exactly as
    // sent: the title with no length bound and without being a string at all,
    // and the id list without checking its entries — each of which becomes a
    // database lookup on every public view of the wishlist.
    const ids = guideIds
      .filter(id => typeof id === 'string' && /^[\w-]{3,64}$/.test(id))
      .slice(0, 50);
    if (!ids.length) {
      return res.status(400).json({ success: false, message: 'No valid guide ids. — لا توجد معرّفات مرشدين صالحة.' });
    }
    const owner = await users.findById(req.session.userId);
    const record = {
      id: 'wl-' + uuidv4().slice(0, 10),
      ownerId: req.session.userId,
      ownerName: owner?.fullName || 'A traveler',
      guideIds: ids,
      title: (typeof title === 'string' && title.trim())
        ? title.trim().slice(0, 140)
        : `${owner?.fullName || 'My'}'s favorite Oman guides`,
      createdAt: new Date().toISOString(),
    };
    const inserted = await shared.insert(record);
    res.status(201).json({
      success: true,
      shareUrl: `${process.env.APP_URL || 'https://guideon.om'}/shared-wishlist.html?id=${inserted.id}`,
      wishlist: inserted,
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ success: false, message: 'Could not share wishlist.' });
  }
};

// GET /api/wishlist/:id — fetch a shared wishlist (public)
exports.get = async (req, res) => {
  try {
    const wl = await shared.findById(req.params.id);
    if (!wl) return res.status(404).json({ success: false, message: 'Wishlist not found.' });

    // Rows written before the ids were validated on the way in are still out
    // there, and this is a public endpoint — so bound the fan-out here too.
    const ids = (Array.isArray(wl.guideIds) ? wl.guideIds : [])
      .filter(id => typeof id === 'string' && /^[\w-]{3,64}$/.test(id))
      .slice(0, 50);
    const guides = await Promise.all(ids.map(id => users.findById(id).catch(() => null)));

    // Public endpoint (no auth) → viewer is null, so sanitizeContact strips
    // ALL contact fields (phone/email/socials) + security tokens. This matches
    // every other public guide view; returning raw rows here leaked contact info.
    const safe = guides
      .filter(g => g && g.userType === 'guide' && g.isVerified && !g.isSuspended)
      .map(g => sanitizeContact(g, req.user || null));

    res.json({ success: true, wishlist: { ...wl, guides: safe } });
  } catch (err) {
    console.error(err);
    res.status(500).json({ success: false, message: 'Server error.' });
  }
};
