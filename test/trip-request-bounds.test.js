const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const src = fs.readFileSync(path.join(root, 'src/controllers/tripController.js'), 'utf8');

/**
 * A trip request is the one tourist-written record that fans OUT: every field
 * is pasted into a notification body delivered to as many as 25 guides by
 * in-app, email, push and WhatsApp. Nothing bounded any of it — notes could be
 * megabytes, and groupSize was whatever parseInt accepted.
 */

test('every tourist-written field is capped', () => {
  const i = src.indexOf('exports.createRequest');
  const body = src.slice(i, src.indexOf('exports.myRequests'));

  const m = /const cap = ([\s\S]*?);\r?\n/.exec(body);
  assert.ok(m, 'the cap helper is gone — the fields are stored as sent again');
  // eslint-disable-next-line no-new-func
  const cap = new Function('return ' + m[1])();
  assert.strictEqual(cap('  Nizwa  ', 120), 'Nizwa');
  assert.strictEqual(cap('x'.repeat(5000), 120).length, 120);
  assert.strictEqual(cap(null, 120), '');
  assert.strictEqual(cap({}, 120), '[object Object]'.slice(0, 120));

  for (const f of ['destination', 'startDate', 'endDate', 'language',
    'specialisation', 'budget', 'notes']) {
    assert.match(body, new RegExp(`${f}:\\s*(cap\\(|\\w+,)`),
      `${f} is stored without a cap`);
    assert.match(body, new RegExp(`${f}:\\s*cap\\(`), `${f} is not capped`);
  }
});

test('groupSize is bounded at both ends', () => {
  const i = src.indexOf('exports.createRequest');
  const body = src.slice(i, src.indexOf('exports.myRequests'));
  const m = /groupSize:\s*(.*?),\r?\n/.exec(body);
  assert.ok(m, 'groupSize is gone');
  const f = (groupSize) => {
    // eslint-disable-next-line no-new-func
    return new Function('groupSize', 'return ' + m[1])(groupSize);
  };
  assert.strictEqual(f('4'), 4);
  assert.strictEqual(f(undefined), 1);
  assert.strictEqual(f(0), 1);
  assert.strictEqual(f(-9), 1);
  assert.strictEqual(f('999999'), 100);
  assert.strictEqual(f('abc'), 1);
});

test('the request id cannot collide', () => {
  // 'trip-' + Date.now() gives two requests in the same millisecond the same
  // id. The uuid import was already at the top of the file, unused.
  assert.ok(!/id:\s*'trip-' \+ Date\.now\(\)/.test(src),
    'the id is back to a millisecond timestamp');
  assert.match(src, /id:\s*'trip-' \+ uuidv4\(\)/);
  assert.match(src, /require\('uuid'\)/);
});

test('the notification fan-out is bounded', () => {
  // Posting in a loop sent an unlimited number of emails and WhatsApp
  // messages to real guides — 25 per request, with nothing limiting requests.
  assert.match(src, /MAX_OPEN/, 'the open-request cap is gone');
  const i = src.indexOf('MAX_OPEN');
  const body = src.slice(i, i + 700);
  assert.match(body, /status === 'open'/, 'the cap counts the wrong requests');
  assert.match(body, /status\(429\)/);
  assert.match(body, /[؀-ۿ]/, 'the refusal is not bilingual');
  // The fan-out cap on the other side is still there.
  assert.match(src, /slice\(0, 25\)/, 'the 25-guide fan-out cap was removed');
  // A failed lookup must not block a legitimate request.
  assert.match(body, /\.catch\(\(\) => \[\]\)/,
    'a lookup failure would refuse an honest trip request');
});
