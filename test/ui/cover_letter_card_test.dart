import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:job_fit/ai/job_analyzer.dart';
import 'package:job_fit/cover_letter/cover_letter.dart';
import 'package:job_fit/ui/cover_letter_card.dart';

/// A writer whose pieces the test sends by hand.
class _HandWriter implements CoverLetterWriter {
  final requests = <StreamController<String>>[];
  var cancelled = 0;

  StreamController<String> get last => requests.last;

  @override
  Stream<String> write(int historyId) {
    final c = StreamController<String>(onCancel: () => cancelled++);
    requests.add(c);
    return c.stream;
  }
}

Future<_HandWriter> _pump(WidgetTester tester, {String? saved}) async {
  final writer = _HandWriter();
  await tester.pumpWidget(
    ProviderScope(
      overrides: [coverLetterWriterProvider.overrideWithValue(writer)],
      child: MaterialApp(
        home: Scaffold(
          body: CoverLetterCard(historyId: 7, initialLetter: saved),
        ),
      ),
    ),
  );
  return writer;
}

Finder _letter(String text) =>
    find.byWidgetPredicate((w) => w is SelectableText && w.data == text);

void main() {
  testWidgets('the letter grows piece by piece, then Rewrite and Copy', (
    tester,
  ) async {
    final writer = await _pump(tester);
    await tester.tap(find.text('Write cover letter'));
    await tester.pump();
    expect(find.text('Writing your cover letter…'), findsOneWidget);
    expect(find.text('Stop'), findsOneWidget);

    writer.last.add('Dear ');
    await tester.pump();
    expect(_letter('Dear '), findsOneWidget);
    expect(find.byType(LinearProgressIndicator), findsOneWidget);

    writer.last.add('Acme,');
    await tester.pump();
    expect(_letter('Dear Acme,'), findsOneWidget);
    expect(find.text('Copy'), findsNothing); // not while writing

    await writer.last.close();
    await tester.pump();
    expect(_letter('Dear Acme,'), findsOneWidget);
    expect(find.text('Stop'), findsNothing);
    expect(find.text('Rewrite'), findsOneWidget);
    expect(find.text('Copy'), findsOneWidget);
  });

  testWidgets('Stop → the AI is stopped, the saved letter comes back', (
    tester,
  ) async {
    final writer = await _pump(tester, saved: 'Old letter');
    expect(_letter('Old letter'), findsOneWidget); // saved: shown at once

    await tester.tap(find.text('Rewrite'));
    await tester.pump();
    writer.last.add('New beginn');
    await tester.pump();
    expect(_letter('New beginn'), findsOneWidget);

    await tester.tap(find.text('Stop'));
    await tester.pump();
    expect(writer.cancelled, 1);
    expect(_letter('Old letter'), findsOneWidget);
    expect(find.text('Stopped. Nothing was saved.'), findsOneWidget);
    expect(find.text('Rewrite'), findsOneWidget);
  });

  testWidgets('an error part-way → message, previous letter kept', (
    tester,
  ) async {
    final writer = await _pump(tester, saved: 'Old letter');
    await tester.tap(find.text('Rewrite'));
    await tester.pump();
    writer.last
      ..add('Dear ')
      ..addError(
        AnalyzerException('The AI stopped part-way. Please try again.'),
      );
    await tester.pump();
    expect(_letter('Old letter'), findsOneWidget);
    expect(
      find.text('The AI stopped part-way. Please try again.'),
      findsOneWidget,
    );
  });

  testWidgets('leaving the screen while writing stops the AI', (tester) async {
    final writer = await _pump(tester);
    await tester.tap(find.text('Write cover letter'));
    await tester.pump();
    await tester.pumpWidget(const SizedBox());
    await tester.pump();
    expect(writer.cancelled, 1);
  });
}
