// Offline eval checks (no AI call): the case files, the shared schema, and
// the recorded model answers saved by a live run (tool/eval_report.dart --record).
import 'dart:convert';
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:job_fit/scoring/fit_score.dart';

import '../../tool/eval_report.dart' show EvalCase, loadCases, verdictOf;

void main() {
  final cases = loadCases();

  test('20 cases, each well-formed', () {
    expect(cases, hasLength(20));
    for (final file in Directory('evals/cases').listSync().whereType<File>()) {
      final json = jsonDecode(file.readAsStringSync()) as Map;
      final name = file.uri.pathSegments.last;
      expect('${json['id']}.json', name, reason: 'id matches the file name');
      expect(json['label'], anyOf('draft', 'confirmed'), reason: name);
      final job = json['job'] as String;
      expect(job.length, inInclusiveRange(100, 20000), reason: name);
    }
    // Every blocker has at least one SKIP case.
    expect(cases.expand((c) => c.blockers).toSet(), Blocker.values.toSet());
  });

  test('schema.json uses the names of the Dart enums', () {
    final schema = jsonDecode(
      File('supabase/functions/analyze-job/schema.json').readAsStringSync(),
    );
    final p = schema['properties'];
    final item = p['requirements']['items']['properties'];
    List<String> names(List<Enum> values) => [for (final v in values) v.name];
    expect(item['type']['enum'], names(RequirementType.values));
    expect(item['match']['enum'], names(Match.values));
    expect(p['eligibility']['enum'], names(Eligibility.values));
    expect(p['blockers']['items']['enum'], names(Blocker.values));
  });

  final recordings = Directory('evals/recordings').existsSync()
      ? Directory('evals/recordings').listSync().whereType<File>().toList()
      : <File>[];

  test(
    'recorded answers give the labelled verdict with the app\'s rules',
    () {
      final byId = {for (final c in cases) c.id: c};
      for (final file in recordings) {
        final json = jsonDecode(file.readAsStringSync()) as Map;
        final EvalCase? c = byId[json['case']];
        expect(c, isNotNull, reason: '${file.path}: unknown case');
        expect(
          verdictOf(json['analysis'] as Map).verdict,
          c!.verdict,
          reason: file.path,
        );
      }
    },
    skip: recordings.isEmpty
        ? 'No recordings yet: run the live eval with --record'
        : false,
  );
}
