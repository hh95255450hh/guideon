/**
 * Install banner for the Android app.
 *
 * Why: the Play listing converts at 33%, well above average — but only 9
 * people reached it in a month. The site gets far more traffic than that and
 * mentioned the app exactly once, in a button near the bottom of the home
 * page. This puts the app in front of the visitors we already have.
 *
 * It must NOT appear to someone who is already inside the app: the app shows
 * guideon.om in a WebView, so without a check they would be told to install
 * the thing they are using. Three guards, strongest first:
 *
 *   1. window.GUIDEON_APP — set by the app itself. Definitive, but only in
 *      builds from 1.1.1 onward, so it cannot be the only check.
 *   2. The `wv` token, which Android WebView has added to its user agent
 *      since KitKat and Chrome never has. Covers today's installed base.
 *   3. display-mode: standalone — the site already installed as a PWA.
 *
 * Shown once per visitor until dismissed, and never on the pages where it
 * would interrupt something: checkout, payment, login.
 */
(function () {
  'use strict';

  var KEY = 'gd_app_banner_dismissed';
  var PLAY_URL = 'https://play.google.com/store/apps/details?id=om.guideon.guideon&utm_source=guideon.om&utm_medium=web_banner';

  // Pages where an install prompt would get in the way of a task in progress.
  var SKIP_PATHS = ['/checkout', '/checkout-success', '/login', '/register', '/two-factor', '/offline', '/delete-account'];

  function shouldShow() {
    try {
      if (window.GUIDEON_APP) return false;                    // inside our app
      var ua = navigator.userAgent || '';
      if (!/Android/i.test(ua)) return false;                  // Android only — iOS app is not out
      if (/\bwv\b/.test(ua)) return false;                     // any Android WebView
      if (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches) return false;
      if (localStorage.getItem(KEY)) return false;
      // The cookie notice sits in the same place at the bottom of the screen,
      // and a first-time visitor gets both. That one is a legal notice and
      // wins; this one waits until it has been answered. Checked by its
      // storage key rather than by looking for the element, because the two
      // scripts load independently and neither can rely on the other's order.
      if (!localStorage.getItem('guideon-cookie-consent-v1')) return false;
      var p = location.pathname.replace(/\.html$/, '');
      for (var i = 0; i < SKIP_PATHS.length; i++) if (p.indexOf(SKIP_PATHS[i]) === 0) return false;
      return true;
    } catch (e) {
      return false;   // a blocked localStorage must not break the page
    }
  }

  function dismiss(bar) {
    bar.classList.remove('show');
    try { localStorage.setItem(KEY, '1'); } catch (e) {}
    setTimeout(function () { if (bar.parentNode) bar.remove(); }, 300);
  }

  function inject() {
    if (!shouldShow()) return;
    if (document.querySelector('.gd-app-banner')) return;

    var isAr = (document.documentElement.lang || 'en').indexOf('ar') === 0;
    var esc = window.gdEsc || function (s) { return String(s == null ? '' : s); };

    var bar = document.createElement('div');
    bar.className = 'gd-app-banner';
    bar.setAttribute('role', 'region');
    bar.setAttribute('aria-label', isAr ? 'تثبيت تطبيق Guideon' : 'Install the Guideon app');
    bar.innerHTML =
      '<img class="gd-ab-icon" src="/logo.png" alt="" width="44" height="44">' +
      '<div class="gd-ab-text">' +
        '<strong>' + esc(isAr ? 'تطبيق Guideon' : 'Guideon app') + '</strong>' +
        '<span>' + esc(isAr ? 'احجز مرشدك وتابع رحلتك من جوالك' : 'Book your guide and track your trip') + '</span>' +
      '</div>' +
      '<a class="gd-ab-cta" href="' + PLAY_URL + '" rel="noopener">' + esc(isAr ? 'تثبيت' : 'Install') + '</a>' +
      '<button class="gd-ab-close" type="button" data-act-click="gdAppBannerClose" ' +
        'aria-label="' + esc(isAr ? 'إغلاق' : 'Dismiss') + '">&times;</button>';

    document.body.appendChild(bar);

    // The site already keeps a "Plan My Trip" bar pinned to the bottom on
    // phones. Sitting at bottom:12px puts this one exactly behind it — the
    // position is right and the banner is simply invisible. Stack above it
    // instead, measured rather than hard-coded, since that bar's height
    // depends on the page and the language.
    // That bar is injected by gd-navbar, which may load after this script, so
    // one measurement at this instant can legitimately find nothing. Re-check
    // a few times and stop as soon as it is found.
    function clearOfBottomBar(attemptsLeft) {
      var other = document.querySelector('.gd-nav-bottom-cta');
      var h = other ? other.getBoundingClientRect().height : 0;
      if (h > 0) {
        bar.style.bottom = Math.round(h + 20) + 'px';
        return;
      }
      if (attemptsLeft > 0) setTimeout(function () { clearOfBottomBar(attemptsLeft - 1); }, 600);
    }
    clearOfBottomBar(4);
    // Force a layout, then flip the class. The transition needs the element to
    // have been laid out in its start position first, but requestAnimationFrame
    // is the wrong way to get that: it does not run in a background tab, so a
    // page opened in one would keep the banner parked off-screen for as long as
    // the tab stayed unfocused. Reading a layout property is synchronous and
    // has no such dependency.
    bar.getBoundingClientRect();
    bar.classList.add('show');

    if (window.gdAction) {
      gdAction('gdAppBannerClose', function () { dismiss(bar); });
    } else {
      // gd-actions is on every page, but never leave a dead close button.
      bar.querySelector('.gd-ab-close').addEventListener('click', function () { dismiss(bar); });
    }
  }

  var CSS =
    '.gd-app-banner{position:fixed;left:12px;right:12px;bottom:12px;z-index:9998;' +
    'display:flex;align-items:center;gap:12px;padding:10px 12px;border-radius:14px;' +
    'background:#0f1c3e;color:#fff;box-shadow:0 10px 30px rgba(15,28,62,.35);' +
    'transform:translateY(130%);transition:transform .28s ease;font-family:inherit}' +
    '.gd-app-banner.show{transform:translateY(0)}' +
    '.gd-ab-icon{border-radius:10px;flex:0 0 auto;background:#fff}' +
    '.gd-ab-text{flex:1 1 auto;min-width:0;display:flex;flex-direction:column;line-height:1.3}' +
    '.gd-ab-text strong{font-size:.95rem}' +
    '.gd-ab-text span{font-size:.8rem;opacity:.85;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}' +
    '.gd-ab-cta{flex:0 0 auto;background:#0f7b6c;color:#fff;text-decoration:none;' +
    'padding:8px 16px;border-radius:999px;font-weight:700;font-size:.9rem}' +
    '.gd-ab-close{flex:0 0 auto;background:transparent;border:0;color:#fff;opacity:.65;' +
    'font-size:1.4rem;line-height:1;cursor:pointer;padding:4px 6px}' +
    '.gd-ab-close:hover{opacity:1}' +
    '@media (min-width:768px){.gd-app-banner{display:none}}';

  function start() {
    if (!shouldShow()) return;          // don't even add the stylesheet
    var st = document.createElement('style');
    st.textContent = CSS;
    document.head.appendChild(st);
    inject();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', start);
  } else {
    start();
  }
})();
