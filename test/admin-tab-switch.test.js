const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const root = path.join(__dirname, '..');
const admin = fs.readFileSync(path.join(root, 'public/admin.html'), 'utf8');

/**
 * Opening a tab from code, not from a tab click.
 *
 * Two admin features open a tab on the user's behalf: clicking a tourist's
 * name in the Activity timeline (goToTourist) and the chat button on any user
 * row (messageUser). Both looked the tab button up with
 *
 *     document.querySelector('.admin-tab[onclick*="\'tourists\'"]')
 *
 * which stopped matching anything when the tabs moved from inline onclick to
 * data-act-click for CSP — the attribute it searches for no longer exists.
 *
 * The two failed differently, and both looked like "nothing happens":
 *   - goToTourist passed the null straight to showTab, where an unguarded
 *     `btn.classList.add('active')` threw. That line sits ABOVE the loader
 *     dispatch, so the panel switched and then sat on its static "Loading…"
 *     placeholder forever — which is exactly what the screenshot showed.
 *   - messageUser guarded with `if (btn)`, so it silently skipped the tab
 *     switch and then opened a thread inside a hidden panel.
 *
 * showTab now resolves the button itself from the tab name, so a caller never
 * has to know how tabs are wired, and tolerates not finding one.
 */

test('no selector hunts for an inline onclick attribute', () => {
  // CSP: there are no inline handlers under public/ any more, so a selector
  // looking for one silently matches nothing.
  const code = admin.split('\n')
    .filter(l => !l.trim().startsWith('//'))   // the fix's own comment quotes it
    .join('\n');
  assert.ok(!/\[onclick/.test(code),
    'an attribute selector is still looking for onclick= — it will match nothing');
});

test('showTab tolerates being called without a button', () => {
  const m = /function showTab\(name, btn\) \{[\s\S]*?\n\}/.exec(admin);
  assert.ok(m, 'showTab is gone or changed shape');
  const body = m[0];
  assert.ok(!/\n\s*btn\.classList\.add/.test(body),
    'showTab still dereferences btn unguarded — a code-opened tab throws');
  assert.match(body, /document\.querySelector\('\.admin-tab\[data-a0="' \+ name \+ '"\]'\)/,
    'showTab no longer falls back to finding the tab button by name');
  assert.match(body, /if \(tabBtn\) tabBtn\.classList\.add\('active'\)/);
});

test('every tab name showTab can be asked for has a button to find', () => {
  // The fallback looks up .admin-tab[data-a0="<name>"]. If a tab is reachable
  // from code but has no such button, the lookup is silently useless again.
  for (const name of ['tourists', 'messages']) {
    assert.ok(admin.includes('data-a0="' + name + '"'),
      `no tab button carries data-a0="${name}"`);
  }
});

test('the two code-opened tabs no longer pass a hand-found button', () => {
  assert.match(admin, /function goToTourist\(id\) \{\s*\n\s*showTab\('tourists'\);/);
  assert.match(admin, /function messageUser\(id,name\)\{\s*\n\s*showTab\('messages'\);/);
});

test('a failed table load says so instead of showing Loading forever', () => {
  // Each table ships a static "Loading…" row. An empty catch left it there,
  // which reads as "still working" rather than "this broke".
  assert.match(admin, /function tableLoadFailed\(tableId, cols, err\)/);
  for (const [id, cols] of [['guidesTable', 8], ['companiesTable', 8],
                            ['teamsTable', 7], ['touristsTable', 6],
                            ['bookingsTable', 8]]) {
    assert.ok(admin.includes(`tableLoadFailed('${id}', ${cols}, e)`),
      `${id} still swallows its load error`);
  }
  // Bilingual, like every other user-facing error here.
  assert.match(admin, /تعذّر تحميل البيانات/);
  assert.match(admin, /Could not load this list/);
});

test('the colspan each loader reports matches its table header', () => {
  // A wrong colspan would render the error squeezed into one column.
  for (const [id, cols] of [['guidesTable', 8], ['companiesTable', 8],
                            ['teamsTable', 7], ['touristsTable', 6],
                            ['bookingsTable', 8]]) {
    const re = new RegExp(`id="${id}"><tr><td colspan="(\\d+)"`);
    const m = re.exec(admin);
    assert.ok(m, `${id} lost its static placeholder row`);
    assert.strictEqual(Number(m[1]), cols,
      `${id}: the error row spans ${cols} columns but the table has ${m[1]}`);
  }
});

test('the page still parses', () => {
  const re = /<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/g;
  let m, blocks = 0;
  while ((m = re.exec(admin))) {
    blocks++;
    assert.doesNotThrow(() => new vm.Script(m[1]),
      `inline script block ${blocks} does not parse`);
  }
  assert.ok(blocks >= 3, 'the inline scripts went missing');
});
