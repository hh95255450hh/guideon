import 'package:file_picker/file_picker.dart';
import 'package:flutter/foundation.dart'
    show TargetPlatform, defaultTargetPlatform;
import 'package:flutter/material.dart';
import 'package:url_launcher/url_launcher.dart';
import 'package:webview_flutter/webview_flutter.dart';
import 'package:webview_flutter_android/webview_flutter_android.dart';

import '../services/api.dart';
import '../services/push_service.dart';
import '../theme/app_theme.dart';

/// A full-screen, session-synced WebView used as a bottom-nav tab. The app now
/// mirrors the guideon.om platform: each tab loads the matching web page inside
/// this view, so the app always shows exactly what the website shows (same
/// buttons, same content) with zero duplicate native screens to keep in sync.
///
/// Kept alive inside the shell's IndexedStack so switching tabs doesn't reload.
class WebTab extends StatefulWidget {
  final String url;

  /// Hands the created controller up to the shell so the hardware back button
  /// can drive the active tab's web history.
  final void Function(WebViewController controller)? onReady;

  const WebTab({super.key, required this.url, this.onReady});

  @override
  State<WebTab> createState() => _WebTabState();
}

class _WebTabState extends State<WebTab> with AutomaticKeepAliveClientMixin {
  late final WebViewController _ctrl;
  double _progress = 0;
  bool _loading = true;
  bool _firstLoad = true; // show a full spinner only until the first paint
  bool _error = false; // main-frame load failed (e.g. no internet)

  @override
  bool get wantKeepAlive => true;

  @override
  void initState() {
    super.initState();
    _ctrl = WebViewController()
      ..setJavaScriptMode(JavaScriptMode.unrestricted)
      ..setBackgroundColor(Colors.white) // no black flash before first paint
      ..enableZoom(false) // app-like: no pinch-zoom on the page
      ..setNavigationDelegate(NavigationDelegate(
        onNavigationRequest: _routeNavigation,
        onProgress: (p) => setState(() => _progress = p / 100),
        onPageStarted: (_) => setState(() {
          _loading = true;
          _error = false;
        }),
        onPageFinished: (_) {
          setState(() {
            _loading = false;
            _firstLoad = false;
          });
          _markAsApp();         // stop the site offering to install the app we ARE
          _registerPushToken(); // link this device's FCM token to the logged-in user
        },
        // Show a friendly retry screen instead of Chrome's raw error page
        // (e.g. net::ERR_INTERNET_DISCONNECTED when the device drops offline).
        onWebResourceError: (err) {
          if (err.isForMainFrame ?? true) {
            setState(() {
              _error = true;
              _loading = false;
              _firstLoad = false;
            });
          }
        },
      ));

    // Android: grant camera/mic when asked, and — crucially — wire the file
    // chooser so <input type=file> on guideon.om (profile/tour/review photo
    // uploads) actually opens a picker. Without setOnShowFileSelector the
    // upload buttons do nothing on Android.
    if (defaultTargetPlatform == TargetPlatform.android) {
      final android = _ctrl.platform as AndroidWebViewController;
      android.setOnPlatformPermissionRequest((r) => r.grant());
      android.setOnShowFileSelector(_pickFiles);
    }

    widget.onReady?.call(_ctrl);
    _syncCookiesThenLoad();
  }

  // Copy the native session cookie into the WebView so a user who is logged in
  // natively opens the page authenticated (the WebView keeps its own jar).
  Future<void> _syncCookiesThenLoad() async {
    try {
      final cm = WebViewCookieManager();
      for (final c in await Api.instance.sessionCookies()) {
        await cm.setCookie(WebViewCookie(
          name: c.name,
          value: c.value,
          domain: 'guideon.om',
          path: (c.path == null || c.path!.isEmpty) ? '/' : c.path!,
        ));
      }
    } catch (_) {/* not logged in / no cookies — load anyway */}
    if (mounted) _ctrl.loadRequest(Uri.parse(widget.url));
  }

  @override
  Widget build(BuildContext context) {
    super.build(context);
    return Column(
      children: [
        if (_loading)
          LinearProgressIndicator(
            value: _progress == 0 ? null : _progress,
            color: GdColors.teal,
            backgroundColor: const Color(0xFFE6F2EF),
            minHeight: 2.5,
          ),
        Expanded(
          child: Stack(
            children: [
              WebViewWidget(controller: _ctrl),
              // A clean branded spinner covers the blank page only on the very
              // first load, so the tab never shows an empty white void.
              if (_firstLoad && !_error)
                const ColoredBox(
                  color: Colors.white,
                  child: Center(
                    child: CircularProgressIndicator(color: GdColors.teal),
                  ),
                ),
              if (_error) _offline(),
            ],
          ),
        ),
      ],
    );
  }

  /// Decides whether a tap stays in the WebView or leaves for another app.
  ///
  /// Android WebView can only load http/https. Every other scheme — tel:,
  /// mailto:, whatsapp:, sms:, geo:, intent: — ends at a raw
  /// ERR_UNKNOWN_URL_SCHEME page. The site's footer carries a phone, an email
  /// and a WhatsApp link on *every* page (they come from common-widgets.js),
  /// so without this every contact button in the whole app was a dead end.
  ///
  /// https stays inside deliberately: the Paymob checkout redirects on to the
  /// bank's 3-D Secure page, whose host cannot be known in advance, and handing
  /// that to an external browser would drop the session mid-payment. The one
  /// exception is WhatsApp's own https links, which belong in the app the user
  /// already has installed rather than in its web client.
  Future<NavigationDecision> _routeNavigation(NavigationRequest req) async {
    final uri = Uri.tryParse(req.url);
    if (uri == null) return NavigationDecision.navigate;

    final isWeb = uri.scheme == 'http' || uri.scheme == 'https';
    final isWhatsAppWeb =
        isWeb && (uri.host == 'wa.me' || uri.host.endsWith('whatsapp.com'));

    if (isWeb && !isWhatsAppWeb) return NavigationDecision.navigate;

    try {
      await launchUrl(uri, mode: LaunchMode.externalApplication);
    } catch (_) {
      // No dialler, no mail client, WhatsApp not installed: do nothing rather
      // than show the browser's error page.
    }
    return NavigationDecision.prevent;
  }

  // Opens the system file picker for a web <input type=file> and returns the
  // chosen file URIs to the WebView. Image inputs get the image picker; others
  // get any file. Uses the Storage Access Framework — no media permission.
  Future<List<String>> _pickFiles(FileSelectorParams params) async {
    final wantsImage = params.acceptTypes.isEmpty ||
        params.acceptTypes.any((t) => t.contains('image'));
    try {
      final res = await FilePicker.platform.pickFiles(
        type: wantsImage ? FileType.image : FileType.any,
        allowMultiple: params.mode == FileSelectorMode.openMultiple,
      );
      if (res == null) return const <String>[];
      return res.paths
          .whereType<String>()
          .map((p) => Uri.file(p).toString())
          .toList();
    } catch (_) {
      return const <String>[];
    }
  }

  // Register the device's FCM token through the WebView's own authenticated
  // session (which holds the express-session cookie after a web login). On a
  // logged-out page /auth/fcm-token just 401s and is ignored — harmless.
  // Tell the page it is running inside the app. The site's install banner
  // checks this first; without it the only signal is the `wv` token in the
  // WebView's user agent, which works today but is a heuristic, not a fact.
  void _markAsApp() {
    _ctrl.runJavaScript('window.GUIDEON_APP = true;');
  }

  void _registerPushToken() {
    final t = PushService.instance.token;
    if (t == null || t.isEmpty) return;
    final safe = t.replaceAll("'", "");
    _ctrl.runJavaScript(
      "fetch('/api/auth/fcm-token',{method:'POST',"
      "headers:{'Content-Type':'application/json'},credentials:'include',"
      "body:JSON.stringify({token:'$safe'})}).catch(function(){});",
    );
  }

  Widget _offline() => ColoredBox(
        color: Colors.white,
        child: Center(
          child: Padding(
            padding: const EdgeInsets.all(32),
            child: Column(
              mainAxisSize: MainAxisSize.min,
              children: [
                Container(
                  width: 84,
                  height: 84,
                  decoration: const BoxDecoration(
                    color: Color(0xFFEAF6F3),
                    shape: BoxShape.circle,
                  ),
                  child: const Icon(Icons.wifi_off_rounded,
                      size: 40, color: GdColors.teal),
                ),
                const SizedBox(height: 18),
                const Text('لا يوجد اتصال بالإنترنت',
                    textAlign: TextAlign.center,
                    style: TextStyle(
                        fontSize: 17,
                        fontWeight: FontWeight.w800,
                        color: GdColors.navy)),
                const SizedBox(height: 8),
                const Text('تأكّد من الواي‑فاي أو بيانات الجوّال ثم أعد المحاولة.',
                    textAlign: TextAlign.center,
                    style: TextStyle(color: GdColors.muted, height: 1.5)),
                const SizedBox(height: 20),
                ElevatedButton.icon(
                  onPressed: () {
                    setState(() {
                      _error = false;
                      _loading = true;
                    });
                    _ctrl.reload();
                  },
                  icon: const Icon(Icons.refresh),
                  label: const Text('إعادة المحاولة'),
                  style:
                      ElevatedButton.styleFrom(minimumSize: const Size(200, 48)),
                ),
              ],
            ),
          ),
        ),
      );
}
