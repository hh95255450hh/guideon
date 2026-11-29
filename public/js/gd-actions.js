/**
 * gd-actions — event delegation so no page needs an inline handler.
 *
 * Why this exists: an inline `onclick="…"` only runs because the site's CSP
 * allows `script-src-attr 'unsafe-inline'`, and that same permission is what
 * makes an injected `<img onerror=…>` run. CSP cannot tell our handlers from
 * an attacker's, so the only way to block theirs is to stop using ours. With
 * every handler moved here, `script-src-attr 'none'` costs us nothing and
 * removes a whole class of stored-XSS escalation.
 *
 * Usage — markup carries the NAME of a handler, never code:
 *
 *   <button data-act-click="deleteGuide" data-a0="123">Delete</button>
 *
 *   gdAction('deleteGuide', function (e, d) { deleteGuide(d.a0); });
 *
 * Inside the handler `this` is the element the attribute sits on, `e` is the
 * event, and `d` is that element's dataset — so values travel as data, which
 * cannot become code however they are escaped.
 *
 * Delegation is on `document`, so markup rendered later through innerHTML
 * works with no re-binding. That is the point: the old inline handlers were
 * written into template literals precisely because there was nothing to bind
 * to afterwards.
 */
(function () {
  'use strict';

  var REG = Object.create(null);

  /** Register one handler. Re-registering a name replaces it. */
  function gdAction(name, fn) {
    if (typeof name !== 'string' || typeof fn !== 'function') {
      console.error('[gd-actions] gdAction(name, fn) needs a string and a function:', name);
      return;
    }
    REG[name] = fn;
  }
  /** Register several at once: gdActions({ save: fn, cancel: fn }). */
  function gdActions(map) {
    Object.keys(map || {}).forEach(function (k) { gdAction(k, map[k]); });
  }

  // focus/blur do not bubble, so those two are listened for in the capture
  // phase; the rest bubble to document normally.
  var BUBBLING = ['click', 'dblclick', 'change', 'input', 'submit',
                  'keyup', 'keydown', 'keypress', 'mouseover', 'mouseenter', 'mouseleave'];
  var CAPTURING = ['focus', 'blur'];

  function dispatch(ev, e) {
    var attr = 'data-act-' + ev;
    var el = e.target && e.target.closest ? e.target.closest('[' + attr + ']') : null;
    if (!el) return;
    var name = el.getAttribute(attr);
    var fn = REG[name];
    if (!fn) {
      // Loud on purpose: a missing registration is a dead button, and silence
      // is how that reaches production unnoticed.
      console.error('[gd-actions] no handler registered for "' + name + '" (' + ev + ')', el);
      return;
    }
    try {
      fn.call(el, e, el.dataset);
    } catch (err) {
      console.error('[gd-actions] handler "' + name + '" threw:', err);
    }
  }

  BUBBLING.forEach(function (ev) {
    document.addEventListener(ev, function (e) { dispatch(ev, e); }, false);
  });
  CAPTURING.forEach(function (ev) {
    document.addEventListener(ev, function (e) { dispatch(ev, e); }, true);
  });

  /** Names with no registration, for the test/dev check below. */
  function gdMissingActions(root) {
    var out = [];
    var scope = root || document;
    BUBBLING.concat(CAPTURING).forEach(function (ev) {
      var attr = 'data-act-' + ev;
      Array.prototype.forEach.call(scope.querySelectorAll('[' + attr + ']'), function (el) {
        var n = el.getAttribute(attr);
        if (!REG[n] && out.indexOf(n) === -1) out.push(n);
      });
    });
    return out;
  }

  window.gdAction = gdAction;
  window.gdActions = gdActions;
  window.gdMissingActions = gdMissingActions;
  window.gdRegisteredActions = function () { return Object.keys(REG); };

  // On a normal page load, say so once if any wired element has no handler.
  document.addEventListener('DOMContentLoaded', function () {
    var missing = gdMissingActions();
    if (missing.length) console.error('[gd-actions] unregistered on this page:', missing);
  });
})();
