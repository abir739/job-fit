import 'dart:async';

import 'package:flutter/foundation.dart';
import 'package:sentry_flutter/sentry_flutter.dart';

/// Set at build time (`--dart-define=SENTRY_DSN=...`). Empty → Sentry is off:
/// tests, local runs and forks send nothing.
const sentryDsn = String.fromEnvironment('SENTRY_DSN');

/// For example `job_fit@0.1.0+1`, set by CI so stack traces match the
/// source maps and debug symbols uploaded for that build.
const sentryRelease = String.fromEnvironment('SENTRY_RELEASE');

/// Runs the app, with Sentry catching errors when a DSN was given.
Future<void> runWithMonitoring(
  AppRunner appRunner, {
  String dsn = sentryDsn,
}) async {
  if (dsn.isEmpty) return appRunner();
  await SentryFlutter.init(
    (options) => configureSentry(options, dsn),
    appRunner: appRunner,
  );
}

void configureSentry(SentryFlutterOptions options, String dsn) {
  options
    ..dsn = dsn
    ..environment = kIsWeb ? 'web' : defaultTargetPlatform.name
    // Errors only, no screenshots (they could show job text). View trees
    // are off by default and stay off.
    ..sendDefaultPii = false
    ..attachScreenshot = false
    // Web: no Sentry JavaScript loaded from a CDN; Dart errors are sent
    // directly. Android keeps the native SDK for native crashes.
    ..autoInitializeNativeSdk = !kIsWeb
    ..beforeSend = ((event, hint) => scrubEvent(event))
    ..beforeBreadcrumb = ((crumb, hint) => scrubBreadcrumb(crumb));
  if (sentryRelease.isNotEmpty) options.release = sentryRelease;
}

/// What may leave the device: the error and where it happened. Never a
/// request body or header (job text, CV, the x-owner-key passphrase).
SentryEvent scrubEvent(SentryEvent event) {
  final request = event.request;
  if (request != null) {
    event.request = SentryRequest(
      method: request.method,
      url: _withoutQuery(request.url),
    );
  }
  event
    ..user = null
    ..breadcrumbs = event.breadcrumbs?.map(scrubBreadcrumb).nonNulls.toList();
  return event;
}

/// HTTP breadcrumbs keep the method, the path and the status only.
Breadcrumb? scrubBreadcrumb(Breadcrumb? crumb) {
  if (crumb == null || crumb.type != 'http') return crumb;
  final data = crumb.data ?? const {};
  crumb.data = {
    if (data['method'] != null) 'method': data['method'],
    if (data['url'] != null) 'url': _withoutQuery('${data['url']}'),
    if (data['status_code'] != null) 'status_code': data['status_code'],
  };
  return crumb;
}

String? _withoutQuery(String? url) => url?.split(RegExp('[?#]')).first;
