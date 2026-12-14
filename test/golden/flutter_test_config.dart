import 'dart:async';

import 'package:flutter/foundation.dart';
import 'package:flutter_test/flutter_test.dart';

/// Applies to every test in this folder (Flutter loads it automatically).
Future<void> testExecutable(FutureOr<void> Function() testMain) async {
  final current = goldenFileComparator;
  if (current is LocalFileComparator) {
    goldenFileComparator = ReportingComparator(
      current.basedir.resolve('golden_test.dart'),
    );
  }
  await testMain();
}

/// The usual exact comparison, plus one line with the size of the
/// difference, which GitHub Actions shows as an annotation on the run.
class ReportingComparator extends LocalFileComparator {
  ReportingComparator(super.testFile);

  @override
  Future<bool> compare(Uint8List imageBytes, Uri golden) async {
    final result = await GoldenFileComparator.compareLists(
      imageBytes,
      await getGoldenBytes(golden),
    );
    try {
      if (result.passed) return true;
      debugPrint(
        '::notice title=Golden diff::$golden differs by '
        '${(result.diffPercent * 100).toStringAsFixed(3)} %',
      );
      throw FlutterError(await generateFailureOutput(result, golden, basedir));
    } finally {
      result.dispose();
    }
  }
}
