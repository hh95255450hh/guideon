const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const PUBLIC = path.join(__dirname, '..', 'public');
const APP = fs.readFileSync(path.join(__dirname, '..', 'src', 'app.js'), 'utf8');

const EVENTS = 'click|dblclick|change|input|submit|keyup|keydown|keypress|focus|blur|mouseover|mouseenter|mouseleave|load|error';
const INLINE = new RegExp('\\son(?:' + EVENTS + ')=', 'g');

/**
 * The site is served script-src-attr 'none', so an inline event handler never
 * runs — not ours and, far more importantly, not one an attacker stores in a
 * profile field. CSP cannot tell the two apart, which is why ours had to go.
 *
 * These tests are the thing that keeps it true: one inline handler added back
 * anywhere is a dead control that nothing else would report, because the
 * browser blocks it in silence.
 */

// Prose about a handler is not a handler. Block comments count as much as
// line ones — a continuation line inside a block need not start with *.
function stripComments(src) {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .split('\n')
    .filter(l => {
      const t = l.trim();
      return !t.startsWith('//') && !t.startsWith('*');
    })
    .join('\n');
}

const inlineHandlersIn = src => [...stripComments(src).matchAll(INLINE)].map(m => m[0].trim());

const htmlPages = () => fs.readdirSync(PUBLIC).filter(f => f.endsWith('.html'));
const sharedScripts = () => fs.readdirSync(path.join(PUBLIC, 'js')).filter(f => f.endsWith('.js'));

test('csp: the policy blocks inline handlers outright', () => {
  assert.ok(/scriptSrcAttr:\s*\["'none'"\]/.test(APP),
    "script-src-attr must be 'none' — note that DELETING the directive does not " +
    'block anything, because CSP then falls back to script-src, which allows ' +
    "'unsafe-inline'");
});

test('csp: no page ships an inline event handler', () => {
  const offenders = [];
  for (const page of htmlPages()) {
    const found = inlineHandlersIn(fs.readFileSync(path.join(PUBLIC, page), 'utf8'));
    if (found.length) offenders.push(`${page}: ${found.slice(0, 4).join(' ')}`);
  }
  assert.deepStrictEqual(offenders, [],
    'these would be blocked by CSP and fail silently — wire them through gd-actions.js');
});

test('csp: no shared script renders an inline event handler', () => {
  // These are injected into pages at runtime, so a handler here lands on every
  // page that loads the script. It was exactly this that broke the chat widget
  // the first time the policy was tightened.
  const offenders = [];
  for (const script of sharedScripts()) {
    const found = inlineHandlersIn(fs.readFileSync(path.join(PUBLIC, 'js', script), 'utf8'));
    if (found.length) offenders.push(`js/${script}: ${found.slice(0, 4).join(' ')}`);
  }
  assert.deepStrictEqual(offenders, []);
});

test('csp: every wired control has a handler registered somewhere', () => {
  // The one real regression risk of the conversion: markup points at a name
  // nothing registers and the control is simply dead. This reads names written
  // inside template literals too, which no amount of loading a page in a
  // browser would reach without being signed in.
  const registrationsIn = src => [...src.matchAll(/gdAction\(\s*['"]([^'"]+)['"]/g)].map(m => m[1]);

  const runtime = new Set(registrationsIn(
    fs.readFileSync(path.join(PUBLIC, 'js', 'gd-actions.js'), 'utf8')));

  const orphans = [];
  for (const page of htmlPages()) {
    const src = fs.readFileSync(path.join(PUBLIC, page), 'utf8');
    const used = new Set([...src.matchAll(/data-act-[a-z]+="([^"]+)"/g)].map(m => m[1]));
    if (!used.size) continue;

    const known = new Set([...runtime, ...registrationsIn(src)]);
    for (const m of src.matchAll(/src="\/js\/([a-z0-9-]+\.js)/gi)) {
      const f = path.join(PUBLIC, 'js', m[1]);
      if (fs.existsSync(f)) registrationsIn(fs.readFileSync(f, 'utf8')).forEach(n => known.add(n));
    }

    assert.ok(/gd-actions\.js/.test(src),
      `${page} wires controls with data-act-* but never loads gd-actions.js`);
    [...used].filter(u => !known.has(u)).forEach(u => orphans.push(`${page}: ${u}`));
  }
  assert.deepStrictEqual(orphans, [],
    'these controls are wired to handlers nothing registers — they do nothing when clicked');
});

test('csp: a data-act name never carries code', () => {
  // The attribute holds a NAME. If an expression ever ends up in one, the
  // conversion has been misunderstood and the value is attacker-reachable.
  for (const page of htmlPages()) {
    const src = fs.readFileSync(path.join(PUBLIC, page), 'utf8');
    for (const m of src.matchAll(/data-act-[a-z]+="([^"]*)"/g)) {
      assert.match(m[1], /^[A-Za-z_$][\w$]*$/,
        `${page}: data-act value "${m[1]}" is not a plain handler name`);
    }
  }
});
