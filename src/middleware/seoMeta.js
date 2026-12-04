/**
 * Server-side SEO meta injection for shareable entity pages.
 *
 * Social scrapers (WhatsApp, Facebook, Twitter, LinkedIn) and many crawlers do
 * NOT run JavaScript, so client-injected meta is invisible to them. This
 * middleware intercepts /guide-profile.html and /tour-package.html, looks up
 * the entity, and rewrites the <title> + injects Open Graph / Twitter / canonical
 * tags into the static HTML before serving — so a shared guide link shows the
 * guide's name, photo and bio.
 */
const fs   = require('fs');
const path = require('path');
const SupabaseDB = require('../models/SupabaseDB');

const users    = new SupabaseDB('users');
const packages = new SupabaseDB('tour_packages');

const APP_URL = (process.env.APP_URL || 'https://guideon.om').replace(/\/$/, '');
const PUBLIC  = path.join(__dirname, '..', '..', 'public');

// Cache the raw HTML templates in memory (re-read on change is unnecessary here).
const fileCache = {};
function readTemplate(name) {
  if (!fileCache[name]) {
    try { fileCache[name] = fs.readFileSync(path.join(PUBLIC, name), 'utf8'); }
    catch { fileCache[name] = null; }
  }
  return fileCache[name];
}

function esc(s) {
  return String(s || '').replace(/[&<>"']/g, c =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function metaBlock({ title, description, image, url, jsonld, ogType = 'profile' }) {
  const t = esc(title), d = esc(description), img = esc(image), u = esc(url);
  // JSON-LD is machine-readable, so it just needs to be safe inside a <script>.
  // Accept a single object or an array (entity + BreadcrumbList) → one <script> each.
  const ld = jsonld
    ? (Array.isArray(jsonld) ? jsonld : [jsonld])
        .filter(Boolean)
        .map(o => `\n<script type="application/ld+json">${JSON.stringify(o).replace(/</g, '\\u003c')}</script>`)
        .join('')
    : '';
  // A marker the page script checks before it rewrites document.title.
  // All four detail pages replaced this title with a shorter one of their
  // own — "Name — Guideon" instead of "Name — Tour Guide in Nizwa | Guideon"
  // — and Google renders the page, so the client-side title is the one it
  // indexes. The server-rendered title was being thrown away on exactly the
  // pages it was written for.
  return `<title>${t}</title>
<meta name="x-seo-title" content="1">
<meta name="description" content="${d}">
<link rel="canonical" href="${u}">
<meta property="og:site_name" content="Guideon">
<meta property="og:type" content="${ogType}">
<meta property="og:title" content="${t}">
<meta property="og:description" content="${d}">
<meta property="og:url" content="${u}">
<meta property="og:image" content="${img}">
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:title" content="${t}">
<meta name="twitter:description" content="${d}">
<meta name="twitter:image" content="${img}">${ld}`;
}

const ORG = { '@type': 'Organization', name: 'Guideon', url: APP_URL };
// Only emit an aggregateRating when there is at least one real review + score
// (Google rejects/ignores a rating of 0 or reviewCount 0).
function rating(score, count) {
  const s = parseFloat(score) || 0, c = parseInt(count) || 0;
  return (s > 0 && c > 0)
    ? { '@type': 'AggregateRating', ratingValue: s, reviewCount: c } : undefined;
}
function places(list) {
  const arr = (Array.isArray(list) ? list : []).filter(Boolean).slice(0, 6);
  return arr.length ? arr.map(n => ({ '@type': 'Place', name: n })) : undefined;
}
// BreadcrumbList so Google shows a Home › Section › Page trail in results.
// items: [{ name, url }] top-to-bottom.
function crumbs(items) {
  return {
    '@context': 'https://schema.org',
    '@type': 'BreadcrumbList',
    itemListElement: items.map((it, i) => ({
      '@type': 'ListItem', position: i + 1, name: it.name, item: it.url,
    })),
  };
}

// Replace the first <title>…</title> with our title + meta block.
// Tags metaBlock writes. The page's own copies are removed first, so a crawler
// never sees two descriptions or two canonicals (Google then picks one at random).
const OWN_TAGS = /\n?\s*<(?:meta\s+(?:name|property)="(?:description|og:[a-z_:]+|twitter:[a-z_:]+)"[^>]*|link\s+rel="canonical"[^>]*)>/gi;
function inject(html, block) {
  html = html.replace(OWN_TAGS, '');
  if (html.match(/<title>[\s\S]*?<\/title>/i)) {
    return html.replace(/<title>[\s\S]*?<\/title>/i, block);
  }
  return html.replace(/<head[^>]*>/i, m => m + '\n' + block);
}


// A provider's own bio can be one line. One guide's is 43 characters, which
// made the meta description shorter than the 50 a search engine will use and
// left the whole profile at ~215 words. Rather than overwrite what they wrote,
// top it up with facts from their own row, and never invent a figure: a field
// that is empty contributes no clause.
function padDescription(own, tail) {
  const text = String(own || '').trim();
  if (text.length >= 120) return text.slice(0, 200);
  const joined = text ? `${text} ${tail}` : tail;
  return joined.slice(0, 200);
}
// Pick the padding that matches the script the provider wrote in. An Arabic
// description topped up with an English sentence reads as broken to exactly
// the reader it is aimed at.
function describe(own, ar, en) {
  return padDescription(own, /[\u0600-\u06FF]/.test(String(own || '')) ? ar : en);
}
function guideFacts(g) {
  const dests  = (Array.isArray(g.destinations) ? g.destinations : []).filter(Boolean).slice(0, 6);
  const langs  = (Array.isArray(g.languages) ? g.languages : []).filter(Boolean).slice(0, 6);
  const specs  = (Array.isArray(g.specialisations) ? g.specialisations : []).filter(Boolean).slice(0, 6);
  const price  = Number(g.pricePerDay) || 0;
  const rate   = Number(g.rating) || 0;
  const revs   = Number(g.totalReviews) || 0;
  const books  = Number(g.totalBookings) || 0;
  const out = [];
  out.push(`${esc(String(g.fullName || 'This guide').trim())} is ${g.isVerified ? 'a verified guide on' : 'listed on'} Guideon`
    + `${g.isMinistryLicensed ? ', and holds a Ministry of Heritage and Tourism licence' : ''}`
    + `${dests.length ? `, guiding in ${dests.map(esc).join(', ')}` : ' in Oman'}.`);
  if (specs.length) out.push(`Their focus is ${specs.map(esc).join(', ')}.`);
  if (langs.length) out.push(`Tours are guided in ${langs.map(esc).join(', ')}.`);
  if (price > 0) out.push(`The day rate is ${price.toFixed(3)} OMR, agreed before you book.`);
  if (rate > 0 && revs > 0) out.push(`Travellers rate them ${rate.toFixed(1)} out of 5 across ${revs} review${revs > 1 ? 's' : ''}.`);
  else out.push('No reviews have been left yet — this guide is new to the platform.');
  if (books > 0) out.push(`${books} booking${books > 1 ? 's have' : ' has'} been completed through Guideon.`);
  out.push('Request a custom trip to get a price offer, then book and pay on Guideon;'
    + ' the guide is paid after the tour.');
  return out.join(' ');
}
function guideFAQ(g) {
  const dests = (Array.isArray(g.destinations) ? g.destinations : []).filter(Boolean);
  const langs = (Array.isArray(g.languages) ? g.languages : []).filter(Boolean);
  const price = Number(g.pricePerDay) || 0;
  const nm = esc(String(g.fullName || 'this guide').trim());
  const qa = [];
  if (dests.length) qa.push([`Where does ${nm} guide?`, `In ${dests.slice(0, 6).map(esc).join(', ')}.`]);
  if (langs.length) qa.push([`Which languages does ${nm} speak?`, `${langs.slice(0, 6).map(esc).join(', ')}.`]);
  if (price > 0) qa.push([`How much does a day cost?`, `${price.toFixed(3)} OMR per day, confirmed in the price offer before you book.`]);
  qa.push([`Is this guide licensed?`, g.isMinistryLicensed
    ? `Yes — ${nm} holds a licence from Oman's Ministry of Heritage and Tourism.`
    : `${nm} is verified by Guideon. Ministry-licensed guides carry a licence badge on their profile.`]);
  qa.push([`How do I book?`, `Request a custom trip on this page, compare the offer, then book and pay through Guideon.`]);
  return qa;
}

async function guideMeta(id) {
  const g = await users.findById(id);
  // A suspended guide must not be served to a crawler either: the API now
  // 404s them, so rendering their name, bio and Person JSON-LD into the page
  // would leave an indexable profile for a provider who is off the platform.
  if (!g || g.userType !== 'guide' || g.isSuspended) return null;
  const dests = Array.isArray(g.destinations) ? g.destinations.filter(Boolean) : [];
  const where = dests.length ? ` in ${dests.slice(0, 3).join(', ')}` : ' in Oman';
  const name = String(g.fullName || '').trim();
  const title = `${name} — Tour Guide${where} | Guideon`;
  const arWhere = dests.length ? ` في ${dests.slice(0, 3).join('، ')}` : ' في عُمان';
  const description = describe(g.bio,
    `احجز ${name}، مرشدًا محليًا موثّقًا${arWhere} عبر Guideon — التقييمات واللغات وسعر اليوم والمواعيد المتاحة.`,
    `Book ${name}, a verified local tour guide${where} on Guideon — view reviews, languages, day rate and availability.`);
  const image = g.photo || `${APP_URL}/logo.png`;
  const url = `${APP_URL}/guide-profile.html?id=${id}`;
  const jsonld = {
    '@context': 'https://schema.org',
    '@type': 'Person',
    name: g.fullName,
    jobTitle: 'Tour Guide',
    image,
    description,
    url,
    worksFor: ORG,
    areaServed: places(dests),
    knowsLanguage: (Array.isArray(g.languages) ? g.languages.filter(Boolean) : undefined),
    aggregateRating: rating(g.rating, g.totalReviews),
  };
  const breadcrumb = crumbs([
    { name: 'Guideon', url: APP_URL },
    { name: 'Tour Guides', url: `${APP_URL}/#guides` },
    { name: g.fullName, url },
  ]);
  // Search Console flagged every one of these as a Soft 404. The meta tags
  // above were already correct — the BODY was the problem: without the page's
  // script the crawler saw a spinner reading "Loading guide profile…", a
  // hidden "Guide not found", and an em-dash in place of every field. That
  // reads as an error page, so Google indexed none of the guide profiles — the
  // pages the whole marketplace exists to surface.
  //
  // #pageContent is class="d-none" until the script runs, so filling it would
  // still be invisible to a crawler that does not execute JS. #loadingState is
  // visible from the first byte, so the summary goes there; the script hides it
  // the moment the real profile is ready, and a human just sees the content
  // sooner. The other three are filled too, for a crawler that does render.
  const langs = Array.isArray(g.languages) ? g.languages.filter(Boolean) : [];
  const bioText = (g.bio && g.bio.trim()) ? g.bio.trim() : description;
  const facts = [
    dests.length ? `${esc(dests.slice(0, 6).join('، '))}` : '',
    langs.length ? `${esc(langs.slice(0, 6).join('، '))}` : '',
  ].filter(Boolean);
  const summary =
    '<div class="container py-4" style="max-width:720px">' +
      `<p style="font-size:1.6rem;font-weight:800;margin-bottom:.5rem">${esc(g.fullName)}</p>` +
      `<p style="line-height:1.8">${esc(bioText.slice(0, 600))}</p>` +
      (facts.length ? `<p>${facts.join(' · ')}</p>` : '') +
      `<h2>About this guide</h2><p style="line-height:1.9">${guideFacts(g)}</p>` +
      '<h2>Common questions</h2>' +
      guideFAQ(g).map(([q, a]) => `<details class="seo-faq"><summary>${q}</summary><p>${a}</p></details>`).join('') +
      '<p><a href="/search.html">All guides in Oman</a></p>' +
    '</div>';
  const body = [
    ['loadingState',   summary],
    ['pName',          esc(g.fullName)],
    ['breadcrumbName', esc(g.fullName)],
    ['pBio',           esc(bioText.slice(0, 600))],
  ];
  const faqLd = {
    '@context': 'https://schema.org',
    '@type': 'FAQPage',
    mainEntity: guideFAQ(g).map(([q, a]) => ({
      '@type': 'Question', name: q,
      acceptedAnswer: { '@type': 'Answer', text: a },
    })),
  };
  return { title, description, image, url, jsonld: [jsonld, breadcrumb, faqLd], body };
}


// A tour page's own sections (highlights, inclusions, itinerary) are all
// d-none until the page script runs, so what a crawler actually read was the
// title and the description: 160-220 words across every tour. These two build
// the same facts as prose from the package row itself — no invented numbers,
// and a field that is missing simply contributes no sentence.
function tourDuration(p) {
  const d = Number(p.duration_days) || 0;
  const h = Number(p.duration_hours) || 0;
  const m = Number(p.duration_minutes) || 0;
  if (d > 1) return `${d} days`;
  if (d === 1) return 'a full day';
  if (h && m) return `${h} hours ${m} minutes`;
  if (h) return `${h} hour${h > 1 ? 's' : ''}`;
  if (m) return `${m} minutes`;
  return '';
}
function tourWhere(p) {
  const d = String(p.destination || '').trim();
  const r = String(p.region || '').trim();
  if (d && d.length <= 48) return d;
  if (r) return r;
  const first = d.split(/[,،\n·|]/)[0].trim();
  if (first && first.length <= 48) return first;
  return first ? first.slice(0, 48).trim() : 'Oman';
}
function tourFacts(p) {
  const price = parseFloat(p.price_adult ?? p.priceAdult ?? p.price) || 0;
  const child = parseFloat(p.price_child ?? p.child_price) || 0;
  const where = tourWhere(p);
  const dur = tourDuration(p);
  const max = Number(p.max_group_size) || 0;
  const langs = (Array.isArray(p.languages) ? p.languages : []).filter(Boolean).slice(0, 5);
  const inc = (Array.isArray(p.includes) ? p.includes : []).filter(Boolean).slice(0, 8);
  const exc = (Array.isArray(p.excludes) ? p.excludes : []).filter(Boolean).slice(0, 6);
  const hi = (Array.isArray(p.highlights) ? p.highlights : []).filter(Boolean).slice(0, 8);
  const days = Array.isArray(p.itinerary) ? p.itinerary.length : 0;
  const kind = p.providerType === 'company' ? 'tourism company' : 'licensed guide';

  const sentences = [];
  sentences.push(
    `This tour runs in ${esc(where)}${dur ? ` and lasts ${esc(dur)}` : ''}`
    + `${max ? `, for groups of up to ${max} people` : ''}. `
    + `It is operated by a ${kind} registered on Guideon`
    + `${p.difficulty ? `, and is rated ${esc(String(p.difficulty))} in difficulty` : ''}.`);
  if (price > 0) {
    sentences.push(`The adult price is ${price.toFixed(3)} OMR`
      + `${child > 0 ? `, and ${child.toFixed(3)} OMR per child` : ''}`
      + `${p.pricing_mode === 'per_person' ? ', charged per person' : ''}. `
      + `Payment is taken on Guideon and the guide is paid after the tour.`);
  }
  if (days > 1) sentences.push(`The itinerary is set out over ${days} days.`);
  if (langs.length) sentences.push(`It is guided in ${langs.map(esc).join(', ')}.`);
  if (hi.length) sentences.push(`Highlights include ${hi.map(esc).join('; ')}.`);
  if (inc.length) sentences.push(`The price includes ${inc.map(esc).join('; ')}.`);
  if (exc.length) sentences.push(`Not included: ${exc.map(esc).join('; ')}.`);
  if (p.meeting_point || p.meetingPoint) {
    sentences.push(`You meet your guide at ${esc(String(p.meeting_point || p.meetingPoint)).slice(0, 160)}.`);
  }
  if (p.cancellation_policy) {
    sentences.push(`Cancellation: ${esc(String(p.cancellation_policy)).slice(0, 200)}.`);
  }
  return '<h2>About this tour in brief</h2><p style="line-height:1.9">'
    + sentences.join(' ') + '</p>';
}
function tourFAQ(p) {
  const price = parseFloat(p.price_adult ?? p.priceAdult ?? p.price) || 0;
  const where = tourWhere(p);
  const dur = tourDuration(p);
  const max = Number(p.max_group_size) || 0;
  const qa = [];
  if (price > 0) qa.push([`How much does ${esc(p.title)} cost?`,
    `${price.toFixed(3)} OMR per adult, booked and paid on Guideon.`]);
  if (dur) qa.push([`How long does this tour take?`, `About ${esc(dur)}.`]);
  if (max) qa.push([`How many people can join?`, `Up to ${max} in one booking.`]);
  qa.push([`Where does the tour take place?`, `In ${esc(where)}, Oman.`]);
  qa.push([`Is the guide licensed?`,
    `Yes — every provider on Guideon is verified against a Ministry of Heritage and Tourism licence before they can publish a tour.`]);
  return qa;
}

async function tourMeta(id) {
  const p = await packages.findById(id);
  if (!p) return null;
  // The tour of a suspended provider is no longer served by the API, so it
  // must not be server-rendered for a crawler either.
  if (p.providerId) {
    const prov = await users.findById(p.providerId).catch(() => null);
    if (prov && prov.isSuspended) return null;
  }
  const title = `${p.title} — Tour in Oman | Guideon`;
  const description = describe(p.description,
    `احجز «${p.title}»، رحلة في ${tourWhere(p)} عبر Guideon — المدّة والسعر ونقطة الانطلاق في هذه الصفحة.`,
    `Book "${p.title}", a curated tour in ${tourWhere(p)} on Guideon — duration, price and meeting point on this page.`);
  const image = (Array.isArray(p.images) && p.images[0]) || p.coverImage || `${APP_URL}/logo.png`;
  const url = `${APP_URL}/tour-package.html?id=${id}`;
  const price = parseFloat(p.price_adult ?? p.priceAdult ?? p.price) || 0;
  const jsonld = {
    '@context': 'https://schema.org',
    '@type': 'Product',
    name: p.title,
    image,
    description,
    url,
    brand: { '@type': 'Brand', name: 'Guideon' },
    offers: price > 0 ? {
      '@type': 'Offer', price, priceCurrency: 'OMR',
      availability: 'https://schema.org/InStock', url,
    } : undefined,
    aggregateRating: rating(p.rating, p.totalReviews ?? p.total_reviews),
  };
  const breadcrumb = crumbs([
    { name: 'Guideon', url: APP_URL },
    { name: 'Tours', url: `${APP_URL}/#tours` },
    { name: p.title, url },
  ]);
  // Same skeleton problem as the guide profiles: without the page script a
  // crawler sees the literal word "Loading..." where the tour title belongs
  // and an empty paragraph where the description does. These containers are
  // visible from the first byte (no d-none wrapper), so filling them is enough.
  const descText = (p.description && p.description.trim())
    ? p.description.trim()
    : description;
  const faqs = tourFAQ(p);
  const faqLd = {
    '@context': 'https://schema.org',
    '@type': 'FAQPage',
    mainEntity: faqs.map(([q, a]) => ({
      '@type': 'Question', name: q,
      acceptedAnswer: { '@type': 'Answer', text: a },
    })),
  };
  const faqHtml = '<h2>Common questions</h2>'
    + faqs.map(([q, a]) => `<details class="seo-faq"><summary>${q}</summary><p>${a}</p></details>`).join('');
  const body = [
    ['pkgTitle',       esc(p.title)],
    ['pkgDescription', esc(descText.slice(0, 800))],
    ['pkgFacts',       tourFacts(p) + faqHtml],
  ];
  return { title, description, image, url, jsonld: [jsonld, breadcrumb, faqLd], body };
}


// Company profiles got the facts treatment last and were still the thinnest
// pages on the site — one is 127 words. Same rule as the guides: everything
// comes from the company's own row, and an empty field contributes no clause.
function companyProfileFacts(c) {
  const name   = esc(String(c.companyName || c.fullName || 'This company').trim());
  const dests  = (Array.isArray(c.companyDestinations) ? c.companyDestinations : []).filter(Boolean).slice(0, 8);
  const svcs   = (Array.isArray(c.companyServices) ? c.companyServices : []).filter(Boolean).slice(0, 8);
  const rate   = Number(c.rating) || 0;
  const revs   = Number(c.totalReviews) || 0;
  const books  = Number(c.totalBookings) || 0;
  const pkgs   = Array.isArray(c.packages) ? c.packages.length : 0;
  const founded = Number(c.foundedYear) || 0;
  const out = [];
  out.push(`${name} is ${c.isVerified ? 'a verified' : 'a'} tourism company on Guideon`
    + `${c.companyRegNo ? `, registered in Oman under commercial number ${esc(String(c.companyRegNo))}` : ' registered in Oman'}`
    + `${founded ? `, operating since ${founded}` : ''}`
    + `${dests.length ? `, and works across ${dests.map(esc).join(', ')}` : ''}.`);
  if (svcs.length) out.push(`It offers ${svcs.map(esc).join(', ')}.`);
  if (pkgs) out.push(`${pkgs} tour${pkgs > 1 ? 's are' : ' is'} published on this profile, each with its own price, duration and meeting point.`);
  if (rate > 0 && revs > 0) out.push(`Travellers rate the company ${rate.toFixed(1)} out of 5 across ${revs} review${revs > 1 ? 's' : ''}.`);
  else out.push('No reviews have been left yet — this company is new to the platform.');
  if (books > 0) out.push(`${books} booking${books > 1 ? 's have' : ' has'} been completed through Guideon.`);
  out.push('Bookings are made and paid on Guideon, and the company is paid after the tour.');
  return out.join(' ');
}
function companyProfileFAQ(c) {
  const name  = esc(String(c.companyName || c.fullName || 'this company').trim());
  const dests = (Array.isArray(c.companyDestinations) ? c.companyDestinations : []).filter(Boolean);
  const svcs  = (Array.isArray(c.companyServices) ? c.companyServices : []).filter(Boolean);
  const qa = [];
  if (dests.length) qa.push([`Where does ${name} operate?`, `In ${dests.slice(0, 8).map(esc).join(', ')}.`]);
  if (svcs.length) qa.push([`What does ${name} offer?`, `${svcs.slice(0, 8).map(esc).join(', ')}.`]);
  if (c.companyRegNo) qa.push([`Is ${name} a registered company?`,
    `Yes — it is registered in Oman under commercial number ${esc(String(c.companyRegNo))}, checked by Guideon before the profile was published.`]);
  qa.push([`How do I book with ${name}?`,
    `Pick a tour on this page or request a custom trip, agree the price offer, then book and pay through Guideon.`]);
  qa.push([`Who do I deal with on the day?`,
    `The company assigns one of its own guides, and you can message them on Guideon before the tour.`]);
  return qa;
}

async function companyMeta(id) {
  const c = await users.findById(id);
  if (!c || c.userType !== 'company' || c.isSuspended) return null;
  const name = c.companyName || c.fullName || 'Tourism Company';
  const dests = Array.isArray(c.companyDestinations) ? c.companyDestinations.filter(Boolean) : [];
  const where = dests.length ? ` in ${dests.slice(0, 3).join(', ')}` : ' in Oman';
  const title = `${name} — Tourism Company${where} | Guideon`;
  const arWhereC = dests.length ? ` في ${dests.slice(0, 3).join('، ')}` : ' في عُمان';
  const description = describe(c.companyDescription,
    `${name}، شركة سياحة عُمانية مسجّلة${arWhereC}. استعرض الرحلات والتقييمات واحجز عبر Guideon.`,
    `${name}, a registered Omani tourism company${where}. View tours, reviews and book on Guideon.`);
  const image = c.photo || `${APP_URL}/logo.png`;
  const url = `${APP_URL}/company-profile.html?id=${id}`;
  const jsonld = {
    '@context': 'https://schema.org',
    '@type': 'TravelAgency',
    name,
    image,
    description,
    url,
    address: { '@type': 'PostalAddress', addressCountry: 'OM' },
    areaServed: places(dests),
    aggregateRating: rating(c.rating, c.totalReviews),
  };
  const breadcrumb = crumbs([
    { name: 'Guideon', url: APP_URL },
    { name: 'Tourism Companies', url: `${APP_URL}/#companies` },
    { name, url },
  ]);
  // Company profiles reached the crawler as 32 words of chrome. Everything
  // here is provider-supplied text, so every value goes through esc() — it is
  // rendered into the page's HTML, not into a JSON blob.
  const svcs = Array.isArray(c.companyServices) ? c.companyServices.filter(Boolean) : [];
  // …but all four of those containers live inside #pageContent, which carries
  // d-none until the page's script runs. A crawler that does not execute JS
  // sees them as hidden, and what it reads instead is "جارٍ تحميل ملف
  // الشركة… تعذّر العثور على هذه الشركة" — the same shape that got every guide
  // profile filed as a Soft 404. #loadingState is visible from the first byte,
  // so the summary goes there too.
  const desc = String(c.companyDescription || description || '');
  const summary =
    '<div class="container py-4" style="max-width:720px">' +
      `<p style="font-size:1.6rem;font-weight:800;margin-bottom:.5rem">${esc(name)}</p>` +
      `<p style="line-height:1.8">${esc(desc.slice(0, 600))}</p>` +
      (dests.length ? `<p>${esc(dests.slice(0, 6).join('، '))}</p>` : '') +
      `<h2>About this company</h2><p style="line-height:1.9">${companyProfileFacts(c)}</p>` +
      '<h2>Common questions</h2>' +
      companyProfileFAQ(c).map(([q, a]) => `<details class="seo-faq"><summary>${q}</summary><p>${a}</p></details>`).join('') +
      '<p><a href="/search.html?type=company">All tourism companies in Oman</a></p>' +
    '</div>';
  const body = [
    ['loadingState', summary],
    ['cName', esc(name)],
    ['cDescription', esc(c.companyDescription || description)],
    ['cServices', svcs.map(s => `<span class="co-tag">${esc(s)}</span>`).join('')],
    ['cDestinations', dests.map(d => `<span class="co-tag co-dest-tag">${esc(d)}</span>`).join('')],
  ];
  const faqLd = {
    '@context': 'https://schema.org',
    '@type': 'FAQPage',
    mainEntity: companyProfileFAQ(c).map(([q, a]) => ({
      '@type': 'Question', name: q,
      acceptedAnswer: { '@type': 'Answer', text: a },
    })),
  };
  return { title, description, image, url, jsonld: [jsonld, breadcrumb, faqLd], body };
}

// Region + blog-post pages are static HTML that render one shared title/desc for
// every ?id= → Google sees mass duplicate content. Inject per-entity meta from
// the static JSON so each region/post URL is unique.
let _regions = null, _posts = null, _trails = null;
function loadJson(name, key) {
  try { return JSON.parse(fs.readFileSync(path.join(PUBLIC, 'data', name), 'utf8'))[key] || []; }
  catch { return []; }
}
// Site-relative media paths → absolute URLs (structured data and og:image need them).
const abs = u => !u ? '' : /^https?:\/\//i.test(u) ? u : APP_URL + (u.startsWith('/') ? u : '/' + u);


// The quiet governorates stayed thin even after every site name went in:
// Al Wusta reached the crawler as 184 words. These answers come from the
// region's own row in regions.json — the recorded site count, the types
// actually present, and the best_time the file states. Nothing is asserted
// that the data does not say.
function regionFAQ(r, name, landmarks, parts) {
  const qa = [];
  const best = r.best_time_en || '';
  if (best) qa.push([`When is the best time to visit ${esc(name)}?`,
    `${esc(best)} — that is the window recorded for this governorate, when the heat is manageable for walking and driving.`]);
  if (landmarks.length) qa.push([`How many places are there to see in ${esc(name)}?`,
    `${landmarks.length} site${landmarks.length === 1 ? ' is' : 's are'} recorded here${parts.length ? `: ${parts.map(esc).join(', ')}` : ''}.`]);
  const named = landmarks.slice(0, 5)
    .filter(l => l && (l.name_en || l.name_ar))
    .map(l => esc(l.name_en || l.name_ar));
  if (named.length) qa.push([`What should I see first in ${esc(name)}?`,
    `${named.join(', ')} are the best known.`]);
  qa.push([`Do I need a guide in ${esc(name)}?`,
    `You can drive it yourself, but a local guide knows which sites are open, which tracks need a 4x4 and what you are looking at. Guideon lists verified guides who cover ${esc(name)}.`]);
  qa.push([`How do I book a guide for ${esc(name)}?`,
    `Search Guideon for guides covering ${esc(name)}, compare them by language, rating and day rate, request a trip to get a price offer, then book and pay on Guideon.`]);
  return qa;
}

async function regionMeta(id) {
  if (!_regions) _regions = loadJson('regions.json', 'regions');
  const r = _regions.find(x => x.id === id || x.slug === id);
  if (!r) return null;
  const name = r.name_en || r.name_ar || 'Region';
  const title = `Tour Guides in ${name}, Oman | Guideon`;
  const description = String(r.intro_en || r.tagline_en ||
    `Discover ${name} in Oman — find verified local tour guides, top sites and things to do on Guideon.`).slice(0, 200);
  const landmarks = Array.isArray(r.landmarks) ? r.landmarks : [];
  const shot = landmarks.find(l => l && l.image);
  const image = abs(r.hero) || abs(shot && shot.image) || `${APP_URL}/logo.png`;
  const url = `${APP_URL}/region.html?id=${id}`;
  const jsonld = {
    '@context': 'https://schema.org',
    '@type': 'TouristDestination',
    name: `${name}, Oman`,
    alternateName: r.name_ar || undefined,
    description,
    image,
    url,
    containedInPlace: { '@type': 'Country', name: 'Oman' },
    geo: (r.lat && r.lng) ? { '@type': 'GeoCoordinates', latitude: r.lat, longitude: r.lng } : undefined,
    touristType: ['Cultural tourism', 'Adventure tourism', 'Nature tourism'],
    includesAttraction: landmarks.slice(0, 20).map(l => ({
      '@type': 'TouristAttraction',
      name: l.name_en || l.name_ar,
      alternateName: l.name_en && l.name_ar ? l.name_ar : undefined,
      image: abs(l.image) || undefined,
      geo: (l.lat && l.lng) ? { '@type': 'GeoCoordinates', latitude: l.lat, longitude: l.lng } : undefined,
    })),
  };
  const breadcrumb = crumbs([
    { name: 'Guideon', url: APP_URL },
    { name: 'Regions of Oman', url: `${APP_URL}/regions.html` },
    { name, url },
  ]);
  // The region's own words. All 11 region pages reached the crawler with ~32
  // words of chrome and an empty intro, because the page fills these from
  // regions.json in the browser.
  const hls = Array.isArray(r.highlights_en) ? r.highlights_en : [];

  // Five of the eleven regions were still under 900 readable characters after
  // the names went in: the quiet governorates (Al Buraimi, Al Wusta, Adh
  // Dhahirah, North Al Batinah, Musandam) have a one-sentence intro and a
  // shorter list than Muscat. What they do have is a type on every landmark,
  // so the page can say what kind of place a visitor is actually going to —
  // counted, not claimed.
  const TYPE_EN = {
    fort: ["fort", "forts"], castle: ["castle", "castles"],
    heritage: ["heritage site", "heritage sites"], museum: ["museum", "museums"],
    mosque: ["mosque", "mosques"], souq: ["souq", "souqs"],
    // No label may contain "and": the sentence joins the last two parts with
    // "and", and "2 towns and cities and 2 forts" reads like a mistake.
    city: ["town", "towns"], village: ["village", "villages"],
    beach: ["beach", "beaches"], wadi: ["wadi", "wadis"],
    mountain: ["mountain", "mountains"], desert: ["desert area", "desert areas"],
    island: ["island", "islands"], cave: ["cave", "caves"],
    falaj: ["falaj irrigation channel", "falaj irrigation channels"],
    reserve: ["nature reserve", "nature reserves"],
    park: ["park", "parks"], port: ["port", "ports"],
    spring: ["hot or fresh spring", "springs"], tomb: ["tomb", "tombs"],
  };
  const counts = {};
  landmarks.forEach(l => {
    const k = String((l && l.type) || "").toLowerCase();
    if (TYPE_EN[k]) counts[k] = (counts[k] || 0) + 1;
  });
  const parts = Object.keys(counts)
    .sort((a, b) => counts[b] - counts[a])
    .map(k => `${counts[k]} ${TYPE_EN[k][counts[k] === 1 ? 0 : 1]}`);
  const mix = parts.length
    ? `The ${landmarks.length} sites recorded for ${name} include `
      + (parts.length > 1
          ? parts.slice(0, -1).join(", ") + " and " + parts[parts.length - 1]
          : parts[0])
      + ". Every one of them can be visited with a verified local guide booked"
      + ` through Guideon, who will know which are worth the drive in ${r.best_time_en || "the cooler months"}.`
    : "";

  // Both names for every site. The site is bilingual and a visitor reads the
  // Arabic one off a road sign, so it belongs on the page and not only in the
  // JSON-LD alternateName.
  const faqs = regionFAQ(r, name, landmarks, parts);
  const chip = (en, ar) => `<span class="chip">${esc(en)}${ar && ar !== en ? ` · ${esc(ar)}` : ""}</span>`;
  const body = [
    ['rName', esc(name)],
    ['rTag', esc(r.tagline_en || '')],
    ['rIntro', esc(r.intro_en || '')],
    // Highlights, then the region's actual named sites. regions.json already
    // lists them (21 for Muscat alone) and they were going only into the
    // JSON-LD — so the crawler was told about them in a script block while the
    // readable page had none of them. Naming them is what makes these eleven
    // pages differ from one another in words rather than only in a heading;
    // #rCardsSection, where the page's own script puts them, is display:none
    // until that script runs, so it does not count for a crawler that doesn't.
    ['rHighlights',
      hls.map(h => `<span class="chip">${esc(h)}</span>`).join('')
      + landmarks.slice(0, 24)
        .filter(l => l && (l.name_en || l.name_ar))
        .map(l => chip(l.name_en || l.name_ar, l.name_ar || '')).join('')],
    ['hAbout', esc(`About ${name}`)],
    ['rSites', esc(`${landmarks.length || r.sites || 0} sites of interest`)],
    ['rTime', esc(r.best_time_en ? `Best time: ${r.best_time_en}` : '')],
    ['rIntro2', esc(mix)],
    ['rFaq', '<h2>Common questions</h2>' + faqs
      .map(([q, a]) => `<details class="seo-faq"><summary>${q}</summary><p>${a}</p></details>`).join('')],
  ];
  return {
    title, description, image, url, ogType: 'website', body,
    jsonld: [jsonld, breadcrumb, {
      '@context': 'https://schema.org',
      '@type': 'FAQPage',
      mainEntity: faqs.map(([q, a]) => ({
        '@type': 'Question', name: q,
        acceptedAnswer: { '@type': 'Answer', text: a },
      })),
    }],
  };
}
async function blogMeta(id) {
  if (!_posts) _posts = loadJson('blog.json', 'posts');
  const p = _posts.find(x => x.slug === id || x.id === id);
  if (!p) return null;
  const title = `${p.title_en || p.title_ar || 'Article'} | Guideon Blog`;
  const description = String(p.excerpt_en || p.excerpt_ar || '').slice(0, 200);
  const image = abs(p.cover) || `${APP_URL}/logo.png`;
  const url = `${APP_URL}/blog-post.html?id=${id}`;
  const jsonld = {
    '@context': 'https://schema.org',
    '@type': 'BlogPosting',
    headline: String(p.title_en || p.title_ar || '').slice(0, 110),
    alternativeHeadline: p.title_en && p.title_ar ? p.title_ar : undefined,
    description,
    image: [image],
    datePublished: p.date || undefined,
    dateModified: p.date || undefined,
    author: { '@type': 'Organization', name: p.author_en || 'Guideon', url: APP_URL },
    publisher: { '@type': 'Organization', name: 'Guideon', logo: { '@type': 'ImageObject', url: `${APP_URL}/logo.png` } },
    mainEntityOfPage: url,
    inLanguage: ['en', 'ar'],
  };
  const breadcrumb = crumbs([
    { name: 'Guideon', url: APP_URL },
    { name: 'Blog', url: `${APP_URL}/blog.html` },
    { name: p.title_en || p.title_ar || 'Article', url },
  ]);
  // The article itself. Without this the crawler received ~10 words: a cine
  // header placeholder and an empty <article>. body_en is our own authored
  // HTML from blog.json, not user input, so it goes in as markup.
  const body = [
    ['pTitle', esc(p.title_en || p.title_ar || '')],
    ['pMeta', esc([p.author_en, p.date, p.read_minutes && `${p.read_minutes} min read`].filter(Boolean).join(' · '))],
    ['pBody', p.body_en || p.body_ar || ''],
  ];
  return { title, description, image, url, jsonld: [jsonld, breadcrumb], ogType: 'article', body };
}

// Served for an entity page whose id doesn't exist — a REAL 404 (+noindex) so
// Google treats it as not-found instead of a soft 404 (the page still renders a
// friendly "not found" to humans client-side).
function notFoundBlock() {
  return `<title>Not found · غير موجود — Guideon</title>
<meta name="robots" content="noindex,follow">`;
}

const STATIC_PAGES = {
  '/about.html':        { name: 'About' },
  '/regions.html':      { name: 'Regions of Oman', extra: regionsList, body: regionsBody },
  '/blog.html':         { name: 'Blog', extra: blogList, body: blogBody },
  '/trails.html':       { name: 'Hiking Trails', body: trailsBody },
  '/faq.html':          { name: 'FAQ', extra: faqList },
  '/contact.html':      { name: 'Contact' },
  '/how-it-works.html': { name: 'How it works' },
  '/teams.html':        { name: 'Event Teams', asyncBody: teamsBody },
  '/plan-trip.html':    { name: 'Plan a Trip' },
  '/explore.html':      { name: 'Explore Oman', asyncBody: exploreBody },
  '/instant.html':      { name: 'Instant Guide', body: instantBody },
  '/cancellation.html': { name: 'Cancellation Policy' },
  '/terms.html':        { name: 'Terms of Service' },
  '/privacy.html':      { name: 'Privacy Policy' },
  // Reached with ?return= / ?type= variants; one canonical per page.
  '/login.html':        { name: 'Log in' },
  '/register.html':     { name: 'Create an account' },
  '/search.html':       { name: 'Find a Guide', asyncBody: searchBody },
};
// FAQ rich results: built from the questions in the page itself (it used to be
// assembled in the browser, which crawlers may never run).
function faqList(url, html) {
  const strip = t => t.replace(/<[^>]+>/g, '').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/\s+/g, ' ').trim();
  const items = [...html.matchAll(/<div class="faq-q"[^>]*><span[^>]*>([\s\S]*?)<\/span>[\s\S]*?<div class="faq-a">([\s\S]*?)<\/div>/g)]
    .map(m => ({ q: strip(m[1]), a: strip(m[2]) })).filter(x => x.q && x.a);
  return items.length ? { '@context': 'https://schema.org', '@type': 'FAQPage', url,
    mainEntity: items.map(x => ({ '@type': 'Question', name: x.q, acceptedAnswer: { '@type': 'Answer', text: x.a } })) } : null;
}
function regionsList(url) {
  if (!_regions) _regions = loadJson('regions.json', 'regions');
  return {
    '@context': 'https://schema.org', '@type': 'ItemList', name: 'Regions of Oman', url,
    itemListElement: _regions.map((r, i) => ({ '@type': 'ListItem', position: i + 1,
      url: `${APP_URL}/region.html?id=${r.id}`, name: r.name_en })),
  };
}
function blogList(url) {
  if (!_posts) _posts = loadJson('blog.json', 'posts');
  return {
    '@context': 'https://schema.org', '@type': 'Blog', name: 'Guideon Blog', url,
    blogPost: _posts.map(p => ({ '@type': 'BlogPosting', headline: p.title_en,
      url: `${APP_URL}/blog-post.html?id=${p.slug}`, datePublished: p.date })),
  };
}
// ── Server-rendered list bodies ───────────────────────────────────────────
// These three pages built their whole list in the browser, so the HTML a
// crawler receives carried 14–40 words of boilerplate and nothing else.
// Google does not spend a render budget on every page: it judged them on the
// raw HTML and filed them as Soft 404 ("page looks empty"). The content all
// comes from JSON files we already read on the server, so we render it into
// the very container the page's own script fills. The script assigns
// `innerHTML`, which REPLACES this markup the moment it runs — so there is no
// duplication, and the page works identically with JavaScript off.
//
// Each entry returns [containerId, html]; keep the container id in sync with
// the page's script.
function blogBody() {
  if (!_posts) _posts = loadJson('blog.json', 'posts');
  return ['bGrid', _posts.map(p => `<article class="b-card"><a href="/blog-post.html?id=${esc(p.slug)}"><h2>${esc(p.title_en)}</h2><p>${esc(p.excerpt_en)}</p></a></article>`).join('')];
}
function regionsBody() {
  if (!_regions) _regions = loadJson('regions.json', 'regions');
  return ['regionGrid', _regions.map(r => `<article class="r-card"><a href="/region.html?id=${esc(r.id)}"><h2>${esc(r.name_en)} · ${esc(r.name_ar)}</h2><p>${esc(r.tagline_en)}</p><p>${esc(String(r.intro_en || '').slice(0, 300))}</p></a></article>`).join('')];
}
function trailsBody() {
  if (!_trails) _trails = loadJson('trails.json', 'trails');
  return ['tGrid', _trails.map(t => `<article class="t-card"><h2>${esc(t.name_en)} · ${esc(t.name_ar)}</h2><p>${esc(t.region_en)} — ${esc(t.difficulty)}, ${esc(t.distance_km)} km, ~${esc(t.duration_hours)} h</p><p>${esc(t.desc_en)}</p></article>`).join('')];
}

// Put the rendered list inside its container, keeping the container's own
// attributes. A missing or renamed container leaves the page untouched rather
// than corrupting it.
function injectBody(html, pairs) {
  if (!pairs) return html;
  // A single [id, html] pair, or a list of them.
  const list = Array.isArray(pairs[0]) ? pairs : [pairs];
  for (const [id, inner] of list) {
    if (!inner) continue;
    const found = findContainer(html, id);
    if (!found) {
      console.warn(`[seoMeta] container #${id} not found — server-rendered body skipped`);
      continue;
    }
    html = html.slice(0, found.innerStart) + inner + html.slice(found.innerEnd);
  }
  return html;
}

// Find a container by id and return where its CONTENT starts and ends, by
// counting opening and closing tags of the same name.
//
// This used to be one regex with a lazy `[\s\S]*?` body, which stops at the
// FIRST closing tag of that name — not the matching one. #loadingState on the
// guide profiles holds two nested divs:
//
//   <div id="loadingState"> <div class="spinner-border"></div>
//                           <div data-i18n="gp_loading">Loading guide profile…</div> </div>
//
// so the replacement ended at the spinner's </div> and left the "Loading
// guide profile…" div stranded OUTSIDE the container. The page script hides
// #loadingState when the profile arrives, that stray div is no longer inside
// it, and every visitor read "Loading guide profile…" above a fully loaded
// profile — while the crawler read the same skeleton phrase the whole
// server-rendering exercise existed to remove.
//
// [a-z0-9]: the tag name must allow a DIGIT, or `<h1 id="pName">` is read as
// tag "h" and nothing ever matches.
function findContainer(html, id) {
  const open = new RegExp(`<([a-z][a-z0-9]*)[^>]*\\bid="${id}"[^>]*>`, 'i');
  const m = open.exec(html);
  if (!m) return null;
  const tag = m[1].toLowerCase();
  const innerStart = m.index + m[0].length;

  const scan = new RegExp(`</?${tag}\\b[^>]*>`, 'gi');
  scan.lastIndex = innerStart;
  let depth = 1;
  let t;
  while ((t = scan.exec(html))) {
    // A self-closing tag opens nothing: <div/> is not legal HTML but <img ... />
    // shares no name with its own closer, so only the slash position matters.
    if (t[0][1] === '/') {
      if (--depth === 0) return { innerStart, innerEnd: t.index };
    } else if (!/\/>$/.test(t[0])) {
      depth++;
    }
  }
  return null;   // unbalanced markup: leave the page alone
}

// ── DB-backed bodies ──────────────────────────────────────────────────────
// The last four thin pages. Unlike the JSON-backed ones these need the
// database, so they are rendered behind a 5-minute cache and ALWAYS fall back
// to the un-rendered page if the query fails — an SEO improvement must never
// be able to take a page down.
//
// Only explicitly named public fields are rendered. These are user rows: never
// spread one into markup (CLAUDE.md), and every value goes through esc().
function providerCard(u, href) {
  const specs = (Array.isArray(u.specialisations) ? u.specialisations : []).slice(0, 4);
  const dests = (Array.isArray(u.destinations) ? u.destinations : []).slice(0, 4);
  const rating = Number(u.rating) || 0;
  return `<div class="col-12 col-sm-6 col-lg-4"><a href="${href}"><h3>${esc(u.fullName || '')}</h3>`
    + (rating ? `<p>${rating.toFixed(1)} / 5</p>` : '')
    + (specs.length ? `<p>${specs.map(esc).join(' · ')}</p>` : '')
    + (dests.length ? `<p>${dests.map(esc).join(' · ')}</p>` : '')
    + `</a></div>`;
}
async function guidesBody(containerId, limit) {
  const { verifiedProviders } = require('../routes/seoLanding');
  const guides = (await verifiedProviders('guide')).slice(0, limit);
  if (!guides.length) return null;
  return [[containerId, guides.map(g => providerCard(g, `/guide-profile.html?id=${esc(g.id)}`)).join('')]];
}
// Function declarations, not consts: STATIC_PAGES is built above this point
// and a const here would be in its temporal dead zone — the app would throw
// on boot, not on the first request.
function searchBody()  { return guidesBody('guideGrid', 24); }
function exploreBody() { return guidesBody('cardScroll', 24); }

// #eventsGrid ships with "جارٍ التحميل…" inside it. teamsBody used to fill
// only #teamsGrid, so that loading placeholder was still the first thing a
// crawler read on the page — the same skeleton signal we removed from the
// profile pages. No team has registered yet, so /api/teams/events returns an
// empty list; say so in words rather than leaving a spinner that never
// resolves. The page's own script overwrites this the moment it runs.
const EVENTS_EMPTY = ['eventsGrid',
  '<div class="col-12"><p class="text-muted">لا توجد فعاليّات مجدولة بعد.'
  + ' تنشر الفرق مواعيدها هنا فور توثيقها — عروض ثقافية وأيام رياضية وأمسيات'
  + ' موسيقية ورحلات عائلية في مختلف محافظات السلطنة.'
  + ' <a href="/register.html?type=team">سجّل فريقك</a> لتُضيف فعاليّاتك.</p>'
  + '<p class="text-muted">No events are scheduled yet. Teams publish their dates'
  + ' here once they are verified — cultural shows, sports days, music nights and'
  + ' family outings across Oman.'
  + ' <a href="/register.html?type=team">List your team</a> to add yours.</p></div>'];
async function teamsBody() {
  const teams = (await users.findAllWhere({ userType: 'team' }))
    .filter(t => t.isVerified && !t.isSuspended);   // NULL isSuspended = active
  // No team has registered yet. The page is in the sitemap, so an empty
  // container is exactly the Soft 404 we are clearing: it would stay one until
  // the first team signs up. Describe the vertical and invite teams instead —
  // which is what the page is for at this stage anyway. It switches to the
  // real list on its own as soon as a team is verified.
  if (!teams.length) {
    return [['teamsGrid',
      `<section><h2>فرق الفعاليّات في عُمان</h2>`
      + `<p>يعرض Guideon فرقًا عُمانية تُنظّم الفعاليّات والأنشطة — عروضًا ثقافية`
      + ` وأيامًا رياضية وأمسيات موسيقية ورحلات مغامرة وبرامج للأطفال وتجارب طعام`
      + ` وورشًا فنية — في مختلف محافظات السلطنة. يُوثَّق كل فريق قبل ظهوره هنا،`
      + ` وتحجزه كما تحجز مرشدًا: تختار التاريخ، وتتفقان على التفاصيل في المحادثة،`
      + ` وتدفع عبر المنصّة.</p>`
      + `<h3>تدير فريقًا؟ سجّله على Guideon</h3>`
      + `<p>التسجيل مجاني وتُدفع لك عمولة عن كل حجز — بلا اشتراك.`
      + ` <a href="/register.html?type=team">سجّل فريقك</a> أو`
      + ` <a href="/contact.html">تحدّث إلينا أولاً</a>.</p>`
      + `<p>تبحث عن مرشد خاص مرخّص بدلاً من ذلك؟`
      + ` <a href="/search.html">تصفّح المرشدين الموثّقين</a>.</p>`
      + `<h2>Event teams in Oman</h2>`
      + `<p>Guideon lists Omani crews who run events and activities — cultural shows,`
      + ` sports days, music nights, adventure outings, children's programmes, food`
      + ` experiences and arts workshops — across all the governorates of the Sultanate.`
      + ` Each team is verified before it appears here, and you book it the same way you`
      + ` book a guide: pick a date, agree the details in chat, and pay through the`
      + ` platform.</p>`
      + `<h3>Run a team? List it on Guideon</h3>`
      + `<p>Registration is free and you are paid per booking — there is no subscription.`
      + ` <a href="/register.html?type=team">Register your team</a> or`
      + ` <a href="/contact.html">talk to us first</a>.</p>`
      + `<p>Looking for a licensed private guide instead?`
      + ` <a href="/search.html">Browse verified guides</a>.</p></section>`],
      EVENTS_EMPTY];
  }
  return [['teamsGrid', teams.slice(0, 24).map(t =>
    `<div class="col-12 col-sm-6 col-lg-3"><a href="/team-profile.html?id=${esc(t.id)}">`
    + `<h3>${esc(t.teamName || t.fullName || '')}</h3>`
    + (t.teamCategory    ? `<p>${esc(t.teamCategory)}</p>` : '')
    + (t.teamGovernorate ? `<p>${esc(t.teamGovernorate)}</p>` : '')
    + (t.teamDescription ? `<p>${esc(String(t.teamDescription).slice(0, 200))}</p>` : '')
    + `</a></div>`).join('')],
    EVENTS_EMPTY];
}

// The Instant Guide page is a LIVE service: who is available changes by the
// minute and depends on where the visitor is standing. Serving a cached list
// of "available now" guides would be stale the moment it was written, so this
// page gets what it is actually about — an explanation of the service and
// where it runs. The page's own script replaces this with the live list.
function instantBody() {
  const govs = ['Muscat', 'Dhofar', 'Musandam', 'Ad Dakhiliyah', 'Ash Sharqiyah',
                'Al Batinah', 'Ad Dhahirah', 'Al Buraimi', 'Al Wusta'];
  return [['list',
    `<section><h2>Instant Guide — book a licensed local guide for today</h2>`
    + `<p>Instant Guide connects you with a Ministry-licensed Omani tour guide who is`
    + ` available right now and close to you. Share your location, see the guides nearby`
    + ` with their rating and day rate, send a request, and the first to accept meets you`
    + ` — usually within the hour. No advance booking and no itinerary needed.</p>`
    + `<p>Every guide is verified by Guideon before they can appear here: licence checked,`
    + ` identity confirmed, and reviewed by travellers after each trip. You pay through the`
    + ` platform, so the price you see is the price you pay.</p>`
    + `<h3>Where Instant Guide works</h3><p>${govs.map(esc).join(' · ')}</p>`
    + `<p>Availability is live and changes through the day — turn on location to see who`
    + ` is free near you now, or <a href="/search.html">browse all verified guides</a>`
    + ` to book a full day in advance.</p></section>`]];
}

const staticCache = {};
function staticPage(reqPath) {
  if (staticCache[reqPath]) return staticCache[reqPath];
  const def = STATIC_PAGES[reqPath];
  const html = readTemplate(reqPath.slice(1));
  if (!html) return null;
  const pick = re => { const m = html.match(re); return m ? m[1].replace(/&amp;/g, '&').replace(/&#39;/g, "'").replace(/&quot;/g, '"').trim() : ''; };
  const title = pick(/<title>([\s\S]*?)<\/title>/i) || `${def.name} | Guideon`;
  const description = pick(/<meta\s+name="description"\s+content="([^"]*)"/i);
  const url = APP_URL + reqPath;
  const jsonld = [crumbs([{ name: 'Guideon', url: APP_URL }, { name: def.name, url }])];
  if (def.extra) jsonld.push(def.extra(url, html));
  // Keep any structured data the page already has (e.g. the FAQ page's FAQPage).
  let out = inject(html, metaBlock({ title, description, image: `${APP_URL}/media/hero/hero-1.jpg`, url, jsonld, ogType: 'website' }));
  if (def.body) out = injectBody(out, def.body());
  staticCache[reqPath] = out;
  return out;
}

// A static page whose body needs the database. The meta-injected shell is
// cached forever by staticPage(); only the rendered rows expire, every 5
// minutes — the same window seoLanding uses for its provider cache.
//
// If the query fails or is slow, we serve the shell exactly as before. A page
// losing its server-rendered list costs us some SEO; a page returning 500
// costs us the visitor.
const DYN_TTL = 5 * 60 * 1000;
const dynCache = {};
async function dynamicPage(reqPath) {
  const base = staticPage(reqPath);
  const def = STATIC_PAGES[reqPath];
  if (!base || !def || !def.asyncBody) return base;
  const slot = dynCache[reqPath];
  if (slot && Date.now() - slot.at < DYN_TTL) return slot.html;
  try {
    const pairs = await def.asyncBody();
    const html = pairs ? injectBody(base, pairs) : base;
    dynCache[reqPath] = { at: Date.now(), html };
    return html;
  } catch (e) {
    console.warn(`[seoMeta] ${reqPath}: server-rendered body failed (${e.message}) — serving the plain page`);
    return base;
  }
}

const ENTITY_PAGES = {
  '/guide-profile.html':   { tpl: 'guide-profile.html',   meta: guideMeta },
  '/tour-package.html':    { tpl: 'tour-package.html',    meta: tourMeta },
  '/company-profile.html': { tpl: 'company-profile.html', meta: companyMeta },
  '/region.html':          { tpl: 'region.html',          meta: regionMeta },
  '/blog-post.html':       { tpl: 'blog-post.html',       meta: blogMeta },
};

module.exports = async function seoMeta(req, res, next) {
  try {
    if (STATIC_PAGES[req.path] && req.method === 'GET') {
      const out = await dynamicPage(req.path);
      if (!out) return next();
      res.set('Cache-Control', 'no-cache');
      return res.type('html').send(out);
    }
    const page = ENTITY_PAGES[req.path];
    if (!page || !req.query.id) return next();

    const html = readTemplate(page.tpl);
    if (!html) return next();

    const meta = await page.meta(req.query.id);
    if (!meta) {
      // id was provided but no such entity exists → return a REAL 404 + noindex
      // instead of a 200 (which Google flags as a Soft 404).
      const out = inject(html, notFoundBlock());
      res.status(404).set('Cache-Control', 'no-cache, no-store, must-revalidate')
        .type('html').send(out);
      return;
    }

    let out = inject(html, metaBlock(meta));
    // Same reason as the static list pages: the crawler may never run the
    // script that fills these containers, so render what we already have.
    // The page's own script overwrites them on load.
    if (meta.body) out = injectBody(out, meta.body);
    res.set('Cache-Control', 'no-cache, no-store, must-revalidate');
    res.type('html').send(out);
  } catch (e) {
    console.error('[seoMeta]', e.message);
    next(); // on ANY error, never 404 a real page — fall through to static serve (200)
  }
};

module.exports._staticPage = staticPage;
module.exports._regionMeta = regionMeta;
module.exports._blogMeta = blogMeta;
// Exported for the tests. These build the prose and the questions on every
// guide and tour page out of the row's own fields; a silent failure here falls
// back to the un-rendered page, so the thin version would come back without
// anything going red. Calling them in a test is the only check that catches it.
module.exports._guideFacts = guideFacts;
module.exports._guideFAQ = guideFAQ;
module.exports._tourFacts = tourFacts;
module.exports._tourFAQ = tourFAQ;
module.exports._padDescription = padDescription;
module.exports._injectBody = injectBody;

module.exports._companyProfileFacts = companyProfileFacts;
module.exports._companyProfileFAQ = companyProfileFAQ;

module.exports._regionFAQ = regionFAQ;
