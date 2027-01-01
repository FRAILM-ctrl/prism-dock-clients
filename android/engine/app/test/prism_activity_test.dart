import 'dart:async';
import 'dart:convert';

import 'package:dsh_app/l10n/l10n.dart';
import 'package:dsh_app/state/android_features.dart';
import 'package:dsh_app/state/prism_activity.dart';
import 'package:dsh_app/ui/prism/activity.dart';
import 'package:dsh_app/ui/theme/theme.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'support/test_fonts.dart';

void main() {
  const key = 'prism.install.stats.v1';
  const installation = '69894c1680509b64507fb0b6d6712b7e0ba733995ca929eaaef02764ea218bfe';
  final requests = <http.Request>[];
  var status = 204;
  var installed = '0.7.10';
  Completer<http.Response>? pending;

  setUp(() {
    SharedPreferences.setMockInitialValues({});
    requests.clear();
    status = 204;
    installed = '0.7.10';
    pending = null;
  });

  Future<void> mount(WidgetTester tester, {bool english = false, String os = 'android'}) async {
    tester.view.physicalSize = const Size(320, 650);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.reset);
    tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
    final locale = english ? AppLocale.en : AppLocale.zhCN;
    AppLocale.use(locale);
    addTearDown(() => AppLocale.use(AppLocale.zhCN));
    tester.binding.defaultBinaryMessenger.setMockMethodCallHandler(const MethodChannel('prism/update'), (call) async {
      if (call.method != 'info') throw UnimplementedError();
      return <String, Object>{'abi': 'arm64', 'versionName': installed, 'versionCode': 26};
    });
    await tester.pumpWidget(
      ProviderScope(
        key: UniqueKey(),
        overrides: [
          operatingSystemProvider.overrideWithValue(os),
          activityClientProvider.overrideWithValue(
            () => MockClient((request) async {
              requests.add(request);
              if (pending case final reply?) return reply.future;
              return http.Response('', status);
            }),
          ),
        ],
        child: MaterialApp(
          locale: locale,
          supportedLocales: AppLocale.supported,
          localizationsDelegates: L10n.localizationsDelegates,
          theme: withTestFonts(buildLightTheme()),
          darkTheme: withTestFonts(buildDarkTheme()),
          themeMode: english ? ThemeMode.dark : ThemeMode.light,
          home: const PrismActivityHost(
            child: Scaffold(body: SafeArea(child: PrismActivityTile())),
          ),
        ),
      ),
    );
    await tester.pumpAndSettle();
  }

  Future<void> tap(WidgetTester tester, Finder target) async {
    await tester.tap(target);
    await tester.pumpAndSettle();
  }

  Future<void> unmount(WidgetTester tester) async {
    await tester.pumpWidget(const SizedBox.shrink());
    await tester.pumpAndSettle();
  }

  testWidgets('default and cancelled opt-in never create a digest or send, confirmed opt-in has exactly three fields', (
    tester,
  ) async {
    await mount(tester);
    final prefs = await SharedPreferences.getInstance();
    expect(find.text('匿名安装统计'), findsOneWidget);
    expect(prefs.containsKey(key), isFalse);
    await tap(tester, find.byType(Switch));
    expect(find.textContaining('不使用硬件指纹'), findsOneWidget);
    await tap(tester, find.text('取消'));
    expect(prefs.containsKey(key), isFalse);
    expect(requests, isEmpty);
    await tap(tester, find.byType(Switch));
    await tap(tester, find.text('启用'));
    expect(requests, hasLength(1));
    final request = requests.single;
    expect(request.method, 'POST');
    expect(request.url.toString(), 'https://shenqivip.com/client-gateway/android/stats/active');
    expect(request.followRedirects, isFalse);
    expect(request.headers.keys.map((s) => s.toLowerCase()), unorderedEquals(['content-type', 'cache-control']));
    final digest = jsonDecode(prefs.getString(key)!)['installation'];
    expect(digest, matches(RegExp(r'^[a-f0-9]{64}$')));
    expect(jsonDecode(request.body), {'installation': digest, 'version': '0.7.10', 'platform': 'android'});
    await tap(tester, find.byType(Switch));
    expect(find.byType(AlertDialog), findsNothing);
    expect(jsonDecode(prefs.getString(key)!)['enabled'], isFalse);
    await tester.pump(const Duration(hours: 6));
    expect(requests, hasLength(1));
    await unmount(tester);
  });

  testWidgets('updates and restarts share an installation, resume is throttled, background does not report', (
    tester,
  ) async {
    SharedPreferences.setMockInitialValues({
      key: jsonEncode({'enabled': true, 'installation': installation, 'attempted': 0}),
    });
    await mount(tester, english: true);
    expect(find.text('Anonymous installation statistics'), findsOneWidget);
    expect(jsonDecode(requests.single.body), {
      'installation': installation,
      'version': '0.7.10',
      'platform': 'android',
    });
    await unmount(tester);
    installed = '0.7.11';
    await mount(tester);
    expect(requests, hasLength(1));
    tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.inactive);
    await tester.pump(const Duration(hours: 5));
    expect(requests, hasLength(1));
    tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
    await tester.pumpAndSettle();
    expect(requests, hasLength(2));
    expect(jsonDecode(requests.last.body), {'installation': installation, 'version': '0.7.11', 'platform': 'android'});
    await unmount(tester);
  });

  testWidgets('unsupported or offline statistics never use a public endpoint and do not loop', (tester) async {
    SharedPreferences.setMockInitialValues({
      key: jsonEncode({'enabled': true, 'installation': installation, 'attempted': 0}),
    });
    status = 404;
    await mount(tester);
    await tester.pump(const Duration(hours: 3));
    expect(requests, hasLength(1));
    pending = Completer<http.Response>();
    await tester.pump(const Duration(hours: 1));
    await tester.pump();
    await tester.pumpAndSettle();
    expect(requests, hasLength(2));
    await tap(tester, find.byType(Switch));
    pending!.complete(http.Response('', 500));
    await tester.pump(const Duration(hours: 8));
    expect(requests, hasLength(2));
    expect(requests.map((r) => r.url.path).toSet(), {'/client-gateway/android/stats/active'});
    await unmount(tester);
  });

  testWidgets('no implicit consent from a corrupt preference or another platform', (tester) async {
    for (final value in <Object>['not-json', '{"enabled":true}', true]) {
      SharedPreferences.setMockInitialValues({key: value});
      await mount(tester);
      expect(tester.widget<Switch>(find.byType(Switch)).value, isFalse);
      await unmount(tester);
    }
    SharedPreferences.setMockInitialValues({
      key: jsonEncode({'enabled': true, 'installation': installation, 'attempted': 0}),
    });
    await mount(tester, os: 'ios');
    expect(requests, isEmpty);
    await unmount(tester);
  });
}
