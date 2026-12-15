import 'package:flutter_test/flutter_test.dart';
import 'package:job_fit/ui/open_link.dart';
import 'package:url_launcher_platform_interface/link.dart';
import 'package:url_launcher_platform_interface/url_launcher_platform_interface.dart';

class _FakeLauncher extends UrlLauncherPlatform {
  _FakeLauncher({this.fails = false});

  final bool fails;
  final opened = <(String, PreferredLaunchMode)>[];

  @override
  LinkDelegate? get linkDelegate => null;

  @override
  Future<bool> launchUrl(String url, LaunchOptions options) async {
    if (fails) throw Exception('no browser');
    opened.add((url, options.mode));
    return true;
  }
}

void main() {
  test('opens the link outside the app (browser, not a web view)', () async {
    final launcher = _FakeLauncher();
    UrlLauncherPlatform.instance = launcher;

    await openLink('https://jobs.example/ad/1');

    expect(launcher.opened, [
      ('https://jobs.example/ad/1', PreferredLaunchMode.externalApplication),
    ]);
  });

  test('a link that cannot be opened never throws', () async {
    UrlLauncherPlatform.instance = _FakeLauncher(fails: true);
    await expectLater(openLink('https://jobs.example/ad/1'), completes);
  });
}
