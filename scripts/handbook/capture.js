/**
 * Screenshots of the real Guideon interface, for the handbooks.
 *
 * Serves public/ over a throwaway localhost port and answers the pages' own
 * /api calls from fixtures.js, so the pictures show the actual CSS, the
 * actual Bootstrap modal and the actual field labels — including the signed-in
 * dashboards, which no amount of visiting guideon.om anonymously can reach.
 *
 * It never touches production and never needs a password.
 *
 * Usage: node scripts/handbook/capture.js [name ...]   (default: all)
 */
const http = require('http');
const fs   = require('fs');
const path = require('path');
const puppeteer = require('puppeteer');
const { fixtureFor, setRole } = require('./fixtures');

const ROOT = path.join(__dirname, '..', '..');
const PUB  = path.join(ROOT, 'public');
const OUT  = path.join(__dirname, 'shots');
fs.mkdirSync(OUT, { recursive: true });

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',   '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',  '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
  '.svg': 'image/svg+xml', '.webp': 'image/webp', '.ico': 'image/x-icon',
  '.woff': 'font/woff', '.woff2': 'font/woff2', '.ttf': 'font/ttf',
};

function serve() {
  const srv = http.createServer((req, res) => {
    const url = decodeURIComponent(req.url.split('?')[0]);

    if (url.startsWith('/api/')) {
      const body = JSON.stringify(fixtureFor(url));
      res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
      return res.end(body);
    }

    // Resolve under public/ and refuse anything that escapes it.
    const rel  = url === '/' ? 'index.html' : url.replace(/^\/+/, '');
    const file = path.resolve(PUB, rel);
    if (!file.startsWith(path.resolve(PUB))) { res.writeHead(403); return res.end(); }

    fs.readFile(file, (err, buf) => {
      if (err) { res.writeHead(404); return res.end('not found'); }
      res.writeHead(200, { 'content-type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream' });
      res.end(buf);
    });
  });
  return new Promise(r => srv.listen(0, '127.0.0.1', () => r(srv)));
}

/**
 * Settle consent and language BEFORE the page's own scripts run, so the
 * cookie bar never appears and i18n paints in the language we are shooting.
 * The keys are the ones the product actually uses (common-widgets.js and
 * i18n.js) — a guessed key leaves the bar sitting over the subject.
 */
const SEED = (lang) => {
  try {
    localStorage.setItem('guideon-cookie-consent-v1', 'all');
    localStorage.setItem('gd_lang', lang);
  } catch {}
};

/** Hide anything that would date the picture or cover the subject. */
const TIDY = `
  .gd-cookie-bar, #chat-fab, #chat-box, #toast-container, .toast,
  .gd-app-banner, #gdInstallPrompt { display: none !important; }
  *, *::before, *::after { animation: none !important; transition: none !important; }
`;

async function grab(browser, { name, url, width = 1280, height = 820, full = false,
                               wait, click, clicks, delay = 900, pre, mobile = false,
                               lang = 'en', clip, role = 'guide', post, part }) {
  setRole(role);
  const page = await browser.newPage();
  try {
    await page.setViewport(mobile
      ? { width: 414, height: 896, isMobile: true, hasTouch: true, deviceScaleFactor: 2 }
      : { width, height, deviceScaleFactor: 2 });
    await page.evaluateOnNewDocument(SEED, lang);
    page.on('pageerror', () => {});   // a page's own JS error is not our business here

    await page.goto(url, { waitUntil: 'networkidle2', timeout: 30000 });
    await page.addStyleTag({ content: TIDY });
    if (pre)  await page.evaluate(pre);
    if (wait) await page.waitForSelector(wait, { timeout: 15000 }).catch(() => {});

    for (const sel of [].concat(clicks || click || [])) {
      await page.evaluate(s => document.querySelector(s)?.click(), sel);
      await new Promise(r => setTimeout(r, 450));
    }
    // post runs AFTER the clicks, which is the only time a modal exists.
    if (post) { await page.evaluate(post); await new Promise(r => setTimeout(r, 350)); }

    await new Promise(r => setTimeout(r, delay));
    const file = path.join(OUT, name + '.png');
    // clip: shoot one element whole (the tour modal is taller than any
    // viewport, and fullPage on a page with a fixed modal captures the page
    // behind it instead).
    let box = clip ? await page.evaluate(sel => {
      const el = document.querySelector(sel); if (!el) return null;
      const r = el.getBoundingClientRect();
      return { x: r.x + scrollX, y: r.y + scrollY, width: r.width, height: r.height };
    }, clip) : null;
    // A form taller than a page is unreadable once scaled into a column, so
    // a tall clip is taken in halves: part 1 is the top, part 2 the bottom.
    if (box && part) {
      const h = Math.ceil(box.height / 2);
      box = { ...box, y: box.y + (part === 2 ? h : 0), height: h };
    }
    await page.screenshot(box
      ? { path: file, clip: box, captureBeyondViewport: true }
      : { path: file, fullPage: full });
    const kb = (fs.statSync(file).size / 1024).toFixed(0);
    console.log(`  ok  ${name}.png  ${kb} KB`);
  } catch (e) {
    console.log(`  !!  ${name}: ${e.message.split('\n')[0]}`);
  } finally {
    await page.close();
  }
}

/** The modal's tab strip, by the data-a0 the page itself uses. */
const tourTab = a0 => `#tourModal .nav-link[data-a0="${a0}"]`;
const OPEN    = '[data-act-click="openTourModal"]';
const MODAL   = '#tourModal .modal-content';

/**
 * Every picture is taken twice, once per language, because the handbook is
 * bilingual and a reader following the Arabic half should see the Arabic
 * interface. The file names carry the suffix: home-en.png / home-ar.png.
 */
function plan(base, lang) {
  const P = p => base + p;
  const sfx = n => `${n}-${lang}`;
  const shot = (name, url, extra = {}) => ({ name: sfx(name), url: P(url), lang, ...extra });
  // Bootstrap's modal is position:fixed. Capturing beyond the viewport does
  // not repaint a fixed element, so the bottom of a tall modal came out as
  // the dashboard showing through. Dropping it into normal flow and hiding
  // everything else makes the whole form paint.
  const flattenModal = () => {
    const m = document.getElementById('tourModal');
    if (!m) return;
    document.querySelectorAll('.modal-backdrop').forEach(b => b.remove());
    Object.assign(m.style, { position: 'static', overflow: 'visible', display: 'block' });
    m.querySelectorAll('.modal-dialog, .modal-body').forEach(el =>
      Object.assign(el.style, { maxHeight: 'none', overflow: 'visible', margin: '0' }));
    // Hide only branches that do NOT contain the modal — #tourModal is not
    // necessarily a direct child of body, and hiding its ancestor collapses it
    // to zero width.
    for (const c of [...document.body.children]) if (c !== m && !c.contains(m)) c.style.display = 'none';
    Object.assign(document.body.style, { overflow: 'visible', padding: '0' });
    document.body.classList.remove('modal-open');
  };

  const tourShot = (name, tab, part) => shot(name, '/guide-dashboard.html', {
    clicks: tab ? [OPEN, tourTab(tab)] : [OPEN],
    clip: MODAL, delay: 1500, post: flattenModal, part,
  });

  return [
    // Public pages — what a visitor sees before signing in.
    shot('home',         '/'),
    shot('explore',      '/explore.html',      { delay: 2200 }),
    shot('search',       '/search.html',       { delay: 1800 }),
    shot('how-it-works', '/how-it-works.html', { full: true }),
    shot('register',     '/register.html'),
    shot('login',        '/login.html'),

    // The provider dashboard — only reachable with a session, which is why
    // these cannot be taken by visiting the live site anonymously.
    shot('guide-dashboard', '/guide-dashboard.html', { delay: 2000 }),

    // The Add-New-Tour form, one picture per tab, each clipped whole.
    tourShot('tour-basics-a', null, 1),
    tourShot('tour-basics-b', null, 2),
    tourShot('tour-variants', 'variants'),
    tourShot('tour-addons',   'addons'),
    tourShot('tour-dates',    'dates'),
    tourShot('tour-offer',    'offer'),

    // The tourist's side, so a provider knows what their customer sees.
    shot('tourist-dashboard', '/tourist-dashboard.html', { delay: 1800, role: 'tourist' }),

    // ── The traveller's path, for the tourist handbook ──
    shot('guide-profile', '/guide-profile.html?id=gd-sample-01', { delay: 2200, role: 'tourist' }),
    shot('tour-page',     '/tour-package.html?id=pkg-sample-001', { delay: 2400, role: 'tourist' }),
    shot('tour-page-full','/tour-package.html?id=pkg-sample-001', { delay: 2400, role: 'tourist', full: true }),
    shot('plan-trip',     '/plan-trip.html',     { delay: 1800, role: 'tourist' }),
    // The wishlist reads its ids from localStorage, not from an endpoint.
    shot('wishlist',      '/wishlist.html',      { delay: 1800, role: 'tourist',
      pre: () => localStorage.setItem('gd_wishlist', JSON.stringify(['gd-sample-01'])) }),
    shot('how-it-works-top', '/how-it-works.html', { delay: 1200 }),

    // Phone, for the mobile-app chapter.
    shot('home-mobile',    '/',             { mobile: true, delay: 1500 }),
    shot('explore-mobile', '/explore.html', { mobile: true, delay: 2200 }),
  ];
}

(async () => {
  const srv  = await serve();
  const base = `http://127.0.0.1:${srv.address().port}`;
  console.log(`serving public/ at ${base}`);

  const browser = await puppeteer.launch({
    headless: true,
    args: ['--no-sandbox', '--disable-setuid-sandbox', '--font-render-hinting=none'],
  });

  const only = process.argv.slice(2);
  const jobs = [...plan(base, 'en'), ...plan(base, 'ar')]
    .filter(j => !only.length || only.some(o => j.name.startsWith(o)));
  console.log(`capturing ${jobs.length} shot(s) into ${OUT}\n`);
  for (const j of jobs) await grab(browser, j);

  await browser.close();
  srv.close();
  console.log('\ndone');
})();
