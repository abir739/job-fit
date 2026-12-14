// Runs the tests in integration_test/ in a real browser:
// flutter drive --driver=test_driver/integration_test.dart \
//   --target=integration_test/main_flow_test.dart -d web-server
import 'package:integration_test/integration_test_driver.dart';

Future<void> main() => integrationDriver();
