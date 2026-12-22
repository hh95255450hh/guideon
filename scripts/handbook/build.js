/**
 * Builds the bilingual Guideon handbook as a PDF.
 *
 * Layout: every section is one A4 page carrying the Arabic column (RTL) and
 * the English column (LTR) side by side, with the screenshot beneath both —
 * so a reader of either language sees the same picture without flipping
 * pages, and the two halves cannot drift apart as separate documents would.
 *
 * Screenshots come from capture.js, which photographs the real pages.
 *
 * Usage: node scripts/handbook/build.js
 *   (run node scripts/handbook/capture.js first)
 */
const fs   = require('fs');
const path = require('path');
const puppeteer = require('puppeteer');
const sharp     = require('sharp');
// Two books share this renderer: the provider handbook and the traveller
// one. Keeping one renderer means a layout fix lands in both.
const BOOKS = {
  provider: { file: './content',         out: 'guideon-handbook.pdf',
    arTitle: 'دليل استخدام المنصّة',   arSub: 'تسجيل الرحلات خطوة بخطوة',
    enTitle: 'Platform Handbook',       enSub: 'Registering tours, step by step' },
  tourist:  { file: './content-tourist', out: 'guideon-handbook-tourist.pdf',
    arTitle: 'دليل السائح',             arSub: 'ابحث، احجز، استمتع — خطوة بخطوة',
    enTitle: 'Traveller\'s Handbook',   enSub: 'Search, book, enjoy — step by step' },
};
BOOKS.combined = { out: 'guideon-handbook-full.pdf',
  arTitle: 'دليل Guideon الكامل',   arSub: 'للمزوّد وللسائح — في ملف واحد',
  enTitle: 'The Complete Guideon Handbook', enSub: 'For providers and travellers — in one file',
  // One cover and one table of contents rather than two books stapled
  // together: a merged PDF with two covers reads as two documents that
  // happen to share a file.
  parts: [
    { file: './content',
      ar: 'الجزء الأول · للمرشد والشركة', en: 'Part One · For guides and companies',
      arSub: 'تسجيل الرحلات وإدارة الحجوزات', enSub: 'Registering tours and managing bookings' },
    { file: './content-tourist',
      ar: 'الجزء الثاني · للسائح', en: 'Part Two · For travellers',
      arSub: 'ابحث، احجز، استمتع', enSub: 'Search, book, enjoy' },
  ] };

// For WhatsApp. A4 with two columns is right for print and a laptop, but a
// guide opens this on a phone, where 8pt in a half-width column means
// pinching and sideways scrolling on every page. A tall narrow page is the
// shape a phone actually is: one column, bigger type, and only the language
// the reader has. One section is still one page, so the overflow check and
// the preview keep working unchanged.
BOOKS.guide_mobile = { file: './content', out: 'guideon-handbook-guide-mobile.pdf',
  lang: 'ar', pageW: '108mm', pageH: '292mm',
  arTitle: 'دليل المرشد', arSub: 'تسجيل الرحلات خطوة بخطوة' };

const BOOK_KEY = process.argv.find(a => BOOKS[a]) || 'provider';
const BOOK     = BOOKS[BOOK_KEY];
// A divider entry is a part title page, not a content section.
const SECTIONS = BOOK.parts
  ? BOOK.parts.flatMap(pt => [{ divider: pt }, ...require(pt.file)])
  : require(BOOK.file);

const HERE = __dirname;
const ROOT = path.join(HERE, '..', '..');
const SHOTS = path.join(HERE, 'shots');
const OUT   = path.join(ROOT, 'public', 'guides', BOOK.out);

const b64 = (p, mime) => fs.existsSync(p)
  ? `data:${mime};base64,${fs.readFileSync(p).toString('base64')}` : '';

const LOGO = b64(path.join(ROOT, 'public', 'logo.png'), 'image/png');
const ICON_FONT = b64(
  path.join(ROOT, 'public', 'vendor', 'bootstrap-icons', 'fonts', 'bootstrap-icons.woff2'),
  'font/woff2');

/**
 * A screenshot, preferring the language asked for, falling back to the other.
 *
 * Embedded as JPEG, not PNG. The captures are 2x-scaled PNGs and the
 * traveller book came to 25 MB that way — a file people are asked to open on
 * a phone. 1500px wide at quality 80 is still far more detail than A4 can
 * print, and the encoding is cached so a rebuild does not redo the work.
 */
const _encCache = new Map();
async function prepareShots() {
  const files = fs.existsSync(SHOTS) ? fs.readdirSync(SHOTS).filter(f => f.endsWith('.png')) : [];
  for (const f of files) {
    const buf = await sharp(path.join(SHOTS, f))
      .resize({ width: 1500, withoutEnlargement: true })
      .flatten({ background: '#ffffff' })      // screenshots can carry alpha
      .jpeg({ quality: 80, mozjpeg: true })
      .toBuffer();
    _encCache.set(f.replace(/\.png$/, ''), `data:image/jpeg;base64,${buf.toString('base64')}`);
  }
}

function shotFor(name, lang) {
  if (!name) return '';
  for (const l of [lang, lang === 'ar' ? 'en' : 'ar']) {
    const hit = _encCache.get(`${name}-${l}`);
    if (hit) return hit;
  }
  return '';
}

const esc = s => String(s).replace(/&(?!#?\w+;)/g, '&amp;').replace(/</g, '&lt;');
/** Content is ours and carries deliberate <b>; escape only stray ampersands. */
const rich = s => String(s).replace(/&(?!#?\w+;|lt;|gt;)/g, '&amp;');

// ── blocks ───────────────────────────────────────────────────
const ul = items => `<ul>${items.map(i => `<li>${rich(i)}</li>`).join('')}</ul>`;

const kv = rows => `<table class="kv">${rows.map(([k, v]) =>
  `<tr><th>${rich(k)}</th><td>${rich(v)}</td></tr>`).join('')}</table>`;

const steps = rows => `<ol class="steps">${rows.map(([t, d]) =>
  `<li><b>${rich(t)}</b><span>${rich(d)}</span></li>`).join('')}</ol>`;

const callout = (kind, icon, text) =>
  `<div class="cal ${kind}"><i class="bi bi-${icon}"></i><span>${rich(text)}</span></div>`;

function column(c, lang) {
  const parts = [`<h2>${esc(c.h)}</h2>`];
  if (c.p)     parts.push(`<p>${rich(c.p)}</p>`);
  if (c.steps) parts.push(steps(c.steps));
  if (c.kv)    parts.push(kv(c.kv));
  if (c.ul)    parts.push(ul(c.ul));
  if (c.tip)   parts.push(callout('tip',  'lightbulb',           c.tip));
  if (c.note)  parts.push(callout('note', 'info-circle',         c.note));
  if (c.warn)  parts.push(callout('warn', 'exclamation-triangle', c.warn));
  return `<div class="col ${lang}" dir="${lang === 'ar' ? 'rtl' : 'ltr'}" lang="${lang}">${parts.join('')}</div>`;
}

function page(sec, i) {
  if (sec.divider) {
    const d = sec.divider;
    return `<section class="pg part">
      <div class="part-inner">
        <div class="part-rule"></div>
        <h2 dir="rtl">${esc(d.ar)}</h2><p dir="rtl">${esc(d.arSub)}</p>
        <h2 dir="ltr">${esc(d.en)}</h2><p dir="ltr">${esc(d.enSub)}</p>
        <div class="part-rule"></div>
      </div>
    </section>`;
  }
  if (BOOK.lang) {
    const only = shotFor(sec.shot, BOOK.lang);
    return `<section class="pg">
      <header class="ph"><span class="brand">GUIDEON</span><span class="pn">${i + 1}</span></header>
      <div class="cols">${column(sec[BOOK.lang], BOOK.lang)}</div>
      ${only ? `<div class="figs"><figure><img src="${only}"></figure></div>` : ''}
      <footer class="pf"><span>guideon.om</span><span>شركة رؤية للفكر الرقمي</span></footer>
    </section>`;
  }
  const img = shotFor(sec.shot, 'en');
  const imgAr = shotFor(sec.shot, 'ar');
  // Both languages exist for every shot, so show each column its own: an
  // Arabic reader following an English screenshot has to translate the UI in
  // their head, which is exactly the work the handbook should remove.
  const figure = img ? `
    <div class="figs">
      ${imgAr ? `<figure><img src="${imgAr}"><figcaption dir="rtl">الشاشة بالعربية</figcaption></figure>` : ''}
      <figure><img src="${img}"><figcaption>The screen in English</figcaption></figure>
    </div>` : '';

  return `<section class="pg">
    <header class="ph"><span class="brand">GUIDEON</span><span class="pn">${i + 1}</span></header>
    <div class="cols">${column(sec.ar, 'ar')}${column(sec.en, 'en')}</div>
    ${figure}
    <footer class="pf"><span>guideon.om</span><span>شركة رؤية للفكر الرقمي · Vision for Digital Thought</span></footer>
  </section>`;
}

function cover() {
  let n = 0;
  const toc = SECTIONS.map(s => {
    if (s.divider) return `<tr class="part-row"><td></td>
      <td dir="rtl">${esc(s.divider.ar)}</td><td dir="ltr">${esc(s.divider.en)}</td></tr>`;
    n++;
    if (BOOK.lang) return `<tr><td class="n">${n}</td><td dir="rtl" colspan="2">${
      esc(s[BOOK.lang].h.replace(/^\d+\s·\s/, ''))}</td></tr>`;
    return `<tr><td class="n">${n}</td><td dir="rtl">${esc(s.ar.h.replace(/^\d+\s·\s/, ''))}</td>
         <td dir="ltr">${esc(s.en.h.replace(/^\d+\s·\s/, ''))}</td></tr>`;
  }).join('');
  // Both parts' contents on one page needs tighter rows.
  const dense = BOOK.parts ? ' dense' : '';
  return `<section class="pg cover${dense}">
    ${LOGO ? `<img class="logo" src="${LOGO}">` : '<div class="wordmark">GUIDEON</div>'}
    <h1 dir="rtl">${BOOK.arTitle}<br><small>${BOOK.arSub}</small></h1>
    ${BOOK.lang ? '' : `<h1 dir="ltr">${BOOK.enTitle}<br><small>${BOOK.enSub}</small></h1>`}
    <div class="rule"></div>
    <table class="toc">${toc}</table>
    <div class="cover-foot">
      <div>guideon.om · 22 December 2026 · ٢٢ ديسمبر ٢٠٢٦</div>
      <div>شركة رؤية للفكر الرقمي · Vision for Digital Thought</div>
    </div>
  </section>`;
}

const CSS = `
@font-face { font-family:'bi'; src:url('${ICON_FONT}') format('woff2'); font-display:block; }
.bi::before { font-family:'bi'; font-style:normal; display:inline-block; }
.bi-lightbulb::before{content:"\\F46F";} .bi-info-circle::before{content:"\\F431";}
.bi-exclamation-triangle::before{content:"\\F33A";}

@page { size: ${BOOK.pageW ? BOOK.pageW + ' ' + BOOK.pageH : 'A4'}; margin: 0; }
* { box-sizing: border-box; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
html, body { margin:0; padding:0; background:#fff;
  font-family:'Segoe UI','Noto Sans Arabic',Tahoma,Arial,sans-serif; color:#15213d; }

.pg { width:${BOOK.pageW || '210mm'}; height:${BOOK.pageH || '297mm'};
      padding:${BOOK.pageW ? '10mm 8mm 9mm' : '13mm 12mm 10mm'}; position:relative;
      page-break-after:always; overflow:hidden; display:flex; flex-direction:column; }
.pg:last-child { page-break-after:auto; }

.ph { display:flex; justify-content:space-between; align-items:center;
      border-bottom:2px solid #0f7b6c; padding-bottom:2.5mm; margin-bottom:4mm; flex:0 0 auto; }
.brand { font-weight:800; font-size:10pt; letter-spacing:2px; color:#0f1c3e; }
.pn { font-size:9pt; color:#0f7b6c; font-weight:700; }

.pf { position:absolute; bottom:6mm; left:12mm; right:12mm; display:flex;
      justify-content:space-between; font-size:6.5pt; color:#93a1bb;
      border-top:1px solid #e3e9f2; padding-top:2mm; }

.cols { display:flex; gap:6mm; flex:0 0 auto; }
.col  { flex:1 1 50%; min-width:0; font-size:8.1pt; line-height:1.5; }
.col.ar { border-inline-end:1px solid #e9eef6; padding-inline-end:5mm; }

h2 { font-size:11pt; color:#0f7b6c; margin:0 0 2.5mm; font-weight:800; line-height:1.25; }
p  { margin:0 0 2.5mm; }
.col b { color:#0f1c3e; }

ul { margin:0 0 2.5mm; padding-inline-start:4.5mm; }
li { margin-bottom:1.2mm; }

ol.steps { margin:0 0 2.5mm; padding:0; list-style:none; counter-reset:s; }
ol.steps li { counter-increment:s; position:relative; padding-inline-start:7mm; margin-bottom:2mm; }
ol.steps li::before { content:counter(s); position:absolute; inset-inline-start:0; top:0.2mm;
  width:5mm; height:5mm; border-radius:50%; background:#0f7b6c; color:#fff;
  font-size:6.5pt; font-weight:800; display:flex; align-items:center; justify-content:center; }
ol.steps b { display:block; }
ol.steps span { color:#4a5878; }

table.kv { width:100%; border-collapse:collapse; margin:0 0 2.5mm; }
table.kv th, table.kv td { border-bottom:1px solid #eef2f8; padding:1.1mm 1.5mm;
  text-align:start; vertical-align:top; font-size:7.6pt; }
table.kv th { width:36%; font-weight:700; color:#0f1c3e; }
table.kv td { color:#4a5878; }

.cal { display:flex; gap:2mm; align-items:flex-start; border-radius:1.6mm;
       padding:1.8mm 2.2mm; margin:0 0 2mm; font-size:7.4pt; line-height:1.45; }
.cal i { font-size:8pt; flex:0 0 auto; margin-top:.2mm; }
.cal.tip  { background:#e8f5f0; color:#0b5d52; }
.cal.note { background:#eef3fb; color:#2b4474; }
.cal.warn { background:#fdf2e9; color:#9a4b0b; }

.figs { margin-top:auto; padding-top:3mm; display:flex; gap:4mm; align-items:flex-end;
        justify-content:center; padding-bottom:8mm; }
.figs figure { margin:0; flex:1 1 0; min-width:0; text-align:center; }
.figs img { width:100%; max-height:118mm; object-fit:contain; object-position:bottom;
            border:1px solid #dfe6f1; border-radius:1.6mm; }
.figs figcaption { font-size:6.4pt; color:#93a1bb; margin-top:1.2mm; }

/* Cover */
.cover { justify-content:flex-start; align-items:center; text-align:center;
         background:linear-gradient(160deg,#0f1c3e 0%,#13284f 55%,#0f7b6c 100%); color:#fff;
         padding-top:24mm; }
.cover .logo { height:22mm; margin-bottom:7mm; filter:brightness(0) invert(1); }
.cover .wordmark { font-size:24pt; font-weight:900; letter-spacing:4px; margin-bottom:7mm; }
.cover h1 { font-size:17pt; font-weight:800; margin:0 0 3mm; line-height:1.35; }
.cover h1 small { font-size:9.5pt; font-weight:500; color:#a9d8d0; }
.cover .rule { width:34mm; height:2px; background:#c9a84a; margin:5mm 0 6mm; }
table.toc { width:86%; border-collapse:collapse; font-size:7.6pt; }
table.toc td { padding:1.15mm 2mm; border-bottom:1px solid rgba(255,255,255,.14);
               color:#dce8f5; vertical-align:top; }
table.toc td.n { width:7mm; color:#c9a84a; font-weight:800; }
/* .pg is a column flexbox, so the title block needs margin:auto on both
   ends to sit in the optical centre rather than drifting to the bottom. */
.pg.part { background:linear-gradient(150deg,#0f1c3e,#0f7b6c); color:#fff;
           text-align:center; justify-content:center; }
.pg.part .part-inner { width:100%; margin:auto 0; }
.pg.part h2 { color:#fff; font-size:15pt; margin:0 0 1.5mm; font-weight:800; }
.pg.part p  { color:#a9d8d0; font-size:9pt; margin:0 0 9mm; }
.pg.part p:last-of-type { margin-bottom:0; }
.pg.part .part-rule { width:30mm; height:2px; background:#c9a84a; margin:0 auto 9mm; }
.pg.part .part-rule:last-child { margin:9mm auto 0; }
table.toc tr.part-row td { color:#c9a84a; font-weight:800; padding-top:3mm;
  border-bottom:1px solid rgba(201,168,74,.5); }
.cover.dense table.toc { font-size:6.5pt; }
.cover.dense table.toc td { padding:.62mm 2mm; }
.cover.dense .logo { height:16mm; margin-bottom:5mm; }
.cover.dense h1 { font-size:14pt; margin-bottom:2mm; }
.cover.dense { padding-top:14mm; }

.cover-foot { position:absolute; bottom:11mm; left:0; right:0;
              font-size:7pt; color:#a9d8d0; line-height:1.7; }

${BOOK.pageW ? `
/* Phone edition: one column, larger type, screenshot full width.
   These sizes are tuned against the overflow check, not guessed. */
.col { font-size:9.6pt; line-height:1.62; }
.col.ar { border-inline-end:none; padding-inline-end:0; }
h2 { font-size:13pt; margin-bottom:3.5mm; }
p, li { margin-bottom:3mm; }
.cal { font-size:9pt; }
ol.steps li { padding-inline-start:8.5mm; margin-bottom:3.2mm; }
ol.steps li::before { width:6mm; height:6mm; font-size:8pt; }
.figs figure { flex:1 1 100%; }
.pf { bottom:5mm; left:8mm; right:8mm; font-size:6pt; }
.ph { margin-bottom:5mm; }
.cover h1 { font-size:17pt; }
.cover .logo { height:20mm; }
table.toc { font-size:9pt; }
table.toc td { padding:1.3mm 2mm; }
` : ''}
`;

const buildHtml = () => `<!DOCTYPE html><html lang="ar"><head><meta charset="UTF-8">
<title>Guideon Handbook</title><style>${CSS}</style></head><body>
${cover()}
${SECTIONS.map(page).join('\n')}
</body></html>`;

(async () => {
  await prepareShots();
  const missing = SECTIONS.filter(s => s.shot && !shotFor(s.shot, 'en'));
  if (missing.length) {
    console.log('missing screenshots (run capture.js first): ' +
      missing.map(s => s.shot).join(', '));
  }

  const tmp = path.join(HERE, `_handbook-${BOOK_KEY}.html`);
  fs.writeFileSync(tmp, buildHtml(), 'utf8');

  const browser = await puppeteer.launch({ headless: true, args: ['--no-sandbox'] });
  const page_ = await browser.newPage();
  await page_.setViewport({ width: 1000, height: 1414, deviceScaleFactor: 1.5 });
  await page_.goto('file:///' + tmp.replace(/\\/g, '/'), { waitUntil: 'networkidle0', timeout: 120000 });
  await page_.evaluateHandle('document.fonts.ready');

  // --preview also writes one PNG per page. A PDF cannot be inspected here
  // without poppler, and shipping a handbook whose pages were never looked
  // at is how an overflowing column or a clipped screenshot reaches a reader.
  if (process.argv.includes('--preview')) {
    const dir = path.join(HERE, 'preview', BOOK_KEY);
    fs.mkdirSync(dir, { recursive: true });
    const pages = await page_.$$('.pg');
    for (let i = 0; i < pages.length; i++) {
      await pages[i].screenshot({ path: path.join(dir, `p${String(i + 1).padStart(2, '0')}.png`) });
    }
    console.log(`preview: ${pages.length} page images in ${dir}`);

    // Overflow check: a page taller than A4 silently loses its bottom edge.
    const over = await page_.evaluate(() => {
      const out = [];
      document.querySelectorAll('.pg').forEach((el, i) => {
        if (el.scrollHeight > el.clientHeight + 2)
          out.push(`page ${i + 1}: content overflows by ${el.scrollHeight - el.clientHeight}px`);
      });
      return out;
    });
    console.log(over.length ? over.join('\n') : 'no page overflows');
  }

  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  await page_.pdf({ path: OUT, printBackground: true,
                    ...(BOOK.pageW ? { width: BOOK.pageW, height: BOOK.pageH } : { format: 'A4' }),
                    margin: { top: 0, bottom: 0, left: 0, right: 0 } });
  await browser.close();
  fs.rmSync(tmp, { force: true });

  console.log(`\n${BOOK_KEY} PDF: ${OUT}`);
  const bytes = fs.readFileSync(OUT);
  const pages = (bytes.toString('latin1').match(/\/Type\s*\/Page[^s]/g) || []).length;
  console.log(`pages: ${pages}   size: ${(bytes.length / 1048576).toFixed(1)} MB`);
  if (pages !== SECTIONS.length + 1)
    console.log(`note: ${SECTIONS.length + 1} expected but ${pages} pages — something wrapped`);
})();
