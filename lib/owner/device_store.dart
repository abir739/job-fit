// Where this device keeps the passphrase: localStorage on web,
// the system keystore (flutter_secure_storage) on Android.
export 'secure_store.dart'
    if (dart.library.js_interop) 'browser_store_web.dart';
