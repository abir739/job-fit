import 'package:url_launcher/url_launcher.dart';

/// Opens a link outside the app: a new tab on web, the browser on Android.
/// Never throws: a link that can't be opened is not worth a crash.
Future<void> openLink(String url) async {
  try {
    await launchUrl(Uri.parse(url), mode: LaunchMode.externalApplication);
  } catch (_) {}
}
