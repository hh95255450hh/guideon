const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.join(__dirname, '..');

/**
 * The guide dashboard's trip-request card rendered a tourist's own words into
 * HTML with no escaping at all:
 *
 *   ${t.notes}  ${t.destination}  ${t.specialisation}  ${t.touristName}
 *
 * Every one of those is typed by a TOURIST into the trip-request form, so any
 * tourist could run script in a guide's dashboard. The booking cards did the
 * same with `b.specialRequests` and `b.touristName`, and the admin panel
 * rendered the same names inside an attribute — `data-name="${t.fullName}"` —
 * where one double quote ends the attribute and the rest becomes markup.
 *
 * 69 interpolations across four pages. These tests keep them escaped.
 */

const PAGES = ['guide-dashboard.html', 'company-dashboard.html',
  'tourist-dashboard.html', 'admin.html'];

function read(p) { return fs.readFileSync(path.join(ROOT, 'public', p), 'utf8'); }

// Fields that carry text somebody typed. A number or an enum is not one.
const USER_FIELDS = [
  'notes', 'specialRequests', 'destination', 'specialisation', 'touristName',
  'touristEmail', 'fullName', 'companyName', 'teamName', 'teamGovernorate',
  'nationality', 'otherName', 'offerLabel', 'includes', 'invoiceNo',
];

test('no user-supplied field reaches innerHTML unescaped', () => {
  const bad = [];
  for (const page of PAGES) {
    const s = read(page);
    const lines = s.split(/\r?\n/);
    lines.forEach((line, i) => {
      if (!/<[a-z][a-z0-9]*[ >]/i.test(line)) return;
      for (const m of line.matchAll(/\$\{([^{}]+)\}/g)) {
        const expr = m[1];
        // An escaper anywhere in the expression covers it.
        if (/\b(gdEsc|gdE|gdSafeUrl|gdU|coEsc|coUrl|tdEsc|tdUrl|esc|admEsc|jattr|_esc|_clip|escapeHtml|encodeURIComponent)\s*\(/.test(expr)) continue;
        const field = expr.match(/\.\s*([A-Za-z_$][\w$]*)\s*(?:\||\?|$|\))/);
        if (!field || !USER_FIELDS.includes(field[1])) continue;
        bad.push(`${page}:${i + 1} \${${expr.trim().slice(0, 60)}}`);
      }
    });
  }
  assert.deepStrictEqual(bad, [],
    'these print whatever the user typed as markup:\n' + bad.join('\n'));
});

test('every escaper the dashboards call is actually defined', () => {
  // A render that calls gdE() where no gdE exists throws, and the panel it
  // belongs to renders empty — a silent blank section, not an error anyone
  // sees. The names are file-local, so each page must define its own.
  const NEEDED = {
    'guide-dashboard.html': ['gdE', 'gdU'],
    'company-dashboard.html': ['coEsc', 'coUrl'],
    'tourist-dashboard.html': ['tdEsc', 'tdUrl'],
  };
  for (const [page, fns] of Object.entries(NEEDED)) {
    const s = read(page);
    for (const fn of fns) {
      assert.ok(new RegExp(`function\\s+${fn}\\s*\\(`).test(s),
        `${page} calls ${fn}() but never defines it`);
    }
  }
});

test('the fallback escaper does not quietly pass text through', () => {
  // These helpers defer to window.gdEsc, which common-widgets.js defines at
  // the END of the page. A `|| (s => s)` fallback would make every early
  // render unescaped, which is how this class of bug survives a review.
  for (const page of PAGES) {
    const s = read(page);
    assert.ok(!/gdEsc\s*\|\|\s*\(\s*s\s*=>\s*s\s*\)/.test(s),
      `${page} falls back to an identity "escaper"`);
  }
});

test('every inline script still parses', () => {
  // The escaping pass rewrote text inside template literals on 70-odd lines.
  // A dropped brace there is a blank dashboard in production, and no unit
  // test of a controller would notice.
  const files = [];
  (function walk(d) {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      if (['vendor', 'node_modules', 'i18n'].includes(e.name)) continue;
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (/\.(html|js)$/.test(e.name)) files.push(p);
    }
  })(path.join(ROOT, 'public'));

  let blocks = 0;
  for (const f of files) {
    const s = fs.readFileSync(f, 'utf8');
    const chunks = f.endsWith('.js') ? [s]
      : [...s.matchAll(/<script(?![^>]*\bsrc=)(?![^>]*ld\+json)[^>]*>([\s\S]*?)<\/script>/gi)].map(m => m[1]);
    for (const code of chunks) {
      if (!code.trim()) continue;
      blocks++;
      assert.doesNotThrow(() => new vm.Script(code),
        `${path.relative(ROOT, f)} has a script block that does not parse`);
    }
  }
  assert.ok(blocks > 80, `only ${blocks} script blocks scanned`);
});

test('every JSON-LD block is valid JSON', () => {
  // An invalid block is ignored silently by search engines: the page keeps
  // working and the rich result just never appears.
  const files = fs.readdirSync(path.join(ROOT, 'public')).filter(f => f.endsWith('.html'));
  for (const f of files) {
    const s = read(f);
    for (const m of s.matchAll(/<script[^>]*ld\+json[^>]*>([\s\S]*?)<\/script>/gi)) {
      assert.doesNotThrow(() => JSON.parse(m[1]), `${f}: invalid JSON-LD`);
    }
  }
});
