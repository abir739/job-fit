import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:job_fit/owner/secure_store.dart';

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  const storage = FlutterSecureStorage();

  test('a passphrase saved before is there at startup', () async {
    FlutterSecureStorage.setMockInitialValues({
      'job-fit-owner-key': 'saved passphrase',
    });
    final store = await devicePassphraseStore(storage);
    expect(store.read(), 'saved passphrase');
  });

  test('write and clear reach the keystore', () async {
    FlutterSecureStorage.setMockInitialValues({});
    final store = await devicePassphraseStore(storage);
    expect(store.read(), isNull);

    store.write('new passphrase');
    expect(store.read(), 'new passphrase'); // at once, from memory
    await pumpEventQueue();
    expect(await storage.read(key: 'job-fit-owner-key'), 'new passphrase');

    store.clear();
    expect(store.read(), isNull);
    await pumpEventQueue();
    expect(await storage.read(key: 'job-fit-owner-key'), isNull);
  });

  test('survives an app restart', () async {
    FlutterSecureStorage.setMockInitialValues({});
    (await devicePassphraseStore(storage)).write('kept');
    await pumpEventQueue();
    expect((await devicePassphraseStore(storage)).read(), 'kept');
  });
}
