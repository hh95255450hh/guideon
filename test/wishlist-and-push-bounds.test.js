const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const read = p => fs.readFileSync(path.join(root, p), 'utf8');

// The id shape both wishlist paths must require, as it appears in the source.
const ID_CHECK = "/^[\\w-]{3,64}$/.test(id)";

test('a shared wishlist bounds its title and its id list', () => {
  const src = read('src/controllers/wishlistController.js');
  const body = src.slice(src.indexOf('exports.share'), src.indexOf('exports.get'));

  // The title is rendered on a public page and was stored exactly as sent,
  // with no length bound and without being a string at all.
  assert.match(body, /typeof title === 'string'/, 'the title is stored unchecked');
  assert.match(body, /slice\(0, 140\)/, 'the title has no length bound');

  // Each id becomes a database lookup on every public view of the wishlist,
  // so what goes in has to be an id.
  assert.ok(body.includes(ID_CHECK), 'the guide ids are not validated');
  assert.match(body, /slice\(0, 50\)/);
  assert.match(body, /status\(400\)/, 'a list with no valid id is still accepted');

  // And the public read bounds the fan-out too, because rows written before
  // this check are still in the table.
  const get = src.slice(src.indexOf('exports.get'));
  assert.ok(get.includes(ID_CHECK), 'the public read trusts stored ids');
  assert.match(get, /catch\(\(\) => null\)/, 'one bad id fails the whole page');
});

test('unsubscribe only removes the caller’s own subscription', () => {
  // requireLogin was there, but nothing checked the endpoint belonged to the
  // caller: any signed-in account holding another user's endpoint string
  // could unsubscribe that user's device from push. It was also the one
  // handler in the file with no session check of its own.
  const ctrl = read('src/controllers/notificationsController.js');
  const body = ctrl.slice(ctrl.indexOf('exports.unsubscribe'), ctrl.indexOf('exports.list'));
  assert.match(body, /removeByEndpoint\(endpoint, req\.session\.userId\)/,
    'unsubscribe does not scope the delete to the caller');
  assert.match(body, /req\.session\.userId\) return res\.status\(401\)/,
    'unsubscribe has no session check');

  const svc = read('src/services/pushService.js');
  const fn = /async function removeByEndpoint\([\s\S]*?\r?\n}/.exec(svc);
  assert.ok(fn, 'removeByEndpoint is gone');
  assert.match(fn[0], /ownerId && row\.userId !== ownerId/, 'the ownership check is gone');
  // An internal caller (a subscription the browser expired, found mid-send)
  // passes no owner and must still be able to clear it.
  assert.match(fn[0], /if \(ownerId &&/, 'the check now blocks internal cleanup');
  assert.match(fn[0], /typeof endpoint !== 'string'/);
  assert.match(svc, /removeByEndpoint\(r\.endpoint\)/,
    'the mid-send cleanup call changed shape');
});
