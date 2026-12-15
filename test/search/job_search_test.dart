import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:job_fit/ai/fake_job_analyzer.dart';
import 'package:job_fit/evaluation/evaluation_controller.dart';
import 'package:job_fit/search/job_search.dart';
import 'package:job_fit/ui/home_page.dart';

void main() {
  test(
    'sends POST { findJobs }, keeps only complete jobs and the searches',
    () async {
      late http.Request sent;
      final finder = EdgeFunctionJobFinder(
        endpoint: Uri.parse('https://example.test/functions/v1/analyze-job'),
        client: MockClient((req) async {
          sent = req;
          return http.Response(
            jsonEncode({
              'jobs': [
                {
                  'title': 'Flutter Dev',
                  'company': 'Acme',
                  'url': 'https://a.b',
                },
                {'title': 'No company'},
              ],
              'searches': ['Flutter engineer (DE)', '', 42],
            }),
            200,
          );
        }),
      );

      final result = await finder.find(' Germany ');

      expect(jsonDecode(sent.body), {'findJobs': 'Germany'});
      expect(result.jobs, hasLength(1));
      expect(result.jobs.single.company, 'Acme');
      expect(result.searches, ['Flutter engineer (DE)']);
    },
  );

  test('a server without searches → none shown', () async {
    final finder = EdgeFunctionJobFinder(
      endpoint: Uri.parse('https://example.test/functions/v1/analyze-job'),
      client: MockClient(
        (_) async => http.Response(jsonEncode({'jobs': []}), 200),
      ),
    );
    final result = await finder.find('');
    expect(result.jobs, isEmpty);
    expect(result.searches, isEmpty);
  });

  test('location: drops "via site" and extra spaces', () {
    expect(
      cleanLocation('Hamburg  (+ 1 weiterer Standort)      •  über DEVjobs.de'),
      'Hamburg (+ 1 weiterer Standort)',
    );
    expect(
      cleanLocation('Remote · Beliebiger Ort   •  über JobLeads'),
      'Remote · Beliebiger Ort',
    );
    expect(cleanLocation('Doha, Qatar'), 'Doha, Qatar');
  });

  test('jobText holds what the evaluation needs', () {
    const job = FoundJob(
      title: 'Flutter Dev',
      company: 'Acme',
      location: 'Berlin',
      summary: '3+ years Flutter',
    );
    expect(job.jobText, contains('Flutter Dev'));
    expect(job.jobText, contains('Acme'));
    expect(job.jobText, contains('3+ years Flutter'));
  });

  testWidgets('find jobs, then evaluate one', (tester) async {
    tester.view.physicalSize = const Size(800, 3000);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.reset);

    await tester.pumpWidget(
      ProviderScope(
        overrides: [
          jobAnalyzerProvider.overrideWithValue(
            const FakeJobAnalyzer(delay: Duration.zero),
          ),
        ],
        child: const MaterialApp(home: HomePage()),
      ),
    );

    await tester.tap(find.text('Find jobs').last);
    await tester.pumpAndSettle();
    expect(
      find.text(
        'Searched: Flutter developer (TN) · Flutter mobile engineer · remote',
      ),
      findsOneWidget,
    );
    expect(
      find.text('Flutter-first role open to remote in Europe.'),
      findsOneWidget,
    );

    await tester.tap(find.widgetWithText(TextButton, 'Evaluate'));
    await tester.pumpAndSettle();
    expect(find.text('75%'), findsOneWidget); // fake analyzer result
  });
}
