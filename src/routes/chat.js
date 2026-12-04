const router  = require('express').Router();
const rateLimit = require('express-rate-limit');
const { chat, chatStream } = require('../controllers/chatController');
const { aiSizeGuard } = require('../middleware/aiGuard');

// 20 messages per hour per IP — prevents API abuse
const chatLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: 20,
  keyGenerator: (req) => req.ip,
  handler: (req, res) => {
    res.status(429).json({
      success: false,
      message: "You've reached the chat limit (20 messages/hour). Please try again later.",
    });
  },
  standardHeaders: true,
  legacyHeaders: false,
});

// The widget talks to the SAME Claude key as the trip planner, so it needs the
// same two guards the /api/ai routes already have: aiSizeGuard caps the body
// (the JSON parser accepts 10 MB, and 12 turns of that is a real bill), and
// the controller spends one unit of the daily quota + global ceiling only when
// it actually calls the model — the local knowledge-base reply is free.
router.post('/', chatLimiter, aiSizeGuard, chat);
router.post('/stream', chatLimiter, aiSizeGuard, chatStream);

module.exports = router;
