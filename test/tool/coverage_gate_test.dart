import 'package:flutter_test/flutter_test.dart';

import '../../tool/coverage_gate.dart';

const lcov = '''
SF:C:\\work\\job-fit\\lib\\scoring\\fit_score.dart
DA:1,3
DA:2,0
DA:3,1
DA:4,1
end_of_record
SF:/home/runner/work/job-fit/job-fit/lib/config.dart
DA:5,1
end_of_record
''';

void main() {
  test('reads Windows and Linux paths, counts hit lines', () {
    final files = parseLcov(lcov);
    expect(files.map((f) => f.path), [
      'lib/scoring/fit_score.dart',
      'lib/config.dart',
    ]);
    expect(files.first.found, 4);
    expect(files.first.hit, 3);
  });

  test('total is lines hit over lines found, across files', () {
    final r = check(parseLcov(lcov), [
      'lib/scoring/fit_score.dart',
      'lib/config.dart',
    ]);
    expect(r.hit, 4);
    expect(r.found, 5);
    expect(r.percent, 80);
    expect(r.passes(80), isTrue);
    expect(r.passes(80.1), isFalse);
  });

  test('a lib file no test loads fails the gate, even at 100 %', () {
    final r = check(parseLcov(lcov), [
      'lib/scoring/fit_score.dart',
      'lib/config.dart',
      'lib\\forgotten.dart',
    ]);
    expect(r.untested, ['lib/forgotten.dart']);
    expect(r.passes(0), isFalse);
  });

  test('web-only files are not counted and not reported as untested', () {
    final r = check(parseLcov(lcov), [
      'lib/scoring/fit_score.dart',
      'lib/config.dart',
      ...excluded.keys,
    ]);
    expect(r.untested, isEmpty);
  });

  test('report shows the total and says whether it passed', () {
    final r = check(parseLcov(lcov), ['lib/config.dart']);
    expect(report(r, 85), contains('Line coverage: 80.0 %'));
    expect(report(r, 85), contains('**Failed.**'));
    expect(report(r, 75), contains('Passed.'));
  });
}
