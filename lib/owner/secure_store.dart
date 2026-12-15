import 'dart:async';

import 'package:flutter_secure_storage/flutter_secure_storage.dart';

import 'passphrase_store.dart';

const _key = 'job-fit-owner-key';

/// The passphrase in the Android keystore, read once at startup.
/// If the keystore can't be used, the app falls back to memory only.
Future<PassphraseStore> devicePassphraseStore([
  FlutterSecureStorage storage = const FlutterSecureStorage(),
]) async {
  try {
    return SecurePassphraseStore._(storage, await storage.read(key: _key));
  } catch (_) {
    return MemoryPassphraseStore();
  }
}

/// Reads come from memory (the store is sync); writes go to the keystore
/// in the background.
class SecurePassphraseStore implements PassphraseStore {
  SecurePassphraseStore._(this._storage, this._value);

  final FlutterSecureStorage _storage;
  String? _value;

  @override
  String? read() => _value;

  @override
  void write(String passphrase) {
    _value = passphrase;
    unawaited(_storage.write(key: _key, value: passphrase).catchError((_) {}));
  }

  @override
  void clear() {
    _value = null;
    unawaited(_storage.delete(key: _key).catchError((_) {}));
  }
}
