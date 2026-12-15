// Turns a live eval run (evals/out/results.json, written by evals/run.ts)
// into a Markdown report, using the app's own rules (lib/scoring) to turn
// each answer into a verdict.
//
//   dart run tool/eval_report.dart [--record] [--set-baseline]
//
// --record        saves, per case, the first valid answer whose verdict
//                 matches the label to evals/recordings/ (checked offline
//                 on every PR).
// --set-baseline  saves this run's accuracy to evals/baseline.json.
//
// Fails (exit 1) when an answer breaks the schema, when accuracy drops more
// than 5 points below the baseline, or when over 10 % of the calls failed.
// Stability is reported, not enforced.
import 'dart:convert';
import 'dart:io';

import 'package:job_fit/ai/job_analyzer.dart';
import 'package:job_fit/scoring/fit_score.dart';

const allowedDrop = 5.0;
const maxFailedShare = 0.10;

void main(List<String> args) {
  final resultsFile = File('evals/out/results.json');
  if (!resultsFile.existsSync()) {
    stderr.writeln('No evals/out/results.json: run evals/run.ts first.');
    exit(2);
  }
  final run = jsonDecode(resultsFile.readAsStringSync()) as Map;
  final results = (run['results'] as List).cast<Map>();
  final cases = loadCases();

  final report = EvalReport(cases, results);
  final baseline = loadBaseline();
  final markdown = report.markdown(
    date: '${run['date']}',
    models: (run['models'] as List).join(', '),
    baseline: baseline,
  );
  Directory('evals/out').createSync(recursive: true);
  File('evals/out/report.md').writeAsStringSync(markdown);
  stdout.write(markdown);

  if (args.contains('--record')) report.record();
  if (args.contains('--set-baseline')) {
    File('evals/baseline.json').writeAsStringSync(
      '${const JsonEncoder.withIndent('  ').convert({'accuracy': report.accuracy, 'date': run['date']})}\n',
    );
  }

  final problems = [
    if (report.invalid > 0) '${report.invalid} answer(s) broke the schema',
    if (baseline != null && report.accuracy < baseline - allowedDrop)
      'accuracy ${pct(report.accuracy)} is more than $allowedDrop points '
          'below the baseline ${pct(baseline)}',
    if (report.failed > results.length * maxFailedShare)
      '${report.failed} of ${results.length} calls failed',
  ];
  for (final p in problems) {
    stderr.writeln('FAIL: $p');
  }
  if (problems.isNotEmpty) exit(1);
}

/// A labelled case from evals/cases.
class EvalCase {
  EvalCase.fromJson(Map json)
    : id = json['id'] as String,
      about = json['about'] as String,
      verdict = Verdict.values.byName(json['expected']['verdict'] as String),
      blockers = [
        for (final b in json['expected']['blockers'] as List)
          Blocker.values.byName(b as String),
      ],
      draft = json['label'] == 'draft';

  final String id;
  final String about;
  final Verdict verdict;
  final List<Blocker> blockers;

  /// Label proposed, not yet confirmed by the owner.
  final bool draft;
}

List<EvalCase> loadCases() {
  final files =
      Directory('evals/cases')
          .listSync()
          .whereType<File>()
          .where((f) => f.path.endsWith('.json'))
          .toList()
        ..sort((a, b) => a.path.compareTo(b.path));
  return [
    for (final f in files) EvalCase.fromJson(jsonDecode(f.readAsStringSync())),
  ];
}

double? loadBaseline() {
  final f = File('evals/baseline.json');
  if (!f.existsSync()) return null;
  return (jsonDecode(f.readAsStringSync())['accuracy'] as num).toDouble();
}

String pct(double v) => '${v.toStringAsFixed(1)} %';

/// What the app would show for an answer: score and verdict.
FitResult verdictOf(Map analysis) {
  final a = JobAnalysis.fromJson(analysis.cast<String, dynamic>());
  return evaluate(
    requirements: a.requirements,
    blockers: a.blockers,
    eligibility: a.eligibility,
  );
}

class EvalReport {
  EvalReport(this.cases, this.results);

  final List<EvalCase> cases;
  final List<Map> results;

  Iterable<Map> _of(String id, [String? status]) => results.where(
    (r) => r['case'] == id && (status == null || r['status'] == status),
  );

  int get failed => results.where((r) => r['status'] == 'failed').length;
  int get invalid => results.where((r) => r['status'] == 'invalid').length;
  int get answered => results.length - failed;

  /// Valid answers whose verdict is the labelled one, out of all valid answers.
  double get accuracy {
    var valid = 0, right = 0;
    for (final c in cases) {
      for (final r in _of(c.id, 'valid')) {
        valid++;
        if (verdictOf(r['analysis'] as Map).verdict == c.verdict) right++;
      }
    }
    return valid == 0 ? 0 : 100 * right / valid;
  }

  /// Share of cases (with 2+ valid answers) where every run gave the same verdict.
  ({int same, int total}) get stability {
    var same = 0, total = 0;
    for (final c in cases) {
      final verdicts = _of(
        c.id,
        'valid',
      ).map((r) => verdictOf(r['analysis'] as Map).verdict).toSet();
      final count = _of(c.id, 'valid').length;
      if (count < 2) continue;
      total++;
      if (verdicts.length == 1) same++;
    }
    return (same: same, total: total);
  }

  /// SKIP answers that name every labelled blocker, out of valid answers to
  /// cases labelled with blockers.
  ({int found, int total}) get blockersFound {
    var found = 0, total = 0;
    for (final c in cases.where((c) => c.blockers.isNotEmpty)) {
      for (final r in _of(c.id, 'valid')) {
        total++;
        final got = JobAnalysis.fromJson(
          (r['analysis'] as Map).cast<String, dynamic>(),
        ).blockers;
        if (c.blockers.every(got.contains)) found++;
      }
    }
    return (found: found, total: total);
  }

  String markdown({
    required String date,
    required String models,
    double? baseline,
  }) {
    final s = stability;
    final b = blockersFound;
    final drafts = cases.where((c) => c.draft).length;
    final usedModels = <String, int>{};
    for (final r in results) {
      final m = r['model'] as String?;
      if (m != null) usedModels[m] = (usedModels[m] ?? 0) + 1;
    }
    final out = StringBuffer()
      ..writeln('## Live eval, $date')
      ..writeln()
      ..writeln(
        '${cases.length} cases × ${results.length ~/ (cases.isEmpty ? 1 : cases.length)} runs. Models tried: $models.',
      )
      ..writeln()
      ..writeln('| Measure | Result |')
      ..writeln('|---|---|')
      ..writeln(
        '| Schema-valid answers (first try, no retry) | '
        '${answered - invalid} / $answered (${pct(answered == 0 ? 0 : 100 * (answered - invalid) / answered)}) |',
      )
      ..writeln(
        '| Verdict accuracy vs labels | ${pct(accuracy)}'
        '${baseline == null ? '' : ' (baseline ${pct(baseline)})'} |',
      )
      ..writeln(
        '| Stability (all runs agree) | ${s.same} / ${s.total} cases'
        '${s.total == 0 ? '' : ' (${pct(100 * s.same / s.total)})'} |',
      )
      ..writeln('| Labelled blockers found | ${b.found} / ${b.total} answers |')
      ..writeln('| Calls that failed (quota, outage) | $failed |')
      ..writeln(
        '| Answers per model | ${usedModels.entries.map((e) => '${e.key}: ${e.value}').join(', ')} |',
      );
    if (drafts > 0) {
      out
        ..writeln()
        ..writeln(
          '> $drafts of ${cases.length} labels are drafts, not yet confirmed: '
          'accuracy is measured against them.',
        );
    }
    out
      ..writeln()
      ..writeln('| Case | Label | Runs: verdict (score) |')
      ..writeln('|---|---|---|');
    for (final c in cases) {
      final runs = _of(c.id)
          .map((r) {
            if (r['status'] != 'valid') return '*${r['status']}*';
            final fit = verdictOf(r['analysis'] as Map);
            final mark = fit.verdict == c.verdict ? '✓' : '✗';
            return '$mark ${fit.verdict.name} (${fit.score})';
          })
          .join(' · ');
      out.writeln(
        '| ${c.id} | ${c.verdict.name}${c.draft ? '*' : ''} | $runs |',
      );
    }
    return out.toString();
  }

  /// Saves the first valid answer per case whose verdict matches the label.
  void record() {
    final dir = Directory('evals/recordings')..createSync(recursive: true);
    for (final c in cases) {
      for (final r in _of(c.id, 'valid')) {
        final analysis = r['analysis'] as Map;
        if (verdictOf(analysis).verdict != c.verdict) continue;
        File('${dir.path}/${c.id}.json').writeAsStringSync(
          '${const JsonEncoder.withIndent('  ').convert({'case': c.id, 'model': r['model'], 'analysis': analysis})}\n',
        );
        break;
      }
    }
  }
}
