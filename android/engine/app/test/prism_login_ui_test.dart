import 'package:dsh_app/l10n/l10n.dart';
import 'package:dsh_app/ui/account/account_page.dart';
import 'package:flutter/material.dart';
import 'package:dsh_app/prism/controller.dart';
import 'package:dsh_app/secrets/secure_storage.dart';
import 'package:dsh_app/state/providers_state.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

class _Vault extends AppSecureStorage {
  @override
  Future<String?> read({required String key}) async => null;
}

void main() {
  testWidgets('account page switches login methods without retaining the password', (tester) async {
    AppLocale.use(AppLocale.zhCN);
    tester.view.physicalSize = const Size(320, 568);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.reset);
    await tester.pumpWidget(
      ProviderScope(
        overrides: [prismVaultProvider.overrideWithValue(_Vault()), providerBackendProvider.overrideWithValue(null)],
        child: MaterialApp(
          locale: AppLocale.zhCN,
          supportedLocales: AppLocale.supported,
          localizationsDelegates: L10n.localizationsDelegates,
          home: const AccountPage(),
        ),
      ),
    );
    await tester.pumpAndSettle();
    expect(find.textContaining('DeepSeek'), findsNothing);
    expect(find.byType(TextField), findsNWidgets(2));
    await tester.enterText(find.byType(TextField).last, 'example-password');
    await tester.ensureVisible(find.text('使用 API Key'));
    await tester.tap(find.text('使用 API Key'));
    await tester.pumpAndSettle();
    expect(find.byType(TextField), findsOneWidget);
    expect(tester.widget<TextField>(find.byType(TextField)).controller!.text, isEmpty);
    expect(find.text('Prism Dock API Key'), findsOneWidget);
    expect(tester.takeException(), isNull);
  });
}
