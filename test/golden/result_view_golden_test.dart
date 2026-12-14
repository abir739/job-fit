@Tags(['golden'])
library;

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart' hide Evaluation;
import 'package:job_fit/ai/job_analyzer.dart';
import 'package:job_fit/evaluation/evaluation_controller.dart';
import 'package:job_fit/main.dart';
import 'package:job_fit/scoring/fit_score.dart';
import 'package:job_fit/ui/result_view.dart';

import 'golden_helpers.dart';

void main() {
  setUpAll(loadAppFonts);

  testWidgets('result: APPLY with matched, partial and missing skills', (
    tester,
  ) async {
    usePhoneSize(tester);
    final evaluation = Evaluation.fromAnalysis(
      const JobAnalysis(
        title: 'Senior Flutter Engineer',
        company: 'Northwind',
        location: 'Remote, EU',
        requirements: [
          Requirement('Flutter', RequirementType.must, Match.strong),
          Requirement('Dart', RequirementType.must, Match.strong),
          Requirement('Riverpod', RequirementType.must, Match.strong),
          Requirement('CI/CD', RequirementType.must, Match.partial),
          Requirement('Kotlin', RequirementType.nice, Match.missing),
          Requirement('Firebase', RequirementType.nice, Match.partial),
        ],
        eligibility: Eligibility.yes,
        reasons: ['Strong Flutter and Dart match.', 'Remote in the EU.'],
        cvTips: ['Name the CI tools you used.'],
      ),
    );

    await tester.pumpWidget(
      MaterialApp(
        theme: appTheme,
        debugShowCheckedModeBanner: false,
        home: Scaffold(
          backgroundColor: const Color(0xFFF5F7FA),
          body: SingleChildScrollView(
            padding: const EdgeInsets.all(16),
            child: ResultView(evaluation),
          ),
        ),
      ),
    );

    await expectLater(
      find.byType(MaterialApp),
      matchesGoldenFile('goldens/result_view_apply.png'),
    );
  });
}
