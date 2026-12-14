import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:integration_test/integration_test.dart';
import 'package:job_fit/main.dart';
import 'package:job_fit/owner/owner.dart';
import 'package:job_fit/owner/passphrase_store.dart';

const _passphrase = 'correct horse battery';

/// What the Edge Function answers for a job, recorded from a real call.
/// Must: 2 strong + 2 partial → 0.75. Nice: 1 missing → 0.
/// Score 80 × 0.75 + 20 × 0 = 60, exactly the APPLY threshold.
const _analysis = {
  'title': 'Senior Flutter Engineer',
  'company': 'Northwind',
  'location': 'Remote, EU',
  'requirements': [
    {'name': 'Flutter', 'type': 'must', 'match': 'strong', 'evidence': ''},
    {'name': 'Dart', 'type': 'must', 'match': 'strong', 'evidence': ''},
    {'name': 'Riverpod', 'type': 'must', 'match': 'partial', 'evidence': ''},
    {'name': 'CI/CD', 'type': 'must', 'match': 'partial', 'evidence': ''},
    {'name': 'Kotlin', 'type': 'nice', 'match': 'missing', 'evidence': ''},
  ],
  'blockers': <String>[],
  'eligibility': 'yes',
  'reasons': ['Strong Flutter and Dart match.'],
  'cvTips': ['Name the CI tools you used.'],
};

/// A stand-in for the Edge Function. Records every request it gets.
class _FakeServer {
  final requests = <http.BaseRequest>[];
  final history = <Map<String, Object?>>[];

  late final client = MockClient((req) async {
    requests.add(req);
    if (req.headers['x-owner-key'] != _passphrase) {
      return _json({'error': 'Unauthorized'}, 401);
    }
    switch (req.method) {
      case 'GET':
        return _json(history, 200);
      case 'POST':
        history.insert(0, {
          'id': 7,
          'created_at': '2026-12-14T12:00:00Z',
          'analysis': _analysis,
          'status': 'saved',
        });
        return _json({..._analysis, 'historyId': 7}, 200);
    }
    return _json({'error': 'Method not allowed'}, 405);
  });

  static http.Response _json(Object body, int status) => http.Response(
    jsonEncode(body),
    status,
    headers: {'content-type': 'application/json; charset=utf-8'},
  );
}

/// Pumps until [done] is true. In a real browser the fake server answers
/// on later event-loop turns, so pumpAndSettle alone can return too early.
/// On timeout, fails with what the server got and what is on screen.
Future<void> _waitUntil(
  WidgetTester tester,
  _FakeServer server,
  String what,
  bool Function() done,
) async {
  final end = DateTime.now().add(const Duration(seconds: 15));
  while (!done()) {
    if (DateTime.now().isAfter(end)) {
      final requests = [
        for (final r in server.requests)
          '${r.method} (key ${r.headers['x-owner-key'] == _passphrase ? 'right' : 'wrong: "${r.headers['x-owner-key']}"'})',
      ];
      final texts = [
        for (final e in find.byType(Text).evaluate()) ?(e.widget as Text).data,
      ];
      fail(
        'Timed out waiting for: $what\n'
        'Requests: $requests\n'
        'On screen: $texts',
      );
    }
    await tester.pump(const Duration(milliseconds: 100));
  }
  await tester.pumpAndSettle();
}

void main() {
  IntegrationTestWidgetsFlutterBinding.ensureInitialized();

  testWidgets('log in, paste a job, see score and verdict', (tester) async {
    final server = _FakeServer();
    await tester.pumpWidget(
      ProviderScope(
        overrides: [
          serverConfiguredProvider.overrideWithValue(true),
          httpClientProvider.overrideWithValue(server.client),
          // Memory only: the test must not leave a passphrase in the browser.
          passphraseStoreProvider.overrideWithValue(MemoryPassphraseStore()),
        ],
        child: const MainApp(),
      ),
    );
    await tester.pumpAndSettle();

    // Demo mode until I log in.
    expect(find.text('Demo mode – sample data, no real AI'), findsOneWidget);

    // A wrong passphrase is refused by the server.
    await tester.tap(find.text('Owner login'));
    await tester.pumpAndSettle();
    await tester.enterText(find.byKey(const Key('passphrase')), 'wrong guess!');
    await tester.tap(find.text('Log in'));
    await _waitUntil(
      tester,
      server,
      'the wrong passphrase to be refused',
      () => find.text('Wrong passphrase.').evaluate().isNotEmpty,
    );

    // Close and reopen, then the right one switches to owner mode.
    // (A fresh field: in Chrome, typing over the old text in the same
    // field keeps the browser's value, so the wrong key would be sent again.)
    await tester.tap(find.text('Cancel'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Owner login'));
    await tester.pumpAndSettle();
    expect(find.text('Wrong passphrase.'), findsNothing);
    await tester.enterText(find.byKey(const Key('passphrase')), _passphrase);
    await tester.tap(find.text('Log in'));
    await _waitUntil(
      tester,
      server,
      'owner mode',
      () => find
          .text('Owner mode: real AI and your history')
          .evaluate()
          .isNotEmpty,
    );

    // Paste a job and evaluate it.
    await tester.enterText(
      find.byKey(const Key('jobText')),
      'Senior Flutter Engineer at Northwind…',
    );
    await tester.tap(find.text('Evaluate'));
    await _waitUntil(
      tester,
      server,
      'the evaluation to finish',
      () =>
          server.requests.any((r) => r.method == 'POST') &&
          find.textContaining('Comparing the job').evaluate().isEmpty,
    );

    // The job text went to the server, with the passphrase header.
    final post = server.requests.whereType<http.Request>().lastWhere(
      (r) => r.method == 'POST',
    );
    expect(post.headers['x-owner-key'], _passphrase);
    expect(jsonDecode(post.body), {
      'jobText': 'Senior Flutter Engineer at Northwind…',
    });

    // Score and verdict come from the app's own rules, not from the server.
    Future<void> see(Finder finder) => tester.scrollUntilVisible(
      finder,
      200,
      scrollable: find.byType(Scrollable).first,
    );
    await see(find.text('60%'));
    expect(find.text('APPLY'), findsOneWidget);
    await see(find.text('• Name the CI tools you used.'));
    await see(find.text('Matched (2)'));
    expect(find.text('Flutter'), findsWidgets);
    expect(find.text('Missing (1)'), findsOneWidget);

    // The server saved it, so the history list was reloaded and shows it.
    // (Noon UTC is 14 Dec in every time zone.)
    await see(find.text('Northwind · 14 Dec · APPLY'));
  });
}
