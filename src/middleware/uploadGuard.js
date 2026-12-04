// Disk guard for the upload endpoints.
//
// The self-hosted Supabase storage, both Postgres databases and the Rushd ERP
// stack all live on the same 50 GB volume. Measured 2026-12-05: 19 GB free,
// with the whole media bucket at 424 MB. Nothing bounded what one account
// could add to it.
//
// Images are self-limiting: storageService resizes and re-encodes every one to
// WebP inside a preset ceiling (1400 px at worst), so a 25 MB phone photo is a
// few hundred kilobytes on disk. Videos are the exception — they are stored
// exactly as uploaded, 50 MB each, and nothing ever deletes them. Roughly 380
// of them fills the volume, which stops Postgres for Guideon AND for Rushd,
// and recovering it means clearing disk by hand.
//
// So: a generous per-day file count for everyone, a tight per-day allowance
// for the uncompressed video path, and a platform-wide ceiling on both so no
// combination of accounts can do in a day what one account cannot.
// Counters are in-process (the app is a single instance) and reset at midnight
// Oman time, exactly like aiGuard.

const MB = 1024 * 1024;

const num = (v, d) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : d);
const LIMITS = {
  filesPerUserPerDay:  () => num(process.env.UPLOAD_DAILY_FILES_PER_USER, 100),
  videosPerUserPerDay: () => num(process.env.UPLOAD_DAILY_VIDEOS_PER_USER, 5),
  videoBytesPerUser:   () => num(process.env.UPLOAD_DAILY_VIDEO_MB_PER_USER, 150) * MB,
  filesGlobalPerDay:   () => num(process.env.UPLOAD_DAILY_FILES_GLOBAL, 3000),
  videoBytesGlobal:    () => num(process.env.UPLOAD_DAILY_VIDEO_MB_GLOBAL, 2048) * MB,
};

// Oman is UTC+4 with no daylight saving.
const omanDay = (now = Date.now()) => new Date(now + 4 * 3600e3).toISOString().slice(0, 10);

const state = { day: omanDay(), files: 0, videoBytes: 0, perUser: new Map() };
function rollover(now) {
  const d = omanDay(now);
  if (d !== state.day) {
    state.day = d; state.files = 0; state.videoBytes = 0; state.perUser.clear();
  }
}

const msg = (en, ar) => `${en} — ${ar}`;

function bucketFor(userId) {
  let b = state.perUser.get(userId);
  if (!b) {
    if (state.perUser.size > 5000) state.perUser.clear();
    b = { files: 0, videos: 0, videoBytes: 0 };
    state.perUser.set(userId, b);
  }
  return b;
}

/**
 * Charges one upload. `kind` is 'video' for the uncompressed path, anything
 * else for images. Returns null when allowed, or { status, body } when not.
 */
function chargeUpload(req, kind) {
  const file = req.file;
  if (!file) return null;                 // the handler already answers this
  const userId = req.session && req.session.userId;
  if (!userId) return null;               // requireLogin answers this
  const size = Number(file.size) || 0;
  const isVideo = kind === 'video';

  rollover(Date.now());
  const b = bucketFor(userId);

  if (state.files >= LIMITS.filesGlobalPerDay()) {
    console.warn(`[upload-guard] global daily file ceiling reached (${state.files})`);
    return { status: 503, body: { success: false, message: msg(
      'Uploads are paused for today. Please try again tomorrow.',
      'الرفع متوقف لليوم، حاول غداً.') } };
  }
  if (b.files >= LIMITS.filesPerUserPerDay()) {
    return { status: 429, body: { success: false, message: msg(
      'You have uploaded a lot today. Please continue tomorrow.',
      'رفعت ملفات كثيرة اليوم، أكمل غداً.') } };
  }

  if (isVideo) {
    if (state.videoBytes + size > LIMITS.videoBytesGlobal()) {
      console.warn('[upload-guard] global daily video ceiling reached');
      return { status: 503, body: { success: false, message: msg(
        'Video uploads are paused for today. Please try again tomorrow.',
        'رفع الفيديو متوقف لليوم، حاول غداً.') } };
    }
    if (b.videos >= LIMITS.videosPerUserPerDay() ||
        b.videoBytes + size > LIMITS.videoBytesPerUser()) {
      return { status: 429, body: { success: false, message: msg(
        `You can upload ${LIMITS.videosPerUserPerDay()} videos a day. Delete one or continue tomorrow.`,
        `يمكنك رفع ${LIMITS.videosPerUserPerDay()} مقاطع فيديو يومياً، احذف أحدها أو أكمل غداً.`) } };
    }
    b.videos += 1;
    b.videoBytes += size;
    state.videoBytes += size;
  }

  b.files += 1;
  state.files += 1;
  return null;
}

// Mount AFTER the multer middleware, so req.file.size exists.
const uploadQuota = (kind) => (req, res, next) => {
  const err = chargeUpload(req, kind);
  if (err) return res.status(err.status).json(err.body);
  next();
};

module.exports = {
  uploadQuota, chargeUpload, LIMITS, MB,
  _state: state, _rollover: rollover, _omanDay: omanDay,
};
