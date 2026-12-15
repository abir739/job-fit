import 'dart:async';
import 'dart:convert';

import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:job_fit/ai/edge_function_job_analyzer.dart';
import 'package:job_fit/ai/job_analyzer.dart';
import 'package:job_fit/cover_letter/cover_letter.dart';

import '../ai/job_analysis_json_test.dart' show sampleJson;

final _endpoint = Uri.parse('https://example.test/functions/v1/analyze-job');

EdgeFunctionCoverLetterWriter _writer(MockClientStreamHandler handler) =>
    EdgeFunctionCoverLetterWriter(
      endpoint: _endpoint,
      client: MockClient.streaming(handler),
    );

/// A streamed NDJSON answer.
http.StreamedResponse _ndjson(List<Map<String, Object?>> events) =>
    http.StreamedResponse(
      Stream.value(utf8.encode(events.map((e) => '${jsonEncode(e)}\n').join())),
      200,
      headers: {'content-type': 'application/x-ndjson; charset=utf-8'},
    );

Matcher _message(Matcher matcher) =>
    isA<AnalyzerException>().having((e) => e.message, 'message', matcher);

void main() {
  test('sends POST { coverLetterFor, stream }, yields the pieces', () async {
    late http.BaseRequest sent;
    late String sentBody;
    final writer = _writer((req, body) async {
      sent = req;
      sentBody = await body.bytesToString();
      return _ndjson([
        {'text': 'Dear '},
        {'text': 'team'},
        {'done': true},
      ]);
    });

    expect(await writer.write(5).toList(), ['Dear ', 'team']);
    expect(jsonDecode(sentBody), {'coverLetterFor': 5, 'stream': true});
    expect(sent.method, 'POST');
  });

  test('pieces arrive one by one, before the stream ends', () async {
    final upstream = StreamController<List<int>>();
    final writer = _writer(
      (_, _) async => http.StreamedResponse(
        upstream.stream,
        200,
        headers: {'content-type': 'application/x-ndjson; charset=utf-8'},
      ),
    );
    final got = <String>[];
    final done = writer.write(5).listen(got.add).asFuture<void>();

    upstream.add(utf8.encode('{"text":"Dear "}\n{"te'));
    await pumpEventQueue();
    expect(got, ['Dear ']); // a half line waits for the rest
    upstream.add(utf8.encode('xt":"team"}\n{"done":true}\n'));
    await upstream.close();
    await done;
    expect(got, ['Dear ', 'team']);
  });

  test(
    'a server without streaming answers { coverLetter }: one piece',
    () async {
      final writer = _writer(
        (_, _) async => http.StreamedResponse(
          Stream.value(utf8.encode(jsonEncode({'coverLetter': 'Dear team'}))),
          200,
          headers: {'content-type': 'application/json'},
        ),
      );
      expect(await writer.write(5).toList(), ['Dear team']);
    },
  );

  test('server error → readable message', () async {
    final writer = _writer(
      (_, _) async => http.StreamedResponse(
        Stream.value(utf8.encode(jsonEncode({'error': 'Job not found'}))),
        404,
      ),
    );
    expect(
      writer.write(5).toList(),
      throwsA(_message(contains('Job not found'))),
    );
  });

  test(
    'error line, or a stream that ends early → error after the pieces',
    () async {
      final failed = _writer(
        (_, _) async => _ndjson([
          {'text': 'Dear '},
          {'error': 'The AI stopped part-way. Please try again.'},
        ]),
      );
      final got = <String>[];
      await expectLater(
        failed.write(5).map((p) {
          got.add(p);
          return p;
        }).toList(),
        throwsA(_message(equals('The AI stopped part-way. Please try again.'))),
      );
      expect(got, ['Dear ']);

      final cut = _writer(
        (_, _) async => _ndjson([
          {'text': 'Dear '},
        ]),
      );
      expect(
        cut.write(5).toList(),
        throwsA(_message(equals('The AI stopped part-way. Please try again.'))),
      );
    },
  );

  test('cancelling the subscription aborts the request', () async {
    late Future<void> abortTrigger;
    final upstream = StreamController<List<int>>();
    final writer = _writer((req, _) async {
      abortTrigger = (req as http.Abortable).abortTrigger!;
      return http.StreamedResponse(
        upstream.stream,
        200,
        headers: {'content-type': 'application/x-ndjson'},
      );
    });
    final sub = writer.write(5).listen((_) {});
    upstream.add(utf8.encode('{"text":"Dear "}\n'));
    await pumpEventQueue();

    var aborted = false;
    unawaited(abortTrigger.then((_) => aborted = true));
    await sub.cancel();
    await pumpEventQueue();
    expect(aborted, isTrue);
  });

  test('demo writer: the sample letter, word by word', () async {
    final pieces = await const FakeCoverLetterWriter().write(1).toList();
    expect(pieces.length, greaterThan(5));
    expect(pieces.join(), FakeCoverLetterWriter.sample);
  });

  test('analysis answer carries the saved history id', () async {
    final analyzer = EdgeFunctionJobAnalyzer(
      endpoint: _endpoint,
      client: MockClient(
        (_) async =>
            http.Response(jsonEncode({...sampleJson(), 'historyId': 9}), 200),
      ),
    );

    expect((await analyzer.analyze('job')).historyId, 9);
  });

  test('a job already in history comes back with its saved letter', () async {
    final analyzer = EdgeFunctionJobAnalyzer(
      endpoint: _endpoint,
      client: MockClient(
        (_) async => http.Response(
          jsonEncode({
            ...sampleJson(),
            'historyId': 3,
            'alreadySaved': true,
            'coverLetter': 'Dear team',
          }),
          200,
        ),
      ),
    );

    final saved = await analyzer.analyze('job');
    expect(saved.historyId, 3);
    expect(saved.alreadySaved, isTrue);
    expect(saved.coverLetter, 'Dear team');
  });
}
