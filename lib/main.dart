import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import 'monitoring/sentry.dart';
import 'owner/device_store.dart';
import 'owner/owner.dart';
import 'ui/home_page.dart';

Future<void> main() => runWithMonitoring(() async {
  WidgetsFlutterBinding.ensureInitialized();
  // The saved passphrase is read once, before the first frame.
  final store = await devicePassphraseStore();
  runApp(
    ProviderScope(
      overrides: [passphraseStoreProvider.overrideWithValue(store)],
      child: const MainApp(),
    ),
  );
});

/// The app's look (shared with the golden tests).
final appTheme = ThemeData(colorSchemeSeed: const Color(0xFF1E6F5C));

class MainApp extends StatelessWidget {
  const MainApp({super.key});

  @override
  Widget build(BuildContext context) {
    return MaterialApp(
      title: 'Job Fit',
      debugShowCheckedModeBanner: false,
      theme: appTheme,
      home: const HomePage(),
    );
  }
}
