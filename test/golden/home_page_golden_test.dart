@Tags(['golden'])
library;

import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:job_fit/ai/job_analyzer.dart';
import 'package:job_fit/history/history.dart';
import 'package:job_fit/main.dart';
import 'package:job_fit/owner/owner.dart';
import 'package:job_fit/owner/passphrase_store.dart';
import 'package:job_fit/scoring/fit_score.dart';

import 'golden_helpers.dart';

class _FixedHistory implements HistoryRepository {
  const _FixedHistory(this.entries);
  final List<HistoryEntry> entries;

  @override
  Future<List<HistoryEntry>> recent() async => entries;

  @override
  Future<void> setStatus(int id, JobStatus status) async {}

  @override
  Future<void> delete(int id) async {}
}

HistoryEntry _entry(
  int id,
  String title,
  String company,
  JobStatus status,
  List<Requirement> requirements, {
  List<Blocker> blockers = const [],
}) => HistoryEntry(
  id: id,
  // Noon UTC: the same day in every time zone.
  createdAt: DateTime.utc(2026, 12, 14 - id, 12).toLocal(),
  status: status,
  analysis: JobAnalysis(
    title: title,
    company: company,
    requirements: requirements,
    blockers: blockers,
    eligibility: Eligibility.yes,
  ),
);

const _strong = Requirement('Flutter', RequirementType.must, Match.strong);
const _partial = Requirement('Dart', RequirementType.must, Match.partial);
const _missing = Requirement('Swift', RequirementType.must, Match.missing);

void main() {
  setUpAll(loadAppFonts);

  testWidgets('home page: owner mode with history and status chips', (
    tester,
  ) async {
    // Tall enough to show the whole page, history included.
    usePhoneSize(tester, height: 1140);
    final history = [
      _entry(1, 'Senior Flutter Engineer', 'Northwind', JobStatus.interview, [
        _strong,
      ]),
      _entry(2, 'Mobile Developer', 'Contoso', JobStatus.applied, [
        _strong,
        _partial,
      ]),
      _entry(3, 'Flutter Developer', 'Fabrikam', JobStatus.applied, [
        _strong,
        _partial,
        _partial,
      ]),
      _entry(4, 'iOS Engineer', 'Tailspin', JobStatus.saved, [
        _missing,
        _partial,
      ]),
      _entry(
        5,
        'Lead Mobile Architect',
        'Litware',
        JobStatus.rejected,
        [_strong],
        blockers: [Blocker.tooSenior],
      ),
    ];

    await tester.pumpWidget(
      ProviderScope(
        overrides: [
          serverConfiguredProvider.overrideWithValue(true),
          passphraseStoreProvider.overrideWithValue(
            MemoryPassphraseStore('owner passphrase'),
          ),
          historyRepositoryProvider.overrideWithValue(_FixedHistory(history)),
        ],
        child: const MainApp(),
      ),
    );
    await tester.pumpAndSettle();

    await expectLater(
      find.byType(MainApp),
      matchesGoldenFile('goldens/home_page_history.png'),
    );
  });
}
