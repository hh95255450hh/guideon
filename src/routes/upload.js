const express = require('express');
const multer  = require('multer');
const path    = require('path');
const { requireLogin } = require('../middleware/auth');
const SupabaseDB = require('../models/SupabaseDB');
const { uploadBuffer, deleteByUrl } = require('../services/storageService');
const { uploadQuota } = require('../middleware/uploadGuard');

const router = express.Router();

// Generic image/video uploads feed listings, events and the homepage. Tourists
// never use them, and a 50 MB video endpoint open to every account was free
// storage for anyone who signed up.
const PUBLISHERS = new Set(['guide', 'company', 'team', 'admin', 'staff']);
const requirePublisher = (req, res, next) => PUBLISHERS.has(req.session && req.session.userType)
  ? next() : res.status(403).json({ success: false, message: 'Not allowed for this account. — غير متاح لهذا الحساب.' });
const users  = new SupabaseDB('users');

/**
 * Wrap any multer middleware so its errors become a clean 400 to the
 * client instead of bubbling up to the global error handler (and
 * Sentry). Multer throws *before* the route handler runs, so without
 * this every "file too large" / "unexpected field" pages an admin.
 */
function safeMulter(mw, label) {
  return (req, res, next) => mw(req, res, (err) => {
    if (!err) return next();
    if (err.code === 'LIMIT_FILE_SIZE') {
      const max = err.field === 'video' ? 50 : 25;
      return res.status(400).json({ success:false, code:err.code, message:`File too large — maximum ${max} MB.` });
    }
    if (err.code === 'LIMIT_UNEXPECTED_FILE') {
      return res.status(400).json({ success:false, code:err.code, message:`Unexpected file field: ${err.field}` });
    }
    if (err.name === 'MulterError') {
      return res.status(400).json({ success:false, code:err.code, message: err.message });
    }
    if (err.code === 'UNSUPPORTED_FILE_TYPE') {
      return res.status(400).json({ success:false, code:err.code, message: err.message });
    }
    // Non-multer error — let the global handler deal with it.
    next(err);
  });
}

// Accept everything storageService can decode + transcode. HEIC/HEIF are the
// iPhone default format; Sharp converts them (and AVIF/TIFF) to browser-
// friendly WebP on the way in, so we must NOT reject them at the door. Reject
// unknown types with a CLEAR error instead of multer's silent drop (which
// surfaced as a confusing "No file uploaded").
const ALLOWED_IMAGE_EXTS = ['.jpg', '.jpeg', '.png', '.webp', '.gif', '.heic', '.heif', '.avif', '.tif', '.tiff'];
const upload = multer({
  storage: multer.memoryStorage(),
  fileFilter: (req, file, cb) => {
    const ext = path.extname(file.originalname || '').toLowerCase();
    if (ALLOWED_IMAGE_EXTS.includes(ext) || (file.mimetype || '').startsWith('image/')) {
      return cb(null, true);
    }
    const err = new Error('Unsupported image type — use JPG, PNG, WebP, or HEIC. — صيغة غير مدعومة، استخدم JPG أو PNG أو HEIC.');
    err.code = 'UNSUPPORTED_FILE_TYPE';
    cb(err);
  },
  // Bumped from 10 MB → 25 MB. Modern phone cameras shoot 5–15 MB JPEGs.
  // The client-side compressor (gdCompressImage) usually shrinks these to
  // <1.5 MB before they even reach us, but we keep a generous server cap
  // for clients that don't run the compressor (older browsers, API users).
  limits: { fileSize: 25 * 1024 * 1024 },
});

// POST /api/upload/photo — update profile photo
router.post('/photo', requireLogin, safeMulter(upload.single('photo')), uploadQuota('image'), async (req, res) => {
  if (!req.file) return res.status(400).json({ success: false, message: 'No file uploaded.' });
  try {
    const user = await users.findById(req.session.userId);
    if (user?.photo) deleteByUrl(user.photo).catch(() => {});

    const { url } = await uploadBuffer({
      buffer: req.file.buffer,
      originalName: req.file.originalname,
      folder: `avatars/${req.session.userId}`,
      contentType: req.file.mimetype,
    });
    await users.update(req.session.userId, { photo: url });
    res.json({ success: true, photo: url });
  } catch (e) {
    console.error('[upload:photo]', e.message);
    const msg = String(e.message || '');
    if (/exceeded|too large/i.test(msg)) {
      return res.status(400).json({ success: false, message: 'File is too large. Maximum 10 MB. — حجم الملف كبير جداً (الحدّ 10 ميغابايت).' });
    }
    // Storage/RLS/bucket problems are operational — log the detail, show a
    // calm message. The admin sees the real cause in the server logs.
    res.status(500).json({ success: false, message: "Couldn't upload the image right now. Please try again in a moment. — تعذّر رفع الصورة حالياً، حاول مرّة أخرى." });
  }
});

// POST /api/upload/gallery — add one gallery photo (max 8)
router.post('/gallery', requireLogin, safeMulter(upload.single('photo')), uploadQuota('image'), async (req, res) => {
  if (!req.file) return res.status(400).json({ success: false, message: 'No file uploaded.' });
  try {
    const user    = await users.findById(req.session.userId);
    const gallery = user.galleryPhotos || [];
    if (gallery.length >= 8) {
      return res.status(400).json({ success: false, message: 'Maximum 8 gallery photos.' });
    }
    const { url } = await uploadBuffer({
      buffer: req.file.buffer,
      originalName: req.file.originalname,
      folder: `gallery/${req.session.userId}`,
      contentType: req.file.mimetype,
    });
    gallery.push(url);
    await users.update(req.session.userId, { galleryPhotos: gallery });
    res.json({ success: true, url, gallery });
  } catch (e) {
    console.error('[upload:gallery]', e.message);
    res.status(500).json({ success: false, message: 'Upload failed.' });
  }
});

// DELETE /api/upload/gallery — remove a gallery photo by URL
router.delete('/gallery', requireLogin, async (req, res) => {
  try {
    const { url } = req.body;
    const user    = await users.findById(req.session.userId);
    const current = Array.isArray(user && user.galleryPhotos) ? user.galleryPhotos : [];
    // Only a photo in the caller's OWN gallery may be deleted. This used to
    // delete any storage URL it was given — another guide's photos, receipts,
    // message attachments — for any signed-in account.
    if (!url || !current.includes(url)) {
      return res.status(404).json({ success: false, message: 'Photo not found in your gallery. — الصورة غير موجودة في معرضك.' });
    }
    const gallery = current.filter(u => u !== url);
    deleteByUrl(url).catch(() => {});
    await users.update(req.session.userId, { galleryPhotos: gallery });
    res.json({ success: true, gallery });
  } catch (e) {
    console.error('[upload:gallery-delete]', e.message);
    res.status(500).json({ success: false, message: 'Remove failed.' });
  }
});

// POST /api/upload/image — generic image upload (homepage slides, etc.)
// Returns { success, url } with NO side effects on the user's profile.
router.post('/image', requireLogin, requirePublisher, safeMulter(upload.single('photo')), uploadQuota('image'), async (req, res) => {
  if (!req.file) return res.status(400).json({ success: false, message: 'No file uploaded.' });
  try {
    const { url } = await uploadBuffer({
      buffer: req.file.buffer,
      originalName: req.file.originalname,
      folder: `homepage/${req.session.userId}`,
      contentType: req.file.mimetype,
    });
    res.json({ success: true, url });
  } catch (e) {
    console.error('[upload:image]', e.message);
    const msg = String(e.message || '');
    if (/row-level security|RLS|policy/i.test(msg)) {
      return res.status(500).json({ success: false, message: "Couldn't upload right now. Please try again in a moment. — تعذّر الرفع حالياً، حاول مجدداً." });
    }
    res.status(500).json({ success: false, message: "Couldn't upload right now. Please try again in a moment. — تعذّر الرفع حالياً، حاول مجدداً." });
  }
});

// Video uploader — larger limit, video mime types only.
const uploadVid = multer({
  storage: multer.memoryStorage(),
  fileFilter: (req, file, cb) => {
    // path.extname(undefined) throws, and a silent cb(null, false) surfaced as
    // the confusing "No video uploaded" this file complains about elsewhere.
    const ok = ['.mp4', '.webm', '.mov', '.m4v', '.ogg'].includes(
      path.extname(file.originalname || '').toLowerCase()
    );
    if (ok) return cb(null, true);
    const err = new Error('Unsupported video type — use MP4, WebM or MOV. — صيغة فيديو غير مدعومة، استخدم MP4 أو WebM أو MOV.');
    err.code = 'UNSUPPORTED_FILE_TYPE';
    cb(err);
  },
  limits: { fileSize: 50 * 1024 * 1024 }, // 50 MB
});

// POST /api/upload/video-file — generic video upload (homepage slides, etc.)
// Returns { success, url }. Use a short, muted, web-optimised clip.
router.post('/video-file', requireLogin, requirePublisher, safeMulter(uploadVid.single('video')), uploadQuota('video'), async (req, res) => {
  if (!req.file) return res.status(400).json({ success: false, message: 'No video uploaded (use mp4/webm/mov, max 50 MB).' });
  try {
    const { url } = await uploadBuffer({
      buffer: req.file.buffer,
      originalName: req.file.originalname,
      folder: `homepage/${req.session.userId}`,
      contentType: req.file.mimetype,
    });
    res.json({ success: true, url });
  } catch (e) {
    console.error('[upload:video-file]', e.message);
    const msg = String(e.message || '');
    if (/row-level security|RLS|policy/i.test(msg)) {
      return res.status(500).json({ success: false, message: "Couldn't upload right now. Please try again in a moment. — تعذّر الرفع حالياً، حاول مجدداً." });
    }
    if (/exceeded|too large|maximum/i.test(msg)) {
      return res.status(400).json({ success: false, message: 'Video too large — maximum 50 MB.' });
    }
    res.status(500).json({ success: false, message: "Couldn't upload right now. Please try again in a moment. — تعذّر الرفع حالياً، حاول مجدداً." });
  }
});

// POST /api/upload/message-attachment — upload an image to send in chat
router.post('/message-attachment', requireLogin, safeMulter(upload.single('file')), uploadQuota('image'), async (req, res) => {
  if (!req.file) return res.status(400).json({ success: false, message: 'No file uploaded.' });
  try {
    const { url } = await uploadBuffer({
      buffer: req.file.buffer,
      originalName: req.file.originalname,
      folder: `messages/${req.session.userId}`,
      contentType: req.file.mimetype,
    });
    res.json({ success: true, url, name: req.file.originalname, type: 'image' });
  } catch (e) {
    console.error('[upload:message-attachment]', e.message);
    const msg = String(e.message || '');
    if (/row-level security|RLS|policy/i.test(msg)) {
      return res.status(500).json({ success: false, message: "Couldn't upload right now. Please try again in a moment. — تعذّر الرفع حالياً، حاول مجدداً." });
    }
    if (/exceeded|too large/i.test(msg)) {
      return res.status(400).json({ success: false, message: 'File is too large. Maximum 10 MB.' });
    }
    res.status(500).json({ success: false, message: 'Upload failed.' });
  }
});

// POST /api/upload/video — save a YouTube URL and/or an uploaded video URL.
// The file itself is uploaded via /api/upload/video-file; this persists the
// resulting URL(s) onto the provider's profile.
router.post('/video', requireLogin, async (req, res) => {
  const { videoUrl, videoFileUrl } = req.body;
  // Both end up in the page as a src, and both were stored with no length
  // bound at all. videoFileUrl additionally accepted ANY http host, although
  // the only legitimate value is the https URL our own uploader just returned
  // — the rule in CLAUDE.md is never to trust a file URL from the request.
  const str = v => (typeof v === 'string' ? v.trim() : '');
  if (videoUrl && !/^https:\/\/(www\.)?(youtube\.com|youtu\.be)\//.test(str(videoUrl))) {
    return res.status(400).json({ success: false, message: 'Only YouTube URLs are supported. — روابط يوتيوب فقط.' });
  }
  if (videoFileUrl && !/^(https:\/\/|\/)[^\s'"()\\]*$/.test(str(videoFileUrl))) {
    return res.status(400).json({ success: false, message: 'Invalid video URL. — رابط الفيديو غير صالح.' });
  }
  try {
    const changes = {};
    if (videoUrl !== undefined)     changes.videoUrl = str(videoUrl).slice(0, 600);
    if (videoFileUrl !== undefined) changes.videoFileUrl = str(videoFileUrl).slice(0, 600);
    if (Object.keys(changes).length) await users.update(req.session.userId, changes);
    res.json({ success: true });
  } catch (e) {
    res.status(500).json({ success: false, message: 'Save failed.' });
  }
});

module.exports = router;
