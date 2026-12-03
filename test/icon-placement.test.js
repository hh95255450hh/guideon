const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');

/**
 * The project replaces emoji with Bootstrap Icons. An earlier sweep did that
 * with a plain find-and-replace, which put <i class="bi ..."> in two places it
 * cannot work:
 *
 *   placeholder="<i class="bi bi-search"></i> بحث"
 *     The inner double quote ENDS the attribute. The browser reads
 *     placeholder="<i class=" plus three junk attributes, and the field shows
 *     raw markup to the user. Attributes hold text, never markup.
 *
 *   el.textContent = '<i class="bi bi-exclamation-triangle"></i> أدخل مبلغاً'
 *     textContent does not parse HTML, so every validation message on the
 *     finance screen and both dashboards printed the tag itself.
 *
 * 41 occurrences across six files. These scans keep them from coming back.
 */

function sources() {
  const out = [];
  (function walk(dir) {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (e.name === 'vendor' || e.name === 'node_modules' || e.name === 'i18n') continue;
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (/\.(html|js)$/.test(e.name)) out.push(p);
    }
  })(path.join(ROOT, 'public'));
  return out;
}

const FILES = sources();

test('the scan sees the whole frontend', () => {
  assert.ok(FILES.length > 30, `only found ${FILES.length} files`);
});

test('no icon tag inside an HTML attribute', () => {
  const bad = [];
  const re = /\b(placeholder|title|aria-label|alt|value|content|data-[a-z-]+)="[^"]*?<i class="bi/g;
  for (const f of FILES) {
    const s = fs.readFileSync(f, 'utf8');
    for (const m of s.matchAll(re)) {
      bad.push(`${path.relative(ROOT, f)}:${s.slice(0, m.index).split('\n').length} ${m[1]}`);
    }
  }
  assert.deepStrictEqual(bad, [], 'an attribute cannot contain markup:\n' + bad.join('\n'));
});

test('no icon tag assigned through textContent', () => {
  // Scan to the end of the STATEMENT, not to the end of the first string
  // literal: the map editor's hint was a two-branch ternary spread over two
  // lines, so a literal-only scan walked straight past the branch that
  // printed `<i class="bi bi-geo-alt-fill" …></i> الوضع الحالي` at the user.
  const bad = [];
  const re = /\.(textContent|innerText)\s*=/g;
  for (const f of FILES) {
    const s = fs.readFileSync(f, 'utf8');
    for (const m of s.matchAll(re)) {
      // The assignment's own line, plus any continuation lines — a line that
      // ends on an operator has not finished the expression yet.
      const rest = s.slice(m.index).split('\n');
      let stmt = rest[0];
      for (let k = 1; k < 4 && /[?:=+|&(]\s*$/.test(stmt); k++) stmt += '\n' + rest[k];
      if (!/<i class="bi bi-/.test(stmt)) continue;
      bad.push(`${path.relative(ROOT, f)}:${s.slice(0, m.index).split('\n').length}`);
    }
  }
  assert.deepStrictEqual(bad, [], 'textContent shows the tag to the user:\n' + bad.join('\n'));
});

test('no icon tag inside an element that cannot render markup', () => {
  // <option>, <textarea> and <title> hold text, not elements. An icon put
  // there is shown as the literal tag — 19 of the expense-type options on the
  // finance screen read `<i class="bi bi-briefcase"></i> راتب` in the dropdown.
  const bad = [];
  const re = /<(option|textarea|title)\b[^>]*>[^<]*<i class="bi/g;
  for (const f of FILES) {
    const s = fs.readFileSync(f, 'utf8');
    for (const m of s.matchAll(re)) {
      bad.push(`${path.relative(ROOT, f)}:${s.slice(0, m.index).split('\n').length} <${m[1]}>`);
    }
  }
  assert.deepStrictEqual(bad, [], 'these render the tag as text:\n' + bad.join('\n'));
});

test('no icon class that the vendored stylesheet does not define', () => {
  const css = fs.readFileSync(
    path.join(ROOT, 'public', 'vendor', 'bootstrap-icons', 'bootstrap-icons.min.css'), 'utf8');
  const have = new Set([...css.matchAll(/\.bi-([a-z0-9-]+)::before/g)].map(m => m[1]));
  assert.ok(have.size > 1500, `only ${have.size} icons parsed out of the stylesheet`);
  const missing = new Set();
  for (const f of FILES) {
    const s = fs.readFileSync(f, 'utf8');
    for (const m of s.matchAll(/class="[^"]*\bbi bi-([a-z0-9-]+)/g)) {
      if (!have.has(m[1])) missing.add(`bi-${m[1]} (${path.relative(ROOT, f)})`);
    }
  }
  assert.deepStrictEqual([...missing], [],
    'a name that is not in the font renders as nothing at all');
});

test('the public place-type tables use icons, not emoji', () => {
  // region.html, regions.html and gd-map.js each hold a lookup of place type
  // to glyph; all three fed emoji into the map pins and the filter chips.
  const emoji = /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\u{2B00}-\u{2BFF}\u{1F000}-\u{1F0FF}]/u;
  for (const rel of ['public/region.html', 'public/regions.html', 'public/js/gd-map.js']) {
    const s = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    const lines = s.split(/\r?\n/).filter(l => /glyph\s*:/.test(l) || /TYPE_GLYPH/.test(l));
    assert.ok(lines.length, `${rel} should still have a glyph table`);
    for (const l of lines) {
      assert.ok(!emoji.test(l), `${rel} still has an emoji glyph: ${l.trim().slice(0, 80)}`);
    }
  }
});
