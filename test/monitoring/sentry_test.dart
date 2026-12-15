import 'package:flutter/foundation.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:job_fit/monitoring/sentry.dart';
import 'package:sentry_flutter/sentry_flutter.dart';

void main() {
  const passphrase = 'correct horse battery';
  const jobText = 'Senior Flutter Engineer at Northwind…';

  test('a request keeps only its method and path', () {
    final event = SentryEvent(
      request: SentryRequest(
        method: 'POST',
        url: 'https://x.supabase.co/functions/v1/analyze-job?debug=1',
        headers: {'x-owner-key': passphrase},
        data: {'jobText': jobText},
        cookies: 'session=abc',
        queryString: 'debug=1',
      ),
      user: SentryUser(id: 'me', ipAddress: '1.2.3.4'),
    );

    final scrubbed = scrubEvent(event);

    expect(scrubbed.request!.method, 'POST');
    expect(
      scrubbed.request!.url,
      'https://x.supabase.co/functions/v1/analyze-job',
    );
    expect(scrubbed.request!.headers, isEmpty);
    expect(scrubbed.request!.data, isNull);
    expect(scrubbed.request!.cookies, isNull);
    expect(scrubbed.request!.queryString, isNull);
    expect(scrubbed.user, isNull);
    final json = '${scrubbed.toJson()}';
    expect(json, isNot(contains(passphrase)));
    expect(json, isNot(contains(jobText)));
  });

  test('HTTP breadcrumbs keep method, path and status only', () {
    final crumb = Breadcrumb.http(
      url: Uri.parse('https://x.supabase.co/functions/v1/analyze-job?q=1'),
      method: 'POST',
      statusCode: 401,
      requestBodySize: 120,
    )..data!['request_body'] = jobText;

    final scrubbed = scrubBreadcrumb(crumb)!;

    expect(scrubbed.data, {
      'method': 'POST',
      'url': 'https://x.supabase.co/functions/v1/analyze-job',
      'status_code': 401,
    });
  });

  test('breadcrumbs inside an event are scrubbed too', () {
    final event = SentryEvent(
      breadcrumbs: [
        Breadcrumb.http(
          url: Uri.parse('https://x.test/f'),
          method: 'GET',
          statusCode: 200,
        )..data!['request_body'] = jobText,
        Breadcrumb(message: 'navigation', category: 'navigation'),
      ],
    );
    final crumbs = scrubEvent(event).breadcrumbs!;
    expect(crumbs, hasLength(2));
    expect('${crumbs.first.data}', isNot(contains(jobText)));
  });

  test('options: no personal data, no screenshots', () {
    final options = SentryFlutterOptions();
    configureSentry(options, 'https://key@o0.ingest.sentry.io/1');

    expect(options.dsn, 'https://key@o0.ingest.sentry.io/1');
    expect(options.environment, defaultTargetPlatform.name);
    expect(options.sendDefaultPii, isFalse);
    expect(options.attachScreenshot, isFalse);
    expect(options.beforeSend, isNotNull);
    expect(options.beforeBreadcrumb, isNotNull);
  });

  test('no DSN → the app runs without Sentry', () async {
    var ran = false;
    await runWithMonitoring(() => ran = true, dsn: '');
    expect(ran, isTrue);
    expect(Sentry.isEnabled, isFalse);
  });
}
