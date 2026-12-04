const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const svcPath = path.join(root, 'src', 'services', 'emailService.js');
const src = fs.readFileSync(svcPath, 'utf8');

/**
 * Names, destinations and review comments were interpolated raw into the HTML
 * of emails sent BY Guideon. A full name of
 *   <a href="https://evil.example">Verify your account</a>
 * became a live link inside a genuine platform email, in the counterparty's
 * inbox, from the platform's own sending domain — a phishing vector the
 * recipient has every reason to trust, and one that burns the sending
 * reputation the whole product depends on.
 *
 * Nothing on the website was at risk: this is the email body, which no
 * frontend escaper ever touches.
 */

test('escHtml escapes what matters and nothing else', () => {
  const { escHtml } = loadHelpers();
  assert.strictEqual(escHtml('<a href="x">hi</a>'),
    '&lt;a href=&quot;x&quot;&gt;hi&lt;/a&gt;');
  assert.strictEqual(escHtml("O'Brien & Sons"), 'O&#39;Brien &amp; Sons');
  assert.strictEqual(escHtml(null), '');
  assert.strictEqual(escHtml(undefined), '');
  assert.strictEqual(escHtml(0), '0');
  // Arabic and ordinary punctuation must survive untouched — these templates
  // are bilingual.
  assert.strictEqual(escHtml('نزوى — رحلة'), 'نزوى — رحلة');
});

test('safeData escapes every string, keeps the recipient address', () => {
  const { safeData } = loadHelpers();
  const out = safeData({
    email: 'guide@example.com',
    name: '<b>Bob</b>',
    destination: 'Nizwa & Bahla',
    languages: ['<i>Arabic</i>', 'English'],
    rating: 5,
    nested: { x: '<script>' },
  });
  assert.strictEqual(out.email, 'guide@example.com', 'the recipient must not be escaped');
  assert.strictEqual(out.name, '&lt;b&gt;Bob&lt;/b&gt;');
  assert.strictEqual(out.destination, 'Nizwa &amp; Bahla');
  assert.deepStrictEqual(out.languages, ['&lt;i&gt;Arabic&lt;/i&gt;', 'English']);
  assert.strictEqual(out.rating, 5, 'a number must stay a number');

  // It must not recurse: a regex sweep once rewrote Object.entries(data) inside
  // safeData itself into Object.entries(safeData(data)), which would have hung
  // the first email the server ever sent.
  assert.ok(!/Object\.entries\(safeData/.test(src),
    'safeData calls itself — the first email will never send');
  assert.strictEqual(safeData(null), null);
  assert.strictEqual(safeData('x'), 'x');
});

test('every template in the exports map takes the escaped copy', () => {
  const map = src.slice(src.indexOf('module.exports = {'));
  // Each wrapper looks like: send(data.email, <subject>, template(...))
  const calls = [...map.matchAll(/,\s*([a-zA-Z][a-zA-Z0-9]*)\((safeData\(data\)|data)\)\)/g)];
  assert.ok(calls.length >= 18, `only found ${calls.length} template calls — did the map change shape?`);
  const raw = calls.filter(c => c[2] === 'data').map(c => c[1]);
  assert.deepStrictEqual(raw, [],
    'these templates still get the raw payload: ' + raw.join(', '));
});

test('a subject line keeps the raw value', () => {
  // A subject is not HTML. Escaping it would put a literal &amp; in the
  // recipient's inbox.
  const map = src.slice(src.indexOf('module.exports = {'));
  assert.match(map, /subject|Booking request sent — \$\{data\.destination\}/,
    'the subject lines changed shape');
  assert.ok(!/`[^`]*\$\{escHtml\(data\./.test(map), 'a subject is being escaped');
});

test('the real templates escape a hostile name', () => {
  const email = require('../src/services/emailService');
  const html = email.notificationEmail({
    title: '<img src=x onerror=alert(1)>',
    body: '<a href="https://evil.example">click</a>',
    link: '/x',
  });
  assert.match(html, /&lt;img src=x/, 'the title went in raw');
  assert.match(html, /&lt;a href=&quot;https:\/\/evil\.example&quot;/, 'the body went in raw');
  assert.ok(!/<img src=x/.test(html), 'a live img tag reached the email');
  assert.ok(!/<a href="https:\/\/evil\.example"/.test(html), 'a live link reached the email');
});

test('the ad-hoc Q&A email escapes too', () => {
  // emailService.send() takes finished HTML, so a caller that builds its own
  // body has to escape at the call site. qaController built one from the
  // tourist's question.
  const qa = fs.readFileSync(
    path.join(root, 'src', 'controllers', 'qaController.js'), 'utf8');
  const i = qa.indexOf('emailService.send');
  const body = qa.slice(i, i + 600);
  for (const v of ['guide.fullName', 'q.question']) {
    assert.ok(body.includes('esc(' + v + ')'), `${v} is still raw in the email body`);
  }
  assert.ok(!/\$\{question\}/.test(body), 'the raw question is still interpolated');
  // And both free-text fields are capped; only a 5-character minimum existed.
  assert.match(qa, /question: String\(question\)\.trim\(\)\.slice\(0, \d+\)/);
  assert.match(qa, /answer: String\(answer\)\.trim\(\)\.slice\(0, \d+\)/);
});

function loadHelpers() {
  // The file is CRLF, so the closing brace is preceded by \r\n.
  const esc = /const EMAIL_ESC[\s\S]*?\r?\n}\r?\n/.exec(src);
  const safe = /function safeData\(data\)[\s\S]*?\r?\n}/.exec(src);
  assert.ok(esc, 'escHtml is gone from emailService');
  assert.ok(safe, 'safeData is gone from emailService');
  // eslint-disable-next-line no-new-func
  return new Function(esc[0] + '\n' + safe[0] +
    '\n; return { escHtml, safeData };')();
}
