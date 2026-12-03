# GUIDEON — Project Guide for Claude Code

> This file is auto-loaded every session. It gives you (Claude) instant,
> full context on the project so you don't have to re-derive it. Keep it
> updated when architecture or conventions change.

## What this is

**Guideon** (guideon.om) is Oman's tour-guide marketplace: tourists discover,
book, message, and pay licensed local **guides** and registered tourism
**companies** across the Sultanate. Commission-per-booking model (no
subscriptions). Operated by **Vision for Digital Thought** (D-U-N-S 850403864),
a registered Omani sole proprietorship in Seeb, Muscat.

User-facing roles: **tourist**, **guide**, **company**, **admin/staff**.

## Communication

The owner (Haitham) communicates in **Arabic** and wants **direct action** —
implement fully when asked, don't just advise. Reply in Arabic. User-facing
strings in the product are bilingual **Arabic + English**.

## Stack

- **Backend:** Node.js + Express (`src/app.js` is the entry). Session auth
  (express-session), helmet, compression, express-rate-limit, CSRF via Origin
  check, Pino logging, Sentry (optional).
- **DB/Storage:** **Supabase** (Postgres + Storage). The app uses the
  **service-role key** as its DB client (`src/config/supabase.js`), so it
  **bypasses RLS** — all RLS policies are `USING(true)` and **authorization
  is enforced entirely in application code**. A missed ownership check = full
  data exposure. Be careful in any new endpoint.
- **Frontend:** vanilla JS + Bootstrap 5 + custom CSS in `public/`. No build
  step, no framework. Pages are plain `.html` files; shared logic in
  `public/js/*.js`. Charts use ApexCharts via CDN.
- **Payments:** Two Oman gateways behind a `PAYMENT_PROVIDER` env switch
  (`paymob` | `thawani`, see `src/controllers/paymentController.js`).
  **Paymob is the active LIVE provider** (Unified Checkout / Intention API +
  HMAC callback, `src/config/paymob.js`); Thawani (`src/config/thawani.js`,
  amounts in *baisa* = OMR×1000) is the fallback. `PAYMENTS_ENABLED` gates the
  whole Pay-Now flow. Do **not** reintroduce Stripe (it is NOT in package.json).
  AI uses the **Claude API** (`@anthropic-ai/sdk`): tiers in `src/services/ai.js` — Opus 5.5
  (trip plan), Sonnet 5.5 (bios/match), Haiku 5.5 (search/summaries); short searches resolve
  locally for free (`src/services/localSearch.js`);
  `openai` lingers in package.json but is not the active AI provider.
- **Hosting:** **LightNode Dubai VPS** (`130.94.45.155`, ssh key `~/.ssh/guideon_rsa`) since
  2026-10-18; the old Oman Data Park VPS (`185.64.25.111`) is kept only as rollback. Docker
  Compose stack (`guideon-app` + `guideon-nginx`). Deploy: push to `main` — the webhook runs
  `/opt/deploy.sh`, which runs the test suite first and refuses to deploy on failure.
  **Railway was deleted** — never reference it. Env vars live in
  `/opt/guideon/deploy/.env`; rotate secrets via `/opt/rotate-secret.sh VAR`.
  Self-hosted Supabase runs on the same server (Kong on port 8000).
  nginx routes `/rest|storage|auth|realtime|functions/v1/` → Kong at `172.17.0.1:8000`;
  all other traffic → `guideon-app:3000`. After every `--build`, run
  `docker restart guideon-nginx` (git pull creates new inodes that need remount).
- **i18n:** `public/js/i18n.js` is a ~6KB lazy loader; per-language packs live
  in `public/i18n/<code>.json` (10 languages). Bump `PACK_VERSION` in i18n.js
  **and** the `i18n.js?vNN` query in all HTML when pack content changes (packs
  are served immutable-cached).

## Run / test / deploy

```bash
node src/app.js          # run locally on PORT (needs SUPABASE_* env to hit DB)
npm test                 # node --test test/*.test.js  (no DB needed; ~190 tests)
git add -A && git commit && git push   # auto-deploys via the webhook
```

- Local `npm test` has **no database** — it can't catch data-shape bugs.
  Anything that changes a DB query path **must be verified against live
  production data** (curl https://guideon.om/...). See the findPage pitfall.
- Commit messages end with the Co-Authored-By trailer. Branch off `main` only
  if asked; the owner typically wants direct pushes to `main`.

## Conventions & hard-won gotchas

- **Never put a literal `{}` in a `sed` replacement run via `find … -exec sed …
  {} \;`** — `find` substitutes its `{}` placeholder (the filename) into the
  WHOLE command, including your replacement text, corrupting code (it once
  turned `catch(e){}` into `catch(e)<filepath>` in every page's `<head>`).
  Use a Node script to edit many files, or a `for` loop, instead.
- **i18n pages: when you change `public/i18n/*.json`, bump `PACK_VERSION` in
  `i18n.js` AND the `i18n.js?vNN` query in every HTML** (packs are immutable-
  cached). Same for any `?vNN` asset (polish.css/js, common-widgets.js).
- **`common-widgets.js` is loaded on most pages and injects the global polish
  layer (`polish.css`/`polish.js`) + unified nav + widgets.** Bump its `?vNN`
  when you change it.
- **`SupabaseDB.findPage()` works. The old "it returns 0 rows on production"
  rule was a misdiagnosis** — re-tested against the live database 2026-12-03:
  `.order()` + `count:'exact'` + `.range()` all push down correctly
  (`users` eq+isVerified → 24 rows of 44, 71 ms). The ONE way it failed was a
  column name that does not exist: PostgREST errored, the catch swallowed it,
  and the caller got `{ rows: [], total: 0 }` — indistinguishable from "no
  matches". That silent empty page is what looked like a broken pushdown.
  It now **throws** instead, so a bad column fails loudly.
  Existing `findAllWhere` + JS paging is fine at this scale and need not be
  rewritten; just don't avoid `findPage` out of fear when a list grows.
- **`readAll()` (bare `select *` on a whole table) can TIME OUT over the
  self-hosted DB link and return `[]`** — `statsController.js` documents this
  for the wide `users` table and works around it. Prefer `findAllWhere(eq)`
  scoped to a subset over `readAll()` on large tables; admin aggregates that
  still call `readAll()` will silently show zeros as the table grows. Proper
  keyset pagination is the real long-term fix (needs live-DB diagnosis of the
  `findPage` `.order` column).
- **`isSuspended: false` in an eq filter excludes NULL rows** — guides without
  the column set vanish. Prefer JS filtering for boolean "not suspended".
- **Authorization is app-only** (service-role bypasses RLS). Every mutating
  endpoint must check `req.session.userId` ownership. Profile updates use
  explicit field **whitelists** — never spread `req.body` (prevents userType/
  isVerified/rating self-escalation). Keep it that way.
- **Message `attachmentUrl` must be https or site-relative** — it's rendered in
  `<a href>`; a `javascript:`/`data:` scheme is stored XSS. Validated in
  `messagesController.send` + `gdSafeUrl` on the client.
- **Uploads:** stored filenames are UUIDs; content-type is derived from an
  extension allow-list (`storageService.uploadBuffer`), never the client
  mimetype (blocks HTML/JS/SVG from serving as markup).
- **User-facing errors must be friendly + bilingual.** Log technical detail
  (column errors, "run migration NN") to the server; never show it to users.
- **XSS:** use `window.gdEsc()` for any user content in innerHTML and
  `window.gdSafeUrl()` for URLs (both in `public/js/common-widgets.js`).
- **Resilient writes:** several controllers insert/update then drop unknown
  columns and retry, so a not-yet-run migration on one field doesn't break the
  whole save. Follow that pattern for new optional columns.
- **New DB tables/columns need a numbered migration** in
  `database/migrations/NNN_*.sql` that the **owner runs manually in the
  Supabase SQL editor** (Claude can't touch the live DB). Tell them clearly.

## Key directories

- `src/controllers/` — one per domain (auth, booking, guide, messages,
  payment, admin, package, review, trip, wishlist, notifications, …).
- `src/services/` — bookingService, emailService (Resend, bilingual templates),
  storageService (Sharp WebP compression), seoLanding (programmatic SEO),
  thawani, platformContext, auditService.
- `src/routes/` — express routers; `seo.js` builds sitemap.xml,
  `seoLanding.js` serves `/tour-guides/:place` + `/tours/:category`.
- `src/middleware/` — auth (requireLogin/requireGuide/requireAdmin/permissions),
  csrf, rateLimit, seoMeta (server-rendered OG tags for shared links).
- `src/config/permissions.js` — admin/staff RBAC (ROLES + PERMISSIONS).
- `public/` — all frontend pages + assets. Dashboards: tourist/guide/company/
  admin. `public/js/gd-messages.js` is the shared chat engine for all 3
  dashboards. `public/admin-revenue.html` is the finance dashboard.
- `database/migrations/` — 56 numbered SQL files (001–056), applied MANUALLY —
  either in the Supabase SQL editor, or directly on the ODP box via
  `docker exec supabase-db psql -U postgres -d postgres -f file.sql` (Claude
  has done this before; safe for additive `IF NOT EXISTS` migrations). **As of
  056, there IS an applied-migrations tracking table**: `schema_migrations`
  (version, filename, applied_at, applied_by) — query it to see what's really
  live: `SELECT version, filename FROM schema_migrations ORDER BY version;`.
  Every migration from 057 onward must end with an INSERT into this table (see
  the template at the bottom of `056_migration_tracking.sql`) — **do not add a
  new migration without that final INSERT**, or the tracking table drifts from
  reality again. `ALL_MIGRATIONS.sql` is regenerated (concatenation of every
  file, 001–056) but is reference-only — `schema_migrations` is the source of
  truth for what's actually applied. `_backfill_applied.sql` documents the
  2026-09-27 audit that built this table's initial history (found and fixed a
  real gap: 006_admin_features.sql had never been applied — admin_audit_log
  and bookings cancellation columns were missing, silently breaking the
  admin audit trail). `npm run migrate` / `scripts/migrate.js` is broken/dead
  (points at a non-existent `database/schema.sql`); don't use it.
- `android/` — Bubblewrap TWA config + build guide for the Play Store app.
- `Guideon_Info.md` — owner-facing changelog/credentials doc; **update it and
  push after every significant change** (owner preference).

## Current status (as of 2026-07-02)

Live and working on ODP VPS. Recent work:
- **Migration**: moved from Railway+cloud Supabase → ODP VPS + self-hosted Supabase.
- **Payments**: Paymob (Oman) LIVE via `PAYMENT_PROVIDER=paymob`; Thawani fallback.
- **Mobile app**: Flutter (Provider, Dio+CookieJar). Explore map is now native
  `flutter_map` (OpenStreetMap); other flows use WebView. Push via FCM V1
  (`firebase-admin` modular API) + VAPID web push. Built via Codemagic CI.
- **FCM**: `FIREBASE_SERVICE_ACCOUNT` (base64 JSON) in `.env` activates mobile push.
- **WhatsApp**: `WHATSAPP_ENABLED=true` + test number wired; real Omani number
  (+968 7419 7197) verification blocked on Meta rate-limit / Business review.
- **Map (web)**: `explore.html` uses Leaflet self-hosted at `/vendor/leaflet/`
  (no CDN); icon creation deferred until the lib loads.
- **Security audit (2026-07-02)**: fixed stored-XSS in review/asset rendering,
  review photo-URL validation, shared-wishlist contact leak, and the
  `isSuspended:false` NULL-trap in all public listing paths.
- Tests: ~190 passing (`test/*.test.js`). Rules from the 2026-10-19 security audit: never
  trust a price, amount or file URL from the request (derive it from the DB); user strings in
  admin onclick arguments go through `jattr()`, in HTML through `esc()`.

Open follow-ups: AI Trip Planner, WhatsApp Omani number verification,
escrow payments, iOS push setup. Architectural: real RLS, Redis for SSE/cache.
