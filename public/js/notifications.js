/**
 * Notification bell — auto-injects a bell button + dropdown into the navbar
 * for any page that loads this script AFTER the user is signed in.
 *
 * Polls /api/notifications every 30 seconds for unread count.
 */
(function () {
  'use strict';

  const POLL_INTERVAL = 30000;
  let isOpen = false;

  // ─── Inject CSS ────────────────────────────────────────────────────────
  const css = `
    .gd-bell-wrap { position: relative; display: inline-block; }
    .gd-bell-btn {
      background: transparent; border: 1px solid rgba(255,255,255,0.35);
      color: #fff; width: 36px; height: 36px; border-radius: 50%;
      display: inline-flex; align-items: center; justify-content: center;
      cursor: pointer; transition: .15s; font-size: 1.05rem;
      position: relative;
    }
    .gd-bell-btn:hover { background: rgba(255,255,255,0.15); border-color: rgba(255,255,255,0.6); }
    .gd-bell-badge {
      position: absolute; top: -4px; right: -4px;
      background: #ef4444; color: #fff; border-radius: 10px;
      min-width: 18px; height: 18px; padding: 0 5px;
      font-size: .68rem; font-weight: 800; line-height: 18px;
      text-align: center; border: 2px solid var(--navy-dark, #0f1c3e);
      display: none;
    }
    .gd-bell-badge.show { display: inline-block; }

    .gd-bell-panel {
      position: absolute; top: calc(100% + 8px); right: 0;
      width: 360px; max-width: 92vw;
      background: #fff; color: #1a1a2e;
      border-radius: 14px;
      box-shadow: 0 12px 36px rgba(0,0,0,0.18);
      border: 1px solid #e5e7eb;
      z-index: 9999;
      max-height: 480px;
      overflow: hidden;
      display: flex; flex-direction: column;
      animation: gdBellFade .18s ease;
    }
    html[dir="rtl"] .gd-bell-panel { right: auto; left: 0; }
    @keyframes gdBellFade { from { opacity: 0; transform: translateY(-6px); } to { opacity: 1; transform: translateY(0); } }
    @keyframes gdBellShake { 0%,100%{transform:rotate(0)} 20%{transform:rotate(15deg)} 40%{transform:rotate(-12deg)} 60%{transform:rotate(8deg)} 80%{transform:rotate(-5deg)} }

    .gd-bell-header {
      padding: 14px 18px; border-bottom: 1px solid #e5e7eb;
      display: flex; justify-content: space-between; align-items: center;
      flex-shrink: 0;
    }
    .gd-bell-header h6 { margin: 0; font-weight: 800; color: #0f1c3e; font-size: 1rem; }
    .gd-bell-mark-all {
      background: none; border: none; color: #0f7b6c;
      font-size: .8rem; font-weight: 600; cursor: pointer; padding: 4px 8px;
      border-radius: 6px;
    }
    .gd-bell-mark-all:hover { background: #e8f5f0; }
    .gd-bell-mark-all:disabled { color: #aaa; cursor: not-allowed; }

    .gd-bell-list { overflow-y: auto; flex: 1; }
    .gd-bell-item {
      display: flex; gap: 12px; padding: 12px 18px;
      border-bottom: 1px solid #f0f0f0;
      cursor: pointer; transition: background .15s;
    }
    .gd-bell-item:hover { background: #f8faf9; }
    .gd-bell-item:last-child { border-bottom: none; }
    .gd-bell-item.unread { background: #f0faf8; }
    .gd-bell-item.unread:hover { background: #e8f5f0; }
    .gd-bell-icon {
      width: 36px; height: 36px; border-radius: 50%;
      display: inline-flex; align-items: center; justify-content: center;
      background: #e8f5f0; font-size: 1.05rem; flex-shrink: 0;
    }
    .gd-bell-item.unread .gd-bell-icon { background: #d3ebe2; }
    .gd-bell-content { flex: 1; min-width: 0; }
    .gd-bell-title {
      font-weight: 700; font-size: .9rem; color: #1a1a2e; margin-bottom: 3px;
      line-height: 1.35; word-break: break-word;
    }
    .gd-bell-body {
      font-size: .82rem; color: #555; line-height: 1.5; word-break: break-word;
      display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical;
      overflow: hidden;
    }
    .gd-bell-time { font-size: .72rem; color: #999; margin-top: 5px; }
    .gd-bell-dot { width: 8px; height: 8px; background: #0f7b6c; border-radius: 50%; flex-shrink: 0; margin-top: 14px; }
    a.gd-bell-item, a.gd-bell-item:hover { text-decoration: none; color: inherit; }
    .gd-bell-empty {
      text-align: center; padding: 40px 20px; color: #888; font-size: .9rem;
    }
    .gd-bell-empty .ico { font-size: 2.4rem; margin-bottom: 8px; opacity: .5; }

    .gd-bell-footer {
      padding: 10px 18px; border-top: 1px solid #e5e7eb;
      text-align: center; flex-shrink: 0;
    }
    .gd-bell-footer a { color: #0f7b6c; font-size: .82rem; font-weight: 600; text-decoration: none; }

    @media (max-width: 576px) {
      /* On phones, anchor the panel to the viewport (centered) so it never
         overflows off the edge regardless of where the bell sits. */
      .gd-bell-panel,
      html[dir="rtl"] .gd-bell-panel {
        position: fixed;
        top: 66px;
        left: 50%;
        right: auto;
        transform: translateX(-50%);
        width: 94vw;
        max-width: 94vw;
        max-height: 75vh;
        animation: none;
      }
    }
  `;
  const style = document.createElement('style');
  style.textContent = css;
  document.head.appendChild(style);

  // ─── Build the bell ────────────────────────────────────────────────────
  function buildBell() {
    if (document.querySelector('.gd-bell-wrap')) return null;

    const wrap = document.createElement('div');
    wrap.className = 'gd-bell-wrap';
    wrap.innerHTML = `
      <button class="gd-bell-btn" id="gdBellBtn" title="Notifications" aria-label="Notifications">
        <i class="bi bi-bell" aria-hidden="true"></i><span class="gd-bell-badge" id="gdBellBadge">0</span>
      </button>
      <div class="gd-bell-panel" id="gdBellPanel" style="display:none">
        <div class="gd-bell-header">
          <h6 id="gdBellHeading">Notifications</h6>
          <button class="gd-bell-mark-all" id="gdMarkAll">Mark all read</button>
        </div>
        <div class="gd-bell-list" id="gdBellList">
          <div class="gd-bell-empty"><div class="ico"><i class="bi bi-hourglass-split" aria-hidden="true"></i></div>Loading…</div>
        </div>
        <div class="gd-bell-footer">
          <a href="/notifications.html" id="gdBellViewAll">View all notifications →</a>
        </div>
      </div>
    `;
    return wrap;
  }

  // Builds just the dropdown panel (no bell button) — used when we adopt an
  // existing navbar bell instead of injecting our own.
  function buildPanelOnly() {
    const panel = document.createElement('div');
    panel.className = 'gd-bell-panel';
    panel.id = 'gdBellPanel';
    panel.style.display = 'none';
    panel.innerHTML = `
      <div class="gd-bell-header">
        <h6 id="gdBellHeading">Notifications</h6>
        <button class="gd-bell-mark-all" id="gdMarkAll">Mark all read</button>
      </div>
      <div class="gd-bell-list" id="gdBellList">
        <div class="gd-bell-empty"><div class="ico"><i class="bi bi-hourglass-split" aria-hidden="true"></i></div>Loading…</div>
      </div>
      <div class="gd-bell-footer">
        <a href="/notifications.html" id="gdBellViewAll">View all notifications →</a>
      </div>`;
    return panel;
  }

  // Position a body-mounted panel right under the given bell button.
  function positionPanel(bell, panel) {
    const r = bell.getBoundingClientRect();
    const isAr = document.documentElement.dir === 'rtl';
    panel.style.position = 'fixed';
    panel.style.top = (r.bottom + 8) + 'px';
    if (window.innerWidth <= 576) {
      panel.style.left = '50%';
      panel.style.right = 'auto';
      panel.style.transform = 'translateX(-50%)';
      panel.style.width = '94vw';
    } else {
      panel.style.transform = 'none';
      panel.style.width = '360px';
      if (isAr) { panel.style.left = Math.max(8, r.left) + 'px'; panel.style.right = 'auto'; }
      else { panel.style.right = Math.max(8, window.innerWidth - r.right) + 'px'; panel.style.left = 'auto'; }
    }
  }

  // Adopt the unified navbar's existing bell (#gdNavBell) as the dropdown
  // trigger, so there's ONE bell that opens the panel (no full-page redirect,
  // no duplicate bell).
  function adoptNavBell(bell) {
    if (document.getElementById('gdBellPanel')) return;
    bell.style.position = 'relative';
    const badge = document.createElement('span');
    badge.className = 'gd-bell-badge';
    badge.id = 'gdBellBadge';
    badge.textContent = '0';
    bell.appendChild(badge);

    const panel = buildPanelOnly();
    document.body.appendChild(panel);

    const toggle = (e) => {
      if (e) e.stopPropagation();
      isOpen = !isOpen;
      if (isOpen) { positionPanel(bell, panel); localizeChrome(); loadList(); panel.style.display = 'flex'; }
      else panel.style.display = 'none';
    };
    window.gdToggleNotifPanel = toggle;

    document.addEventListener('click', (e) => {
      if (isOpen && !e.target.closest('#gdBellPanel') && !e.target.closest('#gdNavBell')) {
        isOpen = false; panel.style.display = 'none';
      }
    });
    window.addEventListener('resize', () => { if (isOpen) positionPanel(bell, panel); });

    document.getElementById('gdMarkAll').addEventListener('click', async () => {
      const mark = document.getElementById('gdMarkAll');
      mark.disabled = true;
      try { await fetch('/api/notifications/read-all', { method: 'POST', credentials: 'include' }); updateBadge(0); await loadList(); } catch (e) {}
      mark.disabled = false;
    });
  }

  // Try several common spots in the navbar to inject the bell.
  function inject() {
    // Prefer adopting the unified navbar's bell if it's present.
    const navBell = document.getElementById('gdNavBell');
    if (navBell) { adoptNavBell(navBell); return; }

    const wrap = buildBell();
    if (!wrap) return;

    const candidates = [
      document.querySelector('#navUser'),                  // index.html
      document.querySelector('.navbar-controls'),
      document.querySelector('.navbar .ms-auto'),
      document.querySelector('nav.navbar .container > *:last-child'),
    ].filter(Boolean);

    const host = candidates[0];
    if (!host) return;

    // Insert as first child so it sits on the left of dashboard/signout
    host.insertBefore(wrap, host.firstChild);

    wireEvents();
  }

  function wireEvents() {
    const btn   = document.getElementById('gdBellBtn');
    const panel = document.getElementById('gdBellPanel');
    const mark  = document.getElementById('gdMarkAll');

    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      isOpen = !isOpen;
      panel.style.display = isOpen ? 'flex' : 'none';
      if (isOpen) { localizeChrome(); loadList(); }
    });

    document.addEventListener('click', (e) => {
      if (isOpen && !e.target.closest('.gd-bell-wrap')) {
        isOpen = false;
        panel.style.display = 'none';
      }
    });

    mark.addEventListener('click', async () => {
      mark.disabled = true;
      try {
        await fetch('/api/notifications/read-all', { method: 'POST', credentials: 'include' });
        updateBadge(0);
        await loadList();
      } catch (e) {}
      mark.disabled = false;
    });
  }

  // ─── Poll for unread count ─────────────────────────────────────────────
  async function pollUnread() {
    try {
      const r = await fetch('/api/notifications/unread-count', { credentials: 'include' });
      if (!r.ok) return;
      const d = await r.json();
      if (d.success !== false) updateBadge(d.unread || 0);
    } catch (e) {}
  }

  function updateBadge(n) {
    const badge = document.getElementById('gdBellBadge');
    if (!badge) return;
    if (n > 0) {
      badge.textContent = n > 99 ? '99+' : String(n);
      badge.classList.add('show');
    } else {
      badge.classList.remove('show');
    }
  }

  // ─── Load full list when panel opens ───────────────────────────────────
  async function loadList() {
    const list = document.getElementById('gdBellList');
    list.innerHTML = emptyState('⏳', 'loading');
    try {
      const r = await fetch('/api/notifications', { credentials: 'include' });
      if (!r.ok) { list.innerHTML = emptyState('<i class="bi bi-lock-fill" aria-hidden="true"></i>', 'signin'); return; }
      const d = await r.json();
      const items = d.notifications || [];
      if (items.length === 0) { list.innerHTML = emptyState('<i class="bi bi-inbox" aria-hidden="true"></i>', 'empty'); return; }
      const isAr = (window.I18N && I18N.lang) ? I18N.lang === 'ar' : (localStorage.getItem('gd_lang') === 'ar');
      list.innerHTML = items.map(n => {
        const title = pickLang(n.title, isAr);
        const body  = pickLang(n.body, isAr);
        return `
        <a class="gd-bell-item ${n.isRead ? '' : 'unread'}" href="${n.link || '#'}" data-id="${n.id}" ${isAr ? 'dir="rtl"' : ''}>
          <span class="gd-bell-icon">${escapeHtml(n.icon || '<i class="bi bi-bell" aria-hidden="true"></i>')}</span>
          <div class="gd-bell-content">
            <div class="gd-bell-title">${escapeHtml(title)}</div>
            ${body ? `<div class="gd-bell-body">${escapeHtml(body)}</div>` : ''}
            <div class="gd-bell-time">${timeAgo(n.createdAt, isAr)}</div>
          </div>
          ${n.isRead ? '' : '<div class="gd-bell-dot"></div>'}
        </a>`;
      }).join('');

      // Mark item as read when clicked, then navigate to the linked page.
      // Important: don't await the read-mark before navigating — that races
      // with the browser's link follow and sometimes left the user on the
      // dropdown. We fire the request with keepalive so it survives the
      // page transition, and we navigate ourselves (single source of truth).
      list.querySelectorAll('.gd-bell-item').forEach(item => {
        item.addEventListener('click', (e) => {
          const id   = item.dataset.id;
          const href = item.getAttribute('href');
          // Always handle navigation manually so the read-mark + nav order
          // is deterministic.
          e.preventDefault();
          if (item.classList.contains('unread')) {
            try {
              fetch('/api/notifications/' + id + '/read', {
                method: 'POST', credentials: 'include', keepalive: true,
              });
            } catch (_) {}
          }
          if (href && href !== '#') {
            window.location.href = href;
          }
          // If there's no deep link we just close the dropdown and let the
          // user decide where to go — better than guessing the wrong page.
        });
      });

      updateBadge(d.unread || 0);
    } catch (e) {
      list.innerHTML = emptyState('<i class="bi bi-exclamation-triangle-fill" aria-hidden="true"></i>', 'failed');
    }
  }

  function escapeHtml(s) {
    return String(s||'').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  }

  // Translate the panel's static chrome (title, "mark all read") to the
  // current language. Called every time the panel opens.
  function localizeChrome() {
    const isAr = (window.I18N && I18N.lang) ? I18N.lang === 'ar' : (localStorage.getItem('gd_lang') === 'ar');
    const panel = document.getElementById('gdBellPanel');
    if (panel) panel.setAttribute('dir', isAr ? 'rtl' : 'ltr');
    const h = document.getElementById('gdBellHeading');
    if (h) h.textContent = isAr ? 'الإشعارات' : 'Notifications';
    const m = document.getElementById('gdMarkAll');
    if (m) m.textContent = isAr ? 'تعليم الكل كمقروء' : 'Mark all read';
    const v = document.getElementById('gdBellViewAll');
    if (v) v.textContent = isAr ? 'عرض كل الإشعارات ←' : 'View all notifications →';
    const btn = document.getElementById('gdBellBtn');
    if (btn) {
      const lbl = isAr ? 'الإشعارات' : 'Notifications';
      btn.setAttribute('title', lbl);
      btn.setAttribute('aria-label', lbl);
    }
  }

  // Localized empty/error states
  function emptyState(ico, key) {
    const isAr = (window.I18N && I18N.lang) ? I18N.lang === 'ar' : (localStorage.getItem('gd_lang') === 'ar');
    const msgs = {
      loading:  isAr ? 'جارٍ التحميل…' : 'Loading…',
      signin:   isAr ? 'سجّل الدخول لرؤية الإشعارات' : 'Sign in to see notifications',
      empty:    isAr ? 'لا توجد إشعارات بعد' : 'No notifications yet',
      failed:   isAr ? 'تعذّر التحميل' : 'Failed to load',
    };
    return `<div class="gd-bell-empty"><div class="ico">${ico}</div>${escapeHtml(msgs[key] || '')}</div>`;
  }

  // The backend stores some notifications as bilingual blobs:
  //   "English text\n\n──────\n\nArabic text"
  // Split on the divider and pick the half matching the user's language.
  // If only one language is present, return it as-is.
  function pickLang(str, isAr) {
    if (!str) return '';
    const parts = String(str).split(/\s*─{3,}\s*/);
    if (parts.length < 2) return str.trim();
    const en = (parts[0] || '').trim();
    const ar = (parts[1] || '').trim();
    return isAr ? (ar || en) : (en || ar);
  }

  function timeAgo(ts, isAr) {
    if (!ts) return '';
    const t = new Date(ts).getTime();
    const diff = Date.now() - t;
    const s = Math.floor(diff / 1000);
    const L = isAr
      ? { now:'الآن', m:'د', h:'س', d:'ي' }
      : { now:'just now', m:'m ago', h:'h ago', d:'d ago' };
    if (s < 60) return L.now;
    const m = Math.floor(s / 60);
    if (m < 60) return isAr ? `قبل ${m} ${L.m}` : `${m}${L.m}`;
    const h = Math.floor(m / 60);
    if (h < 24) return isAr ? `قبل ${h} ${L.h}` : `${h}${L.h}`;
    const d = Math.floor(h / 24);
    if (d < 7)  return isAr ? `قبل ${d} ${L.d}` : `${d}${L.d}`;
    return new Date(ts).toLocaleDateString(isAr ? 'ar-OM' : 'en-GB');
  }

  // ─── Real-time bell via SSE (instant updates; polling stays as backup) ──
  function bellBeep() {
    try {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      const ctx = new Ctx();
      const o = ctx.createOscillator(), g = ctx.createGain();
      o.connect(g); g.connect(ctx.destination);
      o.type = 'sine'; o.frequency.value = 720;
      g.gain.setValueAtTime(0.0001, ctx.currentTime);
      g.gain.exponentialRampToValueAtTime(0.1, ctx.currentTime + 0.01);
      g.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + 0.25);
      o.start(); o.stop(ctx.currentTime + 0.27);
      setTimeout(() => ctx.close().catch(()=>{}), 500);
    } catch {}
  }

  function connectBellSSE() {
    if (!('EventSource' in window) || window.__gdBellSSE) return;
    try {
      const es = new EventSource('/api/messages/stream', { withCredentials: true });
      window.__gdBellSSE = es;
      es.addEventListener('notification', () => {
        pollUnread();
        bellBeep();
        const panel = document.getElementById('gdBellPanel');
        if (panel && panel.style.display !== 'none') loadList();
        const btn = document.getElementById('gdBellBtn');
        if (btn) { btn.style.animation = 'gdBellShake .5s'; setTimeout(() => { btn.style.animation = ''; }, 520); }
      });
      // Browser auto-reconnects on error; the 30s poll covers any gap.
    } catch {}
  }

  function closeBellSSE() {
    if (window.__gdBellSSE) {
      try { window.__gdBellSSE.close(); } catch (_) {}
      window.__gdBellSSE = null;
    }
  }

  // ─── Check session, then inject ────────────────────────────────────────
  let _pollTimer = null;
  async function init() {
    try {
      // Reuse the shared session promise so we don't re-fetch /auth/me when
      // the navbar already asked for it.
      let user = null;
      if (window.gdSession) user = await window.gdSession.get();
      else {
        const r = await fetch('/api/auth/me', { credentials: 'include' });
        if (!r.ok) return;
        user = (await r.json()).user || null;
      }
      if (!user) return;
      inject();
      pollUnread();
      _pollTimer = setInterval(() => { if (!document.hidden) pollUnread(); }, POLL_INTERVAL);
      connectBellSSE();
    } catch (e) {}
  }

  // Pause the SSE connection when the tab is hidden (e.g. user navigated
  // away from a company profile to another tab) and reconnect when they
  // come back. Keeps Egress + Railway memory + battery in check.
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) closeBellSSE();
    else if (document.getElementById('gdBellBtn')) connectBellSSE();
  });

  // Hard cleanup when leaving the page entirely.
  window.addEventListener('beforeunload', () => {
    closeBellSSE();
    if (_pollTimer) { clearInterval(_pollTimer); _pollTimer = null; }
  });
  // Mobile Safari fires pagehide instead of beforeunload reliably.
  window.addEventListener('pagehide', () => {
    closeBellSSE();
    if (_pollTimer) { clearInterval(_pollTimer); _pollTimer = null; }
  });

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
