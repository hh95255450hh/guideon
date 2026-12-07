import 'package:flutter/foundation.dart' show TargetPlatform, defaultTargetPlatform;
import 'package:flutter/material.dart';
import 'package:url_launcher/url_launcher.dart';
import 'package:webview_flutter/webview_flutter.dart';
import 'package:webview_flutter_android/webview_flutter_android.dart';

import '../services/api.dart';
import '../theme/app_theme.dart';

/// Opens a guideon.om page inside the app (in-app WebView) with the native
/// session cookie synced over first, so the user stays logged in.
///
/// Use this instead of `launchUrl(..., mode: LaunchMode.externalApplication)`
/// for ANY guideon.om page — the external browser has its own cookie jar with
/// no session, so a logged-in user lands there looking logged OUT. External
/// launch should only be used for things that must leave the app entirely
/// (e.g. the Play/App Store listing).
/// Returns the Navigator push Future, which completes when the sheet is
/// popped — useful for e.g. re-checking auth state after a register/login
/// page closes (the WebView has its own cookie store, so a session created
/// inside it isn't automatically known to the native app until then).
Future<void> openInAppWeb(BuildContext context, String page, String title) {
  final url = page.startsWith('http') ? page : 'https://guideon.om/$page';
  return Navigator.of(context).push(MaterialPageRoute(
    builder: (_) => WebSheet(url: url, title: title),
  ));
}

/// In-app WebView sheet — session cookies are synced from the native app
/// before the page loads, so booking/dashboard/profile pages open
/// authenticated instead of dropping the user into a logged-out browser tab.
class WebSheet extends StatefulWidget {
  final String url;
  final String title;
  const WebSheet({super.key, required this.url, required this.title});
  @override
  State<WebSheet> createState() => _WebSheetState();
}

class _WebSheetState extends State<WebSheet> {
  late final WebViewController _ctrl;
  double _progress = 0;
  bool _loading = true;

  @override
  void initState() {
    super.initState();
    _ctrl = WebViewController()
      ..setJavaScriptMode(JavaScriptMode.unrestricted)
      ..setNavigationDelegate(NavigationDelegate(
        onNavigationRequest: _routeNavigation,
        onProgress: (p) => setState(() => _progress = p / 100),
        onPageStarted: (_) => setState(() { _loading = true; }),
        onPageFinished: (_) {
          setState(() { _loading = false; });
          _markAsApp(); // stop the site offering to install the app we ARE
        },
      ));

    // Android: grant the WebView camera/mic when a guideon.om page requests it
    // (e.g. live-capture photo uploads via getUserMedia). File-input uploads
    // (<input type=file>) work without this — the native picker + the CAMERA
    // manifest permission surface the camera option automatically.
    if (defaultTargetPlatform == TargetPlatform.android) {
      final android = _ctrl.platform as AndroidWebViewController;
      android.setOnPlatformPermissionRequest((request) => request.grant());
    }

    _syncCookiesThenLoad();
  }

  // The WebView keeps its own cookie store, separate from the app's Dio jar,
  // so a natively-logged-in user would appear logged OUT inside this page.
  // Copy the express-session cookie over before loading so it opens authenticated.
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

  /// Same policy as `WebTab._routeNavigation`: Android WebView can only load
  /// http/https, so tel:, mailto:, whatsapp:, sms:, geo: and intent: links —
  /// which the site's footer carries on every page via common-widgets.js —
  /// would otherwise end at a raw ERR_UNKNOWN_URL_SCHEME page. Hand those to
  /// the system instead.
  ///
  /// https stays in-page deliberately: the Paymob checkout redirects on to the
  /// bank's 3-D Secure page, whose host cannot be known in advance, and handing
  /// that to an external browser would drop the session mid-payment. The one
  /// exception is WhatsApp's own https links, which belong in the installed app.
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

  // Tell the page it runs inside the app, so the site's install banner doesn't
  // offer to install the app the user is already in.
  void _markAsApp() {
    _ctrl.runJavaScript('window.GUIDEON_APP = true;');
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      appBar: AppBar(
        title: Text(widget.title, style: const TextStyle(fontSize: 15)),
        backgroundColor: GdColors.teal,
        foregroundColor: Colors.white,
        bottom: _loading
            ? PreferredSize(
                preferredSize: const Size.fromHeight(3),
                child: LinearProgressIndicator(
                  value: _progress == 0 ? null : _progress,
                  color: GdColors.gold,
                  backgroundColor: Colors.white30,
                ),
              )
            : null,
      ),
      body: PopScope(
        canPop: false,
        onPopInvokedWithResult: (didPop, _) async {
          if (didPop) return;
          if (await _ctrl.canGoBack()) {
            _ctrl.goBack();
          } else {
            if (context.mounted) Navigator.of(context).pop();
          }
        },
        // Edge-to-edge: the AppBar covers the status bar, but nothing covers
        // the gesture bar — without this the page's own footer and any fixed
        // "pay" button sit underneath it.
        child: SafeArea(
          top: false,
          child: WebViewWidget(controller: _ctrl),
        ),
      ),
    );
  }
}
