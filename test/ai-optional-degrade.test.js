const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const SRC = fs.readFileSync(
  path.join(__dirname, '..', 'src', 'controllers', 'aiController.js'), 'utf8');
const PAGE = fs.readFileSync(
  path.join(__dirname, '..', 'public', 'guide-profile.html'), 'utf8');

/**
 * The AI review summary sits on top of reviews that are already rendered. When
 * the model is unreachable the request has not failed — there is just no
 * summary. It used to answer 500, so every guide-profile view logged a server
 * error (seen live: the Anthropic balance ran out) and would page whoever
 * watches error rates, over a decorative feature.
 */

function handler(name) {
  const start = SRC.indexOf(`exports.${name} = async`);
  assert.ok(start > -1, `${name} must exist`);
  const next = SRC.indexOf('\nexports.', start + 10);
  return SRC.slice(start, next === -1 ? undefined : next);
}

test('reviews summary: an unreachable model is not a server error', () => {
  const fn = handler('reviewsSummary');
  const katch = fn.slice(fn.lastIndexOf('} catch'));
  assert.match(katch, /res\.json\(\{ success: true, summary: null/,
    'degrade to an empty summary rather than a 500');
  assert.ok(!/aiFailure/.test(katch),
    'aiFailure answers 500 here, which is what caused the noise');
});

test('reviews summary: the failure is still logged', () => {
  assert.match(handler('reviewsSummary'), /console\.error\('\[ai:reviewsSummary\]'/,
    'degrading quietly must not mean hiding it from the logs');
});

test('reviews summary: the page hides the block when there is no summary', () => {
  // The degrade only works because the client already checks for this.
  assert.match(PAGE, /if\(d && d\.success && d\.summary\)/);
});

test('aiFailure still returns 500 for the features a user is waiting on', () => {
  // The trip planner failing IS an error the user needs to see.
  assert.match(SRC, /return res\.status\(500\)\.json\(\{ success: false, message: fallbackMsg \}\);/);
  assert.match(handler('tripPlan') || ' ', /aiFailure/);
});
