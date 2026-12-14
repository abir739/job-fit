import 'dart:io';

import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';

/// Tests draw text as gray boxes by default. Loads Roboto and the Material
/// icons that ship with the Flutter SDK, so goldens look like the real app.
Future<void> loadAppFonts() async {
  final dir =
      '${Platform.environment['FLUTTER_ROOT']}/bin/cache/artifacts/material_fonts';

  if (!Directory(dir).existsSync()) {
    throw StateError(
      'Fonts not found in $dir. Run: flutter precache --universal',
    );
  }

  Future<void> load(String family, List<String> files) async {
    final loader = FontLoader(family);
    for (final file in files) {
      loader.addFont(
        File('$dir/$file').readAsBytes().then(ByteData.sublistView),
      );
    }
    await loader.load();
  }

  await load('Roboto', [
    'Roboto-Regular.ttf',
    'Roboto-Medium.ttf',
    'Roboto-Bold.ttf',
  ]);
  await load('MaterialIcons', ['MaterialIcons-Regular.otf']);
}

/// Phone screen, 1 logical pixel = 1 image pixel.
void usePhoneSize(WidgetTester tester, {double height = 844}) {
  tester.view.physicalSize = Size(390, height);
  tester.view.devicePixelRatio = 1;
  addTearDown(tester.view.reset);
}
