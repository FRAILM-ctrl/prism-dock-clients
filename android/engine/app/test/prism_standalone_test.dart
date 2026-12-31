import 'package:dsh_app/state/app_info.dart';
import 'package:dsh_app/ui/shell/brand_mark.dart';
import 'package:dsh_app/links/page_links.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

void main() {
  test('Prism Dock standalone identity and built-in routes', () {
    expect(AppInfo.name, 'Prism Dock');
    expect(AppInfo.wordmark, AppInfo.name);
    expect(AppInfo.version, '0.7.10+26');
    for (final route in ['workspaces', 'plugins', 'agent-team', 'schedules']) {
      expect(pageLinkId(Uri.parse('dshgo://open/$route')), route);
    }
  });
  for (final brightness in Brightness.values) {
    testWidgets('Prism Dock wordmark at 320dp $brightness', (tester) async {
      tester.view.physicalSize = const Size(320, 640);
      tester.view.devicePixelRatio = 1;
      addTearDown(tester.view.resetPhysicalSize);
      addTearDown(tester.view.resetDevicePixelRatio);
      await tester.pumpWidget(
        MaterialApp(
          theme: ThemeData(brightness: brightness),
          home: const Scaffold(
            body: Center(
              child: Column(
                mainAxisSize: MainAxisSize.min,
                children: [BrandMark(tile: true, size: 72), BrandLockup(height: 19)],
              ),
            ),
          ),
        ),
      );
      expect(find.text('Prism Dock'), findsOneWidget);
      expect(find.byType(BrandMark), findsNWidgets(2));
      expect(tester.takeException(), isNull);
    });
  }
}
