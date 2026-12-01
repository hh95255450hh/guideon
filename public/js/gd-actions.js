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
  var CAPTURING = ['focus', 'blur', 'error', 'load'];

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

  // ── Generic handlers ────────────────────────────────────────────────────
  // Three shapes made up most of the inline handlers on the site, and giving
  // them one implementation each avoids hundreds of near-identical shims.

  // <a data-act-click="gdNav" data-href="/search.html?x=1">
  // Same-origin navigation only: the attribute is frequently built from data,
  // and this must not become an open redirect into a javascript: URL.
  gdAction('gdNav', function (e, d) {
    var href = d.href || '';
    if (/^[a-z][a-z0-9+.-]*:/i.test(href) && !/^https?:/i.test(href)) return;
    if (/^https?:/i.test(href) && href.indexOf(location.origin) !== 0) return;
    e.preventDefault();
    location.href = href;
  });

  // Collections that gdSetField writes into. Register them rather than
  // relying on globals: a top-level `let SLIDES = []` in a classic script is
  // NOT window.SLIDES, so looking the name up on window finds undefined and
  // every edit is silently dropped. A getter also survives reassignment
  // (`SLIDES = data.slides`), which a captured reference would not.
  //
  //   gdCollection('SLIDES', function () { return SLIDES; });
  var COLLECTIONS = Object.create(null);
  function gdCollection(name, getter) { COLLECTIONS[name] = getter; }

  // <input data-act-change="gdSetField" data-target="SLIDES" data-i="3" data-field="title_en">
  // Writes this control's value into collection[i][field]; with data-then,
  // calls that registered handler afterwards to re-render.
  gdAction('gdSetField', function (e, d) {
    var bag = COLLECTIONS[d.target] ? COLLECTIONS[d.target]() : window[d.target];
    if (!bag) { console.error('[gd-actions] gdSetField: no such collection', d.target); return; }
    var row = d.i === undefined ? bag : bag[Number(d.i)];
    if (!row) { console.error('[gd-actions] gdSetField: no row', d.target, d.i); return; }
    // data-cast says how to read the control. Without it a number field would
    // be stored as the string "12" and arithmetic on it would concatenate.
    var raw = this.type === 'checkbox' ? this.checked : this.value;
    var v;
    switch (d.cast) {
      case 'number': v = parseFloat(raw) || 0; break;
      case 'int':    v = parseInt(raw, 10) || 0; break;
      case 'bool':   v = this.type === 'checkbox' ? this.checked : (raw === 'true'); break;
      case 'trim':   v = String(raw == null ? '' : raw).trim(); break;
      // Arabic and Latin commas both separate, which is what the pages that
      // used this did inline.
      case 'list':   v = String(raw == null ? '' : raw).split(/[،,]/)
                          .map(function (x) { return x.trim(); })
                          .filter(Boolean); break;
      default:       v = raw;
    }
    row[d.field] = v;
    if (d.then && REG[d.then]) REG[d.then].call(this, e, d);
  });

  // <button data-act-click="gdRemoveAt" data-target="PKG_ADDONS" data-i="2" data-then="renderPkgAddons">
  gdAction('gdRemoveAt', function (e, d) {
    var bag = COLLECTIONS[d.target] ? COLLECTIONS[d.target]() : window[d.target];
    if (!Array.isArray(bag)) { console.error('[gd-actions] gdRemoveAt: not an array', d.target); return; }
    bag.splice(Number(d.i), 1);
    if (d.then && REG[d.then]) REG[d.then].call(this, e, d);
  });

  // <button data-act-click="gdRemoveClosest" data-sel=".tier-row">
  gdAction('gdRemoveClosest', function (e, d) {
    var el = this.closest(d.sel);
    if (el) el.remove();
    if (d.then && REG[d.then]) REG[d.then].call(this, e, d);
  });

  // <button data-act-click="gdHide" data-target-id="aiImproveBox">
  gdAction('gdHide', function (e, d) {
    var el = document.getElementById(d.targetId);
    if (el) el.style.display = 'none';
  });

  // <button data-act-click="gdClickTarget" data-target-id="photoFile">
  // Opens a hidden <input type="file"> from a styled button. Every dashboard
  // had its own inline copy of this one line.
  gdAction('gdClickTarget', function (e, d) {
    var el = document.getElementById(d.targetId);
    if (!el) { console.error('[gd-actions] gdClickTarget: no element', d.targetId); return; }
    el.click();
  });

  // <img data-act-error="gdFallbackImage" data-fallback="/logo.png">
  // Replaces a broken image. Note the capture listener: error does not
  // bubble, so a delegated handler only sees it in the capture phase —
  // which is why CAPTURING below includes it.
  gdAction("gdFallbackImage", function (e, d) {
    if (this.src && this.src.indexOf(d.fallback) !== -1) return;  // avoid a loop
    this.src = d.fallback;
  });
  // <button data-act-click="gdCall" data-fn="renderSlides"> — a bare global
  // call whose name is only known at render time.
  gdAction('gdCall', function (e, d) {
    var fn = window[d.fn];
    if (typeof fn !== 'function') { console.error('[gd-actions] gdCall: not a function', d.fn); return; }
    fn.call(this, e);
  });

  window.gdAction = gdAction;
  window.gdCollection = gdCollection;
  window.gdActions = gdActions;
  window.gdMissingActions = gdMissingActions;
  window.gdRegisteredActions = function () { return Object.keys(REG); };

  // On a normal page load, say so once if any wired element has no handler.
  document.addEventListener('DOMContentLoaded', function () {
    var missing = gdMissingActions();
    if (missing.length) console.error('[gd-actions] unregistered on this page:', missing);
  });
})();
