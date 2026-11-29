const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const ADMIN = fs.readFileSync(path.join(__dirname, '..', 'public', 'admin.html'), 'utf8');

// A provider controls these on its own row and can set them with nothing but a
// login (PUT /api/auth/profile). The admin panel rendered several of them as
// raw HTML, so a stored <img onerror> ran in a super-admin's session — and the
// site's CSP allows inline handlers (script-src-attr 'unsafe-inline'), so it
// offered no second line of defence. Every one of these must be escaped.
// The exact raw forms that were exploitable, spelled out rather than matched
// loosely: a loose pattern reads the surrounding ternary (whose condition
// mentions the field harmlessly) and reports a field that IS escaped.
const RAW_FORMS = [
  '${c.companyServices.join(', '${c.companyDestinations.join(',
  // Note the `||`: `${c.companyRegNo ?` is the ternary's condition, which is
  // harmless — only the value position matters.
  '${c.companyDescription}', '${c.companyWebsite}', '${c.companyRegNo ||',
  '${c.companyRegNo}', '<code>${g.licenceNumber}',
  '${g.specialisations.join(', '${g.languages.join(', '${g.licenceNumber',
  '${t.teamCategory}', '${t.teamDescription}',
  "${(c.companyServices||[]).slice(0,3).join(", "${(c.companyDestinations||[]).slice(0,3).join(",
  "${(t.teamDescription||'').slice(0,60)}",
];

test('admin panel: provider-controlled fields are never raw in the DOM', () => {
  const found = RAW_FORMS.filter(f => ADMIN.includes(f));
  assert.deepStrictEqual(found, [],
    'these render provider-controlled data unescaped — wrap them in gdEsc/gdSafeUrl');
});

test('admin panel: every escaper it relies on is actually loaded', () => {
  // gdEsc and gdSafeUrl come from common-widgets.js; if that stops loading,
  // every call above throws and the panel renders nothing — a loud failure
  // rather than a silent return to unescaped output, but worth pinning.
  assert.ok(/common-widgets\.js/.test(ADMIN), 'admin.html must load common-widgets.js');
});

test('admin panel: the audit log escapes its own fields', () => {
  // details carries user-supplied values; JSON.stringify escapes quotes for
  // JavaScript, not < and > for HTML, so the tag still injects without this.
  assert.ok(ADMIN.includes('gdEsc(JSON.stringify(e.details, null, 1))'),
    'audit-log details must be HTML-escaped, not just JSON-encoded');
  assert.ok(ADMIN.includes('gdEsc(e.ip'), 'audit-log ip must be escaped');
  assert.ok(ADMIN.includes('gdEsc(e.targetId)'), 'audit-log targetId must be escaped');
});

test('admin panel: attachment links go through the URL guard', () => {
  assert.ok(!/\$\{m\.attachmentUrl\}/.test(ADMIN),
    'attachmentUrl must never be interpolated raw into href/src');
  assert.ok(ADMIN.includes('gdSafeUrl(m.attachmentUrl)'));
});

test('profile update bounds what a provider can store', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'controllers', 'authController.js'), 'utf8');
  const body = src.slice(src.indexOf('exports.updateProfile'), src.indexOf('exports.updateProfile') + 3000);
  for (const [field, helper] of [
    ['companyName', 'text('], ['companyRegNo', 'text('], ['companyDescription', 'text('],
    ['companyServices', 'list('], ['companyDestinations', 'list('],
  ]) {
    const line = body.split('\n').find(l => l.includes(`changes.${field} =`));
    assert.ok(line, `${field} assignment not found`);
    assert.ok(line.includes(helper),
      `${field} is stored unbounded — it must go through ${helper}…)`);
  }
});
