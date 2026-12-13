// Coverage gate: reads coverage/lcov.info (from `flutter test --coverage`),
// prints a per-file table and fails when line coverage is below the minimum.
//
//   dart run tool/coverage_gate.dart [--min 85] [--lcov coverage/lcov.info]
//
// On GitHub Actions the table is also written to the job summary.
//
// A file in lib/ that no test loads is missing from lcov.info, so it would
// silently not count. The gate fails on such files too, unless they are
// listed in [excluded] with a reason.
import 'dart:io';

/// Files that cannot run in the Dart VM used by `flutter test`.
const excluded = {
  'lib/owner/browser_store_web.dart': 'web only (dart:js_interop)',
  'lib/ui/open_url.dart': 'conditional export, no code',
  'lib/ui/open_url_web.dart': 'web only (dart:js_interop)',
};

class FileCoverage {
  FileCoverage(this.path, this.found, this.hit);

  final String path;
  final int found;
  final int hit;

  double get percent => found == 0 ? 100 : 100 * hit / found;
}

/// Parses lcov text. Paths are normalized to forward slashes, relative to lib/.
List<FileCoverage> parseLcov(String lcov) {
  final files = <FileCoverage>[];
  String? path;
  var found = 0, hit = 0;
  for (final raw in lcov.split('\n')) {
    final line = raw.trim();
    if (line.startsWith('SF:')) {
      path = normalize(line.substring(3));
      found = 0;
      hit = 0;
    } else if (line.startsWith('DA:')) {
      final parts = line.substring(3).split(',');
      found++;
      if (int.parse(parts[1]) > 0) hit++;
    } else if (line == 'end_of_record' && path != null) {
      files.add(FileCoverage(path, found, hit));
      path = null;
    }
  }
  return files;
}

/// `C:\x\job-fit\lib\a\b.dart` or `lib/a/b.dart` → `lib/a/b.dart`.
String normalize(String path) {
  final p = path.replaceAll('\\', '/');
  final i = p.lastIndexOf('lib/');
  return i < 0 ? p : p.substring(i);
}

class GateResult {
  GateResult(this.files, this.untested);

  final List<FileCoverage> files;

  /// lib/ files no test loaded (and not excluded).
  final List<String> untested;

  int get found => files.fold(0, (s, f) => s + f.found);
  int get hit => files.fold(0, (s, f) => s + f.hit);
  double get percent => found == 0 ? 100 : 100 * hit / found;

  bool passes(double min) => untested.isEmpty && percent >= min;
}

GateResult check(List<FileCoverage> covered, Iterable<String> libFiles) {
  final files = covered.where((f) => !excluded.containsKey(f.path)).toList()
    ..sort((a, b) => a.path.compareTo(b.path));
  final seen = {for (final f in covered) f.path};
  final untested =
      libFiles
          .map(normalize)
          .where((p) => !seen.contains(p) && !excluded.containsKey(p))
          .toList()
        ..sort();
  return GateResult(files, untested);
}

String report(GateResult r, double min) {
  final b = StringBuffer()
    ..writeln('## Line coverage: ${r.percent.toStringAsFixed(1)} %')
    ..writeln()
    ..writeln(
      '${r.hit} of ${r.found} lines. Minimum: ${min.toStringAsFixed(0)} %. '
      '${r.passes(min) ? 'Passed.' : '**Failed.**'}',
    )
    ..writeln()
    ..writeln('| File | Lines | Coverage |')
    ..writeln('|---|---:|---:|');
  for (final f in r.files) {
    b.writeln(
      '| `${f.path}` | ${f.hit}/${f.found} | ${f.percent.toStringAsFixed(1)} % |',
    );
  }
  if (r.untested.isNotEmpty) {
    b
      ..writeln()
      ..writeln(
        '**Not loaded by any test** (add a test, or add the file to '
        '`excluded` in tool/coverage_gate.dart with a reason):',
      )
      ..writeln();
    for (final p in r.untested) {
      b.writeln('- `$p`');
    }
  }
  b
    ..writeln()
    ..writeln('Not counted (cannot run in the test VM):')
    ..writeln();
  excluded.forEach((p, why) => b.writeln('- `$p`: $why'));
  return b.toString();
}

void main(List<String> args) {
  String arg(String name, String fallback) {
    final i = args.indexOf(name);
    return i >= 0 && i + 1 < args.length ? args[i + 1] : fallback;
  }

  final min = double.parse(arg('--min', '85'));
  final lcovFile = File(arg('--lcov', 'coverage/lcov.info'));
  if (!lcovFile.existsSync()) {
    stderr.writeln('${lcovFile.path} not found: run flutter test --coverage');
    exit(2);
  }

  final libFiles = Directory('lib')
      .listSync(recursive: true)
      .whereType<File>()
      .map((f) => f.path)
      .where((p) => p.endsWith('.dart'));
  final result = check(parseLcov(lcovFile.readAsStringSync()), libFiles);
  final text = report(result, min);

  stdout.writeln(text);
  final summary = Platform.environment['GITHUB_STEP_SUMMARY'];
  if (summary != null && summary.isNotEmpty) {
    File(summary).writeAsStringSync(text, mode: FileMode.append);
  }
  if (!result.passes(min)) exit(1);
}
