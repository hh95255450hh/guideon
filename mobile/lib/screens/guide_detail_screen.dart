import 'package:flutter/material.dart';
import 'package:cached_network_image/cached_network_image.dart';
import 'package:provider/provider.dart';

import '../models/guide.dart';
import '../models/tour_package.dart';
import '../services/auth_service.dart';
import '../services/crash_reporter.dart';
import '../services/guide_service.dart';
import '../services/package_service.dart';
import '../theme/app_theme.dart';
import '../widgets/web_sheet.dart';
import 'login_screen.dart';

class GuideDetailScreen extends StatefulWidget {
  final Guide guide;
  const GuideDetailScreen({super.key, required this.guide});

  @override
  State<GuideDetailScreen> createState() => _GuideDetailScreenState();
}

class _GuideDetailScreenState extends State<GuideDetailScreen> {
  late Guide _guide;                       // starts as the summary, upgraded to full
  List<TourPackage> _packages = [];
  List<Map<String, dynamic>> _reviews = [];
  bool _loading = true;

  @override
  void initState() {
    super.initState();
    _guide = widget.guide;
    _load();
  }

  Future<void> _load() async {
    // Load the full profile and the tours INDEPENDENTLY. They used to share one
    // Future.wait, so a hiccup in EITHER call wiped out BOTH — the tourist saw a
    // bare summary with no bio/gallery/assets AND no tours. Now each failure is
    // isolated: tours still render if the profile call fails, and vice versa.
    await Future.wait([_loadProfile(), _loadPackages()]);
    if (mounted) setState(() => _loading = false);
  }

  Future<void> _loadProfile() async {
    try {
      final prof = await GuideService.profile(_guide.id,
          isCompany: _guide.userType == 'company');
      if (!mounted) return;
      setState(() {
        if (prof.guide != null) _guide = prof.guide!;
        _reviews = prof.reviews;
      });
    } catch (e, s) {
      CrashReporter.report('GuideDetail.profile(${_guide.id}): $e', s);
    }
  }

  Future<void> _loadPackages() async {
    try {
      final pkgs = await PackageService.byProvider(_guide.id);
      if (!mounted) return;
      setState(() => _packages = pkgs);
    } catch (e, s) {
      CrashReporter.report('GuideDetail.packages(${_guide.id}): $e', s);
    }
  }

  @override
  Widget build(BuildContext context) {
    final g = _guide;
    return Scaffold(
      appBar: AppBar(title: Text(g.fullName)),
      body: ListView(
        // Edge-to-edge: nothing sits between the list and the gesture bar.
        padding: EdgeInsets.fromLTRB(
            16, 16, 16, 16 + MediaQuery.of(context).padding.bottom),
        children: [
          Center(
            child: ClipRRect(
              borderRadius: BorderRadius.circular(60),
              child: (g.photo != null && g.photo!.isNotEmpty)
                  ? CachedNetworkImage(
                      imageUrl: g.photo!,
                      width: 120,
                      height: 120,
                      fit: BoxFit.cover,
                      memCacheWidth: 240,
                      errorWidget: (_, __, ___) => _ph(),
                    )
                  : _ph(),
            ),
          ),
          const SizedBox(height: 12),
          Row(
            mainAxisAlignment: MainAxisAlignment.center,
            children: [
              Flexible(
                child: Text(g.fullName,
                    textAlign: TextAlign.center,
                    style: const TextStyle(
                        fontSize: 20, fontWeight: FontWeight.w800)),
              ),
              if (g.isVerified) ...[
                const SizedBox(width: 6),
                const Icon(Icons.verified, color: GdColors.teal, size: 20),
              ],
            ],
          ),
          const SizedBox(height: 6),
          Center(
            child: Text(
              g.rating > 0
                  ? '⭐ ${g.rating.toStringAsFixed(1)} · ${g.totalReviews} تقييم'
                  : 'مرشد جديد',
              style: const TextStyle(color: GdColors.muted),
            ),
          ),
          const SizedBox(height: 20),
          if (g.bio.isNotEmpty) ...[
            const _SectionTitle('نبذة'),
            Text(g.bio, style: const TextStyle(height: 1.6)),
            const SizedBox(height: 16),
          ],
          if (g.languages.isNotEmpty) _chips('اللغات', g.languages),
          if (g.specialisations.isNotEmpty) _chips('التخصّصات', g.specialisations),
          if (g.destinations.isNotEmpty) _chips('الوجهات', g.destinations),

          // ── Intro video ────────────────────────────────────────────────────
          if ((g.videoFileUrl != null && g.videoFileUrl!.isNotEmpty) ||
              (g.videoUrl != null && g.videoUrl!.isNotEmpty))
            _videoSection(g),

          // ── Photo gallery ──────────────────────────────────────────────────
          if (g.galleryPhotos.isNotEmpty) _gallerySection(g.galleryPhotos),

          // ── What the guide provides (assets: car, boat, equipment…) ─────────
          if (g.assets.isNotEmpty) _assetsSection(g.assets),

          // ── Tours / packages ──────────────────────────────────────────────
          if (_loading)
            const Padding(
              padding: EdgeInsets.symmetric(vertical: 24),
              child: Center(child: CircularProgressIndicator(color: GdColors.teal)),
            )
          else ...[
            // Always render the tours section with an explicit state — never a
            // bare title with nothing under it. If the provider has no ready
            // tours, say so and point to a custom request.
            const SizedBox(height: 8),
            const _SectionTitle('الرحلات المتاحة'),
            if (_packages.isEmpty)
              const Padding(
                padding: EdgeInsets.symmetric(vertical: 14),
                child: Text(
                  'لا توجد رحلات جاهزة حالياً — يمكنك طلب رحلة مخصّصة عبر «احجز الآن».',
                  style: TextStyle(color: GdColors.muted, height: 1.5),
                ),
              )
            else
              ..._packages.map(_packageCard),
            const SizedBox(height: 8),
          ],

          // ── Reviews ────────────────────────────────────────────────────────
          if (!_loading && _reviews.isNotEmpty) ...[
            const SizedBox(height: 8),
            _SectionTitle('التقييمات (${_reviews.length})'),
            ..._reviews.take(10).map(_reviewCard),
            const SizedBox(height: 8),
          ],

          const SizedBox(height: 16),
          if (g.pricePerDay > 0)
            Center(
              child: Text('${g.pricePerDay} ر.ع / يوم',
                  style: const TextStyle(
                      fontSize: 18,
                      fontWeight: FontWeight.w800,
                      color: GdColors.teal)),
            ),
          const SizedBox(height: 12),
          ElevatedButton.icon(
            onPressed: () => _book(g),
            icon: const Icon(Icons.event_available),
            label: const Text('احجز الآن'),
          ),
          const SizedBox(height: 24),
        ],
      ),
    );
  }

  // ── Package (tour) card → opens the full tour page in the in-app WebView ──
  Widget _packageCard(TourPackage p) {
    return InkWell(
      onTap: () => _openWeb(
          'https://guideon.om/tour-package.html?id=${p.id}', p.title),
      child: Container(
        margin: const EdgeInsets.only(bottom: 12),
        decoration: BoxDecoration(
          color: Colors.white,
          borderRadius: BorderRadius.circular(14),
          border: Border.all(color: const Color(0xFFD6EFE9)),
        ),
        child: Row(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            ClipRRect(
              borderRadius: const BorderRadius.horizontal(right: Radius.circular(14)),
              child: (p.coverImage != null && p.coverImage!.isNotEmpty)
                  ? CachedNetworkImage(
                      imageUrl: p.coverImage!, width: 96, height: 96, fit: BoxFit.cover,
                      memCacheWidth: 192,
                      errorWidget: (_, __, ___) => _pkgPh())
                  : _pkgPh(),
            ),
            Expanded(
              child: Padding(
                padding: const EdgeInsets.all(10),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  mainAxisAlignment: MainAxisAlignment.center,
                  children: [
                    Text(p.title,
                        maxLines: 2, overflow: TextOverflow.ellipsis,
                        style: const TextStyle(fontWeight: FontWeight.w700, fontSize: 14)),
                    const SizedBox(height: 4),
                    Text('📍 ${p.destination} · ${p.durationLabel}',
                        style: const TextStyle(color: GdColors.muted, fontSize: 12)),
                    const SizedBox(height: 4),
                    Text(
                        p.priceAdult > 0 ? '${p.priceAdult.toStringAsFixed(0)} ر.ع' : 'بالاتفاق',
                        style: const TextStyle(
                            color: GdColors.teal, fontWeight: FontWeight.w800, fontSize: 14)),
                  ],
                ),
              ),
            ),
            const Padding(
              padding: EdgeInsets.only(left: 8),
              child: Icon(Icons.chevron_left, color: GdColors.muted),
            ),
          ],
        ),
      ),
    );
  }

  Widget _reviewCard(Map<String, dynamic> r) {
    final name = (r['touristName'] ?? 'سائح').toString();
    final rating = (r['rating'] is num) ? (r['rating'] as num).toInt() : 0;
    final comment = (r['comment'] ?? '').toString();
    final reply = (r['guideReply'] ?? '').toString();
    return Container(
      margin: const EdgeInsets.only(bottom: 10),
      padding: const EdgeInsets.all(12),
      decoration: BoxDecoration(
        color: const Color(0xFFF8FBFA),
        borderRadius: BorderRadius.circular(12),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              Expanded(
                child: Text(name,
                    style: const TextStyle(fontWeight: FontWeight.w700, fontSize: 13)),
              ),
              Text('⭐' * rating.clamp(0, 5).toInt(),
                  style: const TextStyle(fontSize: 12)),
            ],
          ),
          if (comment.isNotEmpty) ...[
            const SizedBox(height: 4),
            Text(comment, style: const TextStyle(height: 1.5, fontSize: 13)),
          ],
          if (reply.isNotEmpty) ...[
            const SizedBox(height: 8),
            Container(
              padding: const EdgeInsets.all(8),
              decoration: BoxDecoration(
                color: const Color(0xFFEFF7F5),
                borderRadius: BorderRadius.circular(8),
                border: const Border(right: BorderSide(color: GdColors.teal, width: 3)),
              ),
              child: Text('↩️ ردّ المرشد: $reply',
                  style: const TextStyle(fontSize: 12.5, color: GdColors.navy)),
            ),
          ],
        ],
      ),
    );
  }

  // Booking requires an authenticated session (the WebView reuses the native
  // cookie via cookie-sync). If the user is logged out, send them to the native
  // login first so checkout doesn't open as a broken/guest session.
  Future<void> _book(Guide g) async {
    final auth = context.read<AuthService>();
    if (!auth.isLoggedIn) {
      await Navigator.of(context).push(
        MaterialPageRoute(builder: (_) => const LoginScreen()),
      );
      // Re-check after the login screen closes; only proceed if now logged in.
      if (!mounted || !context.read<AuthService>().isLoggedIn) return;
    }
    openInAppWeb(context, 'https://guideon.om/guide-profile.html?id=${g.id}',
        'احجز مع ${g.fullName}');
  }

  // Open a guideon.om page (booking / tour) inside the in-app WebView.
  void _openWeb(String url, String title) => openInAppWeb(context, url, title);

  Widget _ph() => Container(
        width: 120,
        height: 120,
        color: const Color(0xFFE2F0EE),
        child: const Icon(Icons.person, size: 56, color: GdColors.teal),
      );

  Widget _pkgPh() => Container(
        width: 96,
        height: 96,
        color: const Color(0xFFE2F0EE),
        child: const Icon(Icons.landscape, size: 34, color: GdColors.teal),
      );

  Widget _chips(String title, List<String> items) => Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          _SectionTitle(title),
          Wrap(
            spacing: 8,
            runSpacing: 8,
            children: items
                .map((e) => Chip(
                      label: Text(e, style: const TextStyle(fontSize: 12.5)),
                      backgroundColor: const Color(0xFFF0FAF8),
                      side: const BorderSide(color: Color(0xFFD6EFE9)),
                    ))
                .toList(),
          ),
          const SizedBox(height: 16),
        ],
      );

  // ── Intro video: tap to play inside the in-app WebView ────────────────────
  Widget _videoSection(Guide g) {
    final raw = (g.videoFileUrl != null && g.videoFileUrl!.isNotEmpty)
        ? g.videoFileUrl!
        : g.videoUrl!;
    final url = raw.startsWith('http') ? raw : 'https://guideon.om/$raw';
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        const _SectionTitle('فيديو تعريفي'),
        InkWell(
          onTap: () => _openWeb(url, 'فيديو ${g.fullName}'),
          child: Container(
            height: 170,
            decoration: BoxDecoration(
              gradient: const LinearGradient(
                colors: [GdColors.navy, GdColors.tealDark],
                begin: Alignment.topLeft,
                end: Alignment.bottomRight,
              ),
              borderRadius: BorderRadius.circular(14),
            ),
            child: const Center(
              child: Icon(Icons.play_circle_fill, color: Colors.white, size: 60),
            ),
          ),
        ),
        const SizedBox(height: 16),
      ],
    );
  }

  // ── Horizontally-scrolling photo gallery ──────────────────────────────────
  Widget _gallerySection(List<String> photos) {
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        const _SectionTitle('معرض الصور'),
        SizedBox(
          height: 150,
          child: ListView.separated(
            scrollDirection: Axis.horizontal,
            itemCount: photos.length,
            separatorBuilder: (_, __) => const SizedBox(width: 10),
            itemBuilder: (_, i) => InkWell(
              onTap: () => _openWeb(photos[i], 'صورة'),
              child: ClipRRect(
                borderRadius: BorderRadius.circular(12),
                child: CachedNetworkImage(
                  imageUrl: photos[i],
                  width: 200,
                  height: 150,
                  fit: BoxFit.cover,
                  memCacheWidth: 400,
                  errorWidget: (_, __, ___) => Container(
                    width: 200,
                    height: 150,
                    color: const Color(0xFFE2F0EE),
                    child: const Icon(Icons.image, color: GdColors.teal),
                  ),
                ),
              ),
            ),
          ),
        ),
        const SizedBox(height: 16),
      ],
    );
  }

  // ── Assets the guide showcases (car, boat, gear…) ─────────────────────────
  Widget _assetsSection(List<GuideAsset> assets) {
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        const _SectionTitle('ما يوفّره المرشد'),
        ...assets.map((a) => Container(
              margin: const EdgeInsets.only(bottom: 12),
              decoration: BoxDecoration(
                color: Colors.white,
                borderRadius: BorderRadius.circular(14),
                border: Border.all(color: const Color(0xFFD6EFE9)),
              ),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  if (a.photos.isNotEmpty)
                    ClipRRect(
                      borderRadius:
                          const BorderRadius.vertical(top: Radius.circular(14)),
                      child: CachedNetworkImage(
                        imageUrl: a.photos.first,
                        height: 170,
                        width: double.infinity,
                        fit: BoxFit.cover,
                        memCacheWidth: 720,
                        errorWidget: (_, __, ___) => Container(
                          height: 170,
                          color: const Color(0xFFE2F0EE),
                          child: const Icon(Icons.directions_car,
                              color: GdColors.teal, size: 40),
                        ),
                      ),
                    ),
                  Padding(
                    padding: const EdgeInsets.all(12),
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Text(a.title,
                            style: const TextStyle(
                                fontWeight: FontWeight.w800, fontSize: 15)),
                        if (a.description.isNotEmpty) ...[
                          const SizedBox(height: 6),
                          Text(a.description,
                              style: const TextStyle(
                                  height: 1.5,
                                  fontSize: 13,
                                  color: GdColors.muted)),
                        ],
                      ],
                    ),
                  ),
                ],
              ),
            )),
        const SizedBox(height: 8),
      ],
    );
  }
}

class _SectionTitle extends StatelessWidget {
  final String text;
  const _SectionTitle(this.text);
  @override
  Widget build(BuildContext context) => Padding(
        padding: const EdgeInsets.only(bottom: 8),
        child: Text(text,
            style:
                const TextStyle(fontWeight: FontWeight.w800, fontSize: 15)),
      );
}

