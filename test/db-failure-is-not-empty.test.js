const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const read = p => fs.readFileSync(path.join(root, p), 'utf8');

/**
 * A failed query is not an empty table.
 *
 * readAll() and findAllWhere() both logged the error and returned [] — which
 * is exactly what made findPage look broken for months (a bad column name
 * errored, the catch swallowed it, and the caller got an empty page it could
 * not tell from "no matches"). findPage was fixed to throw. These two were
 * left as they were, and here the silence is worse than misleading:
 *
 *   _treasurySnapshot adds up every paid booking to show the company's vault
 *   balance. A timed-out bookings.readAll() reported the platform's entire
 *   commission income as ZERO, with nothing on screen to say the query had
 *   failed. CLAUDE.md warns about exactly this: "admin aggregates that still
 *   call readAll() will silently show zeros as the table grows."
 *
 * And bookingService's capacity check reads the guide's existing bookings with
 * findAllByField: [] on error reads as "this guide has nothing booked", so the
 * double-booking backstop failed OPEN. Throwing makes it refuse instead.
 */

test('readAll and findAllWhere throw instead of returning an empty list', () => {
  const src = read('src/models/SupabaseDB.js');
  for (const fn of ['readAll', 'findAllWhere']) {
    const m = new RegExp(`async ${fn}\\(.*?\\) \\{[\\s\\S]*?\\n  \\}`).exec(src);
    assert.ok(m, `${fn} is gone`);
    assert.match(m[0], /throw new Error/, `${fn} still swallows the error`);
    assert.ok(!/if \(error\) \{[^}]*return \[\];/.test(m[0]),
      `${fn} still returns [] on failure`);
  }
  // findPage's fix must stay in place too.
  assert.match(src, /async findPage\(/);
});

test('every call site can take a throw', () => {
  // Checked by hand when this shipped: each call is either inside a handler's
  // try/catch (which answers with a friendly bilingual error) or carries its
  // own .catch(() => []) because it genuinely tolerates a missing table.
  // This test pins the ones that rely on .catch, so nobody removes it.
  const admin = read('src/controllers/adminController.js');
  const snap = admin.slice(admin.indexOf('async function _treasurySnapshot'),
    admin.indexOf('async function _treasurySnapshot') + 800);
  // The two tables that may not exist yet keep their own catch…
  assert.match(snap, /expenses\.readAll\(\)\.catch\(\(\) => \[\]\)/);
  assert.match(snap, /treasuryDB\.readAll\(\)\.catch\(\(\) => \[\]\)/);
  // …and the two that carry the money must NOT, so a failure is loud.
  assert.ok(!/users\.readAll\(\)\.catch/.test(snap),
    'the treasury swallows a failed users read again');
  assert.ok(!/bookings\.readAll\(\)\.catch/.test(snap),
    'the treasury would report commission income as zero again');

  // And its caller turns the throw into a friendly answer rather than a crash.
  const i = admin.indexOf('exports.treasury =');
  assert.match(admin.slice(i, i + 120), /try \{/,
    'the treasury handler no longer catches');
});

test('the double-booking backstop fails closed', () => {
  const src = read('src/services/bookingService.js');
  const i = src.indexOf("bookings.findAllByField('guideId'");
  assert.ok(i > 0, 'the capacity check no longer reads existing bookings');
  // No .catch here: an unreadable booking list must refuse the booking, not
  // wave it through as "nothing booked".
  assert.ok(!/findAllByField\('guideId', guideId\)\.catch/.test(src),
    'a failed read would read as an empty calendar and allow a double booking');
});

test('a single-row read still answers null rather than throwing', () => {
  // findById and findByField are deliberately left alone. Hundreds of call
  // sites read null as "no such record" and answer 404, which is the safe
  // direction, and the new suspension gate documents its own fail-open.
  // Changing them wholesale on a live platform is a separate decision.
  const src = read('src/models/SupabaseDB.js');
  const byId = /async findById\([\s\S]*?\n  \}/.exec(src);
  assert.ok(byId, 'findById is gone');
  assert.match(byId[0], /return null;/);
});
