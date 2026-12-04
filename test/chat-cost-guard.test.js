const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const read = p => fs.readFileSync(path.join(root, p), 'utf8');

/**
 * The public chat widget calls the SAME Claude key as the trip planner — the
 * key that is shared with the other platform and that has run out of balance
 * once already. /api/ai/* has had a size cap, a per-visitor daily quota and a
 * platform-wide ceiling since aiGuard was written. /api/chat had none of them:
 * only 20 requests/hour per IP, with a 10 MB body limit and twelve turns of
 * unbounded text in each one. One IP could forward hundreds of megabytes of
 * prompt a day, and nothing bounded the total across IPs at all.
 */

test('the chat routes go through the AI size guard', () => {
  const src = read('src/routes/chat.js');
  assert.match(src, /require\('\.\.\/middleware\/aiGuard'\)/,
    'chat.js no longer loads aiGuard — the 10 MB body cap is back');
  for (const line of [/router\.post\('\/',[^)]*aiSizeGuard/,
    /router\.post\('\/stream',[^)]*aiSizeGuard/]) {
    assert.match(src, line, 'a chat route is mounted without aiSizeGuard');
  }
});

test('a model call from the chat widget spends quota', () => {
  const src = read('src/controllers/chatController.js');
  assert.match(src, /charge\(req, \{ bucket: 'chat' \}\)/,
    'chatController no longer charges — the global ceiling does not see chat');
  // Both paths: the JSON one and the streaming one.
  assert.strictEqual((src.match(/charge\(req, \{ bucket: 'chat' \}\)/g) || []).length, 2,
    'only one of chat / chatStream charges');
  // And the streaming path must decide before it writes the headers.
  const i = src.indexOf('const useModel');
  const j = src.indexOf('res.writeHead');
  assert.ok(i > 0 && j > i,
    'the stream charges after writeHead — an over-quota visitor gets a broken response');
});

test('chat has its own bucket, under the shared ceiling', () => {
  const guard = require('../src/middleware/aiGuard');
  guard._state.global = 0; guard._state.perKey.clear();
  guard._state.day = guard._omanDay();

  const req = ip => ({ headers: {}, session: {}, ip, body: {} });

  // Chat gets more turns than the trip planner's 8, so a visitor asking the
  // bot a handful of questions does not lose their trip plan.
  const anon = Number(process.env.AI_DAILY_CHAT_PER_IP || 30);
  assert.ok(anon > 8, 'the chat bucket is no more generous than the AI one');

  for (let i = 0; i < anon; i++) {
    assert.strictEqual(guard.charge(req('5.5.5.5'), { bucket: 'chat' }), null,
      `chat turn ${i + 1} was refused`);
  }
  const over = guard.charge(req('5.5.5.5'), { bucket: 'chat' });
  assert.ok(over && over.status === 429, 'the chat bucket never runs out');

  // The buckets are separate: that visitor can still plan a trip.
  assert.strictEqual(guard.charge(req('5.5.5.5')), null,
    'chatting used up the trip-planner allowance too');

  // But every chat turn counted against the one ceiling that bounds the bill.
  assert.ok(guard._state.global >= anon,
    'chat turns are not counted in the global ceiling — nothing caps the bill');
});

test('the trip-plan cache key normalises whitespace, not the letter s', () => {
  // The fold used /s+/g instead of /\s+/g: it replaced runs of the letter "s"
  // with a space and left real whitespace alone. So "deserts" and "desserts"
  // folded to the same key and returned each other's cached itinerary, while
  // "5 days" and "5  days" stayed distinct and paid for two plans. The search
  // cache in the same file had it right, which is what gave it away.
  const src = read('src/controllers/aiController.js');
  const m = /const fold = ([\s\S]*?);\r?\n/.exec(src);
  assert.ok(m, 'the cache-key fold is gone');
  assert.ok(!/replace\(\/s\+\/g/.test(src),
    'the fold still strips the letter s instead of whitespace');

  // eslint-disable-next-line no-new-func
  const fold = new Function('return ' + m[1])();
  assert.strictEqual(fold('  5   Days  '), '5 days');
  assert.notStrictEqual(fold('deserts'), fold('desserts'));
  assert.strictEqual(fold('Wahiba Sands'), 'wahiba sands');
  assert.strictEqual(fold(null), '');
});

test('a provider failure answers locally instead of a 502', () => {
  // Found live: the shared Claude key had run out of credit, so every visitor
  // asking the widget a question got "AI service temporarily unavailable"
  // while the local knowledge base sat one call away. The streaming path had
  // always fallen back to it; the JSON path returned a 502.
  const src = read('src/controllers/chatController.js');
  const i = src.indexOf('} catch (err) {');
  assert.ok(i > 0, 'the chat handler lost its catch');
  const body = src.slice(i, i + 1200);
  assert.ok(!/status\(502\)/.test(body),
    'a provider failure is still shown to the visitor as an error');
  assert.match(body, /localReply\(/, 'the catch does not fall back to the local reply');
  assert.match(body, /success: true/, 'the fallback is not returned as an answer');
});
