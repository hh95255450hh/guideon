const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const SRC = fs.readFileSync(
  path.join(__dirname, '..', 'src', 'models', 'SupabaseDB.js'), 'utf8');

/**
 * findPage used to turn a failed query into { rows: [], total: 0 } — which is
 * exactly what "no matches" looks like. A column name that does not exist
 * therefore produced a healthy-looking empty list, and that is what the
 * long-standing "findPage returns 0 rows on production" rule was really
 * describing. Re-tested against the live database on 2026-12-03: the
 * order/count/range pushdown is sound; only the swallowed error was not.
 */

test('findPage: a failed query throws instead of looking like an empty page', () => {
  const body = SRC.slice(SRC.indexOf('async findPage'), SRC.indexOf('// Fetch multiple rows'));
  assert.match(body, /throw err;/,
    'a DB error must not be returned as a successful empty page');
  assert.ok(!/return \{ rows: \[\], total: 0, hasMore: false, limit, offset \};/.test(body),
    'the silent empty-page return must be gone');
  assert.match(body, /err\.code = 'DB_FINDPAGE'/,
    'callers need a code to tell this apart from an application error');
});

test('findPage: the error is still logged with the table name', () => {
  assert.match(SRC, /\[DB:\$\{this\.table\}\] findPage:/);
});

test('findPage: the pushdown it was accused of breaking is still there', () => {
  // Removing these "to be safe" would hand the whole table to Node again.
  assert.match(SRC, /count: 'exact'/);
  assert.match(SRC, /q\.range\(offset, offset \+ limit - 1\)/);
  assert.match(SRC, /q\.order\(ord\.field/);
});

test('the docs no longer tell future work to avoid findPage', () => {
  const claude = fs.readFileSync(path.join(__dirname, '..', 'CLAUDE.md'), 'utf8');
  assert.ok(!/Never use `SupabaseDB\.findPage\(\)`/.test(claude),
    'CLAUDE.md still carries the misdiagnosis');
  assert.match(claude, /misdiagnosis/);
});
