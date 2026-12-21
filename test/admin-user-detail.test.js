const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const read = p => fs.readFileSync(path.join(root, p), 'utf8');
const ctrl  = read('src/controllers/adminController.js');
const routes = read('src/routes/admin.js');
const admin = read('public/admin.html');

/**
 * The admin user-detail dialog.
 *
 * Tourists have no public profile page, so this dialog is the only place an
 * admin can read a tourist's full record. Two house rules shape it:
 *
 *   - Authorization is app-only (the service-role key bypasses RLS), so the
 *     route needs its own permission gate.
 *   - Never return a raw user row. publicUser() drops the auth secrets, but
 *     it is a deny-list over a whole row: a column added to `users` later
 *     would ride along into this response without anyone deciding it should.
 *     The handler names the fields it sends instead.
 */

test('the detail route is gated, and by the right permission', () => {
  const m = /router\.get\('\/users\/:id\/detail',\s*(.+?),\s*admin\.userDetail\);/.exec(routes);
  assert.ok(m, 'the detail route is missing or no longer gated');
  // Reading a profile is the same power as reading the user lists, which are
  // view_users — not edit_users, which would deny read-only staff.
  assert.match(m[1], /requirePermission\('view_users'\)/);
});

test('the response is an explicit field list, not a whole row', () => {
  const m = /const DETAIL_FIELDS = \[([\s\S]*?)\];/.exec(ctrl);
  assert.ok(m, 'DETAIL_FIELDS is gone — the handler may be sending a raw row');
  const fields = m[1];
  for (const f of ['id', 'fullName', 'email', 'phone', 'createdAt']) {
    assert.ok(fields.includes(`'${f}'`), `DETAIL_FIELDS no longer sends ${f}`);
  }
  // None of the secrets, even though publicUser would also drop them.
  for (const bad of ['password', 'twoFactorSecret', 'resetPasswordToken',
                     'emailVerifyToken', 'fcmToken', 'googleId']) {
    assert.ok(!fields.includes(`'${bad}'`), `DETAIL_FIELDS leaks ${bad}`);
  }
  const body = /exports\.userDetail = async \(req, res\) => \{[\s\S]*?\n\};/.exec(ctrl);
  assert.ok(body, 'userDetail is gone');
  assert.match(body[0], /for \(const f of DETAIL_FIELDS\)/,
    'the handler no longer filters through DETAIL_FIELDS');
  assert.match(body[0], /publicUser\(user\)/,
    'the handler skipped publicUser — keep both layers');
});

test('only money that arrived is counted as paid', () => {
  const body = /exports\.userDetail = async \(req, res\) => \{[\s\S]*?\n\};/.exec(ctrl)[0];
  // A pending or cancelled booking carries a totalAmount too; summing those
  // would report a figure the platform never received.
  assert.match(body, /filter\(b => b\.isPaid === true\)/);
  assert.match(body, /paid\.reduce\(/);
  assert.ok(!/list\.reduce\(/.test(body), 'the total sums every booking, paid or not');
});

test('a provider reads by guideId, a tourist by touristId', () => {
  const body = /exports\.userDetail = async \(req, res\) => \{[\s\S]*?\n\};/.exec(ctrl)[0];
  // Reading the wrong column silently shows an empty history, which looks
  // like "this user has never booked" rather than a bug.
  assert.match(body, /const isProvider = user\.userType === 'guide' \|\| user\.userType === 'company'/);
  assert.match(body, /isProvider \? 'guideId' : 'touristId'/);
});

test('a missing user is a 404, not an empty dialog', () => {
  const body = /exports\.userDetail = async \(req, res\) => \{[\s\S]*?\n\};/.exec(ctrl)[0];
  assert.match(body, /if \(!user\) return res\.status\(404\)/);
});

test('the tourist name opens the dialog, with no inline handler', () => {
  // CSP: nothing under public/ may use onclick=; actions go through
  // data-act-click + gdAction.
  assert.match(admin, /data-act-click="userDetail_row" data-id="\$\{window\.gdEsc\(String\(t\.id\)\)\}"/);
  assert.match(admin, /gdAction\("userDetail_row",\s*function \(e, d\) \{ e\.preventDefault\(\); openUserDetail\(d\.id, d\.name\); \}\);/);
  assert.match(admin, /gdAction\("closeUserDetail"/);
});

test('every user-supplied value in the dialog is escaped', () => {
  const m = /function _udRender\(d\)\{[\s\S]*?\n\}/.exec(admin);
  assert.ok(m, '_udRender is gone');
  const body = m[0];
  // The 2026-11-30 pentest found stored XSS in this panel: any field a user
  // fills must go through gdEsc before it reaches innerHTML.
  for (const f of ['u.fullName', 'u.nationality', 'u.email', 'u.userType']) {
    const re = new RegExp('E\\(' + f.replace('.', '\\.'));
    assert.match(body, re, `${f} is not escaped`);
  }
  assert.match(body, /const E = window\.gdEsc/);
  // tel:/wa.me hrefs are built from digits only, so a crafted phone cannot
  // close the attribute or inject a second one.
  assert.match(body, /replace\(\/\[\^\\d\+\]\/g, ''\)/);
  // The star row is clamped: a rating of 500 must not repeat 500 characters.
  assert.match(body, /Math\.max\(0, Math\.min\(5, parseInt\(r\.rating\) \|\| 0\)\)/);
});

test('the dialog says so when it cannot load', () => {
  const m = /async function openUserDetail\(id, name\)\{[\s\S]*?\n\}/.exec(admin);
  assert.ok(m, 'openUserDetail is gone');
  assert.match(m[0], /catch \(e\)/);
  assert.match(m[0], /تعذّر تحميل تفاصيل المستخدم/);
  assert.ok(!/catch\s*\{\s*\}/.test(m[0]), 'it swallows the failure silently');
});
