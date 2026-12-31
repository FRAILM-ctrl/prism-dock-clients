import 'dart:async';
import 'dart:io';

import 'package:dsh_app/l10n/l10n.dart';
import 'package:dsh_app/prism/update_feed.dart';
import 'package:dsh_app/runtime/runtime_bridge.dart';
import 'package:dsh_app/runtime/runtime_state.dart';
import 'package:dsh_app/state/android_features.dart';
import 'package:dsh_app/state/prism_update.dart';
import 'package:dsh_app/state/settings_state.dart';
import 'package:dsh_app/state/update_state.dart';
import 'package:dsh_app/ui/prism/update.dart';
import 'package:dsh_app/ui/settings/about_page.dart';
import 'package:dsh_app/ui/shell/root_gate.dart';
import 'package:dsh_app/ui/theme/theme.dart';
import 'package:dsh_app/ui/update/update_sheet.dart' show checkForUpdates;
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';

import '../shell/golden_harness.dart';
import 'prism_fixture.dart';

class _Download extends Fake implements File {
  bool removed = false;

  @override
  Future<File> delete({bool recursive = false}) async {
    removed = true;
    return this;
  }
}

class _Feed extends PrismUpdateFeed {
  _Feed(this.release);
  final PrismRelease release;
  final file = _Download();
  int checks = 0, downloads = 0;
  bool offline = false;
  Completer<void>? wait;
  Completer<void>? transfer;

  @override
  Future<PrismRelease> check() async {
    checks++;
    await wait?.future;
    if (offline) throw const SocketException('offline');
    return release;
  }

  @override
  Future<File> download(PrismRelease release, Directory cache, void Function(double) progress) async {
    downloads++;
    progress(0.5);
    await transfer?.future;
    if (offline) throw const SocketException('offline');
    return file;
  }
}

void main() {
  late PrismRelease release;
  late _Feed feed;
  late List<String> calls;
  late String verification, open;
  late Map<String, Object> installed;
  late Directory cache;

  setUpAll(() async {
    final signer = await TestSigner.create();
    release = await PrismRelease.verify(await signer.manifest(), signer.publicKey);
    cache = await Directory.systemTemp.createTemp('prism_ui_');
  });
  tearDownAll(() async => cache.delete(recursive: true));

  setUp(() {
    SharedPreferences.setMockInitialValues({});
    feed = _Feed(release);
    calls = [];
    verification = 'verified';
    open = 'opened';
    installed = {'abi': 'arm64', 'versionName': '0.7.9', 'versionCode': 25};
  });

  Future<PrismUpdateController> mount(
    WidgetTester tester, {
    bool about = false,
    bool chat = false,
    bool english = false,
  }) async {
    tester.view.physicalSize = const Size(320, 640);
    tester.view.devicePixelRatio = 1;
    tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
    addTearDown(tester.view.reset);
    addTearDown(() => AppLocale.use(AppLocale.zhCN));
    final locale = english ? AppLocale.en : AppLocale.zhCN;
    AppLocale.use(locale);
    final messenger = tester.binding.defaultBinaryMessenger;
    messenger.setMockMethodCallHandler(
      const MethodChannel('plugins.flutter.io/path_provider'),
      (call) async => cache.path,
    );
    messenger.setMockMethodCallHandler(const MethodChannel('prism/update'), (call) async {
      calls.add(call.method);
      if (call.method == 'info') return installed;
      if (call.method == 'settings') return true;
      expect(call.arguments, {'sha256': release.digest, 'version': '0.7.10', 'build': 26, 'size': 5});
      return call.method == 'verify' ? verification : open;
    });
    await tester.pumpWidget(
      ProviderScope(
        overrides: [
          operatingSystemProvider.overrideWithValue('android'),
          prismFeedProvider.overrideWithValue(feed),
          appUpdateProvider.overrideWith(() => throw StateError('Upstream controller reached')),
        ],
        child: MaterialApp(
          locale: locale,
          supportedLocales: AppLocale.supported,
          localizationsDelegates: L10n.localizationsDelegates,
          theme: buildLightTheme(),
          darkTheme: buildDarkTheme(),
          themeMode: english ? ThemeMode.dark : ThemeMode.light,
          home: PrismUpdateHost(
            child: about
                ? const AboutPage()
                : Scaffold(
                    body: chat
                        ? Consumer(
                            builder: (context, ref, _) =>
                                TextButton(onPressed: () => checkForUpdates(context, ref), child: const Text('chat')),
                          )
                        : const PrismUpdateTiles(),
                  ),
          ),
        ),
      ),
    );
    await tester.pumpAndSettle();
    return ProviderScope.containerOf(
      tester.element(find.byType(PrismUpdateHost)),
      listen: false,
    ).read(prismUpdateProvider.notifier);
  }

  Future<void> tap(WidgetTester tester, String label) async {
    final text = find.text(label);
    await tester.ensureVisible(text);
    await tester.tap(text);
    await tester.pumpAndSettle();
  }

  Future<void> resume(WidgetTester tester) async {
    tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.inactive);
    tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
    await tester.pumpAndSettle();
  }

  testWidgets('Android RootGate mounts one delayed offer after setup without holding up home', (tester) async {
    tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
    tester.binding.defaultBinaryMessenger.setMockMethodCallHandler(
      const MethodChannel('prism/update'),
      (call) async => installed,
    );
    const status = RuntimeStatus(phase: RuntimePhase.installed, bundledVersion: 'r1', installedVersion: 'r1');
    await tester.pumpWidget(
      goldenApp(
        home: const RootGate(home: Scaffold(body: Text('home'))),
        brightness: Brightness.light,
        overrides: [
          operatingSystemProvider.overrideWithValue('android'),
          prismFeedProvider.overrideWithValue(feed),
          localRuntimeProvider.overrideWith(() => FakeRuntime(const LocalRuntimeState(loaded: true, status: status))),
          settingsProvider.overrideWith(
            () => FakeSettings(const AppSettings(loaded: true, apiKey: 'sample', autoStartLocal: false)),
          ),
        ],
      ),
    );
    await tester.pump();
    expect(find.text('home'), findsOneWidget);
    expect(find.byType(PrismUpdateHost), findsOneWidget);
    expect(feed.checks, 0);
    await tester.pump(const Duration(seconds: 6));
    await tester.pumpAndSettle();
    expect(feed.checks, 1);
    expect(find.text('发现新版本'), findsOneWidget);
    expect(feed.downloads, 0);
  });

  testWidgets('Android About reads installed version, defers and checks manually without upstream', (tester) async {
    await mount(tester, about: true);
    expect(find.text('0.7.9 (25)'), findsOneWidget);
    await tap(tester, '检查更新');
    expect(find.text('修复连接问题'), findsOneWidget);
    expect(find.textContaining('0.7.10 (26) · 5 B'), findsOneWidget);
    await tap(tester, '稍后');
    await tap(tester, '检查更新');
    expect(feed.checks, 2);
    expect(feed.downloads, 0);
    expect(calls, ['info']);
    expect(tester.takeException(), isNull);
  });

  testWidgets('delayed check and foreground resume use the six hour attempt interval even offline', (tester) async {
    feed.offline = true;
    await mount(tester);
    await resume(tester);
    await tester.pump(const Duration(seconds: 4));
    expect(feed.checks, 0);
    await tester.pump(const Duration(seconds: 2));
    await tester.pumpAndSettle();
    expect(feed.checks, 1);
    expect(find.byType(SnackBar), findsNothing);
    expect(find.byType(AlertDialog), findsNothing);
    feed.offline = false;
    await tester.pump(const Duration(hours: 5, minutes: 59));
    await resume(tester);
    expect(feed.checks, 1);
    await tester.pump(const Duration(minutes: 1));
    await resume(tester);
    expect(feed.checks, 2);
    expect(find.text('发现新版本'), findsOneWidget);
    await tap(tester, '稍后');
    await resume(tester);
    expect(feed.downloads, 0);
    expect(feed.checks, 2);
    await tap(tester, '检查更新');
    expect(feed.checks, 3);
  });

  testWidgets('automatic toggle persists and never disables manual checks', (tester) async {
    await mount(tester);
    await tap(tester, '自动检查更新');
    await tester.pump(const Duration(seconds: 7));
    expect(feed.checks, 0);
    expect((await SharedPreferences.getInstance()).getBool('prism.update.automatic'), isFalse);
    await tap(tester, '检查更新');
    expect(feed.checks, 1);
  });

  testWidgets('manual attempt before launch survives a new provider scope and suppresses duplicate alerts', (
    tester,
  ) async {
    await mount(tester);
    await tap(tester, '检查更新');
    await tap(tester, '稍后');
    await tester.pumpWidget(const SizedBox.shrink());
    await mount(tester);
    await tester.pump(const Duration(seconds: 7));
    await resume(tester);
    expect(feed.checks, 1);
    expect(find.byType(AlertDialog), findsNothing);
    await tap(tester, '检查更新');
    expect(feed.checks, 2);
  });

  testWidgets('only confirmed foreground download, progress, verified package and separate system prompt', (
    tester,
  ) async {
    final controller = await mount(tester);
    await tap(tester, '检查更新');
    tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.inactive);
    await controller.download();
    expect(feed.downloads, 0);
    tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
    feed.transfer = Completer<void>();
    await tester.tap(find.text('确认下载'));
    await tester.pump();
    for (final panel in [AlertDialog, PrismUpdateTiles]) {
      expect(find.descendant(of: find.byType(panel), matching: find.text('下载中 50%')), findsOneWidget);
    }
    expect(find.text('安装'), findsNothing);
    await controller.download();
    await controller.install();
    expect(calls, ['info']);
    feed.transfer!.complete();
    await tester.pumpAndSettle();
    expect(feed.downloads, 1);
    expect(calls, ['info', 'verify']);
    expect(find.text('校验通过，可以安装了。'), findsOneWidget);
    await tap(tester, '稍后');
    await tap(tester, '查看更新');
    open = 'permission';
    await tap(tester, '安装');
    expect(find.textContaining('安装未知应用'), findsOneWidget);
    await tap(tester, '打开设置');
    open = 'opened';
    await resume(tester);
    expect(calls, ['info', 'verify', 'open', 'settings']);
    await tap(tester, '安装');
    expect(calls, ['info', 'verify', 'open', 'settings', 'open']);
    expect(find.byType(AlertDialog), findsOneWidget);
    expect(feed.downloads, 1);
  });

  testWidgets('failed download requires confirmation again and failed inspection blocks install', (tester) async {
    final controller = await mount(tester);
    await tap(tester, '检查更新');
    feed.offline = true;
    await tap(tester, '确认下载');
    expect(find.textContaining('下载失败'), findsOneWidget);
    expect(feed.downloads, 1);
    feed.offline = false;
    verification = 'invalid';
    await tap(tester, '确认下载');
    await controller.install();
    expect(find.text('安装包校验没通过'), findsOneWidget);
    expect(feed.file.removed, isTrue);
    expect(find.text('安装'), findsNothing);
    expect(calls, ['info', 'verify']);
  });

  testWidgets('English chat shortcut uses the same feed and does not trust a stale cached file', (tester) async {
    open = 'invalid';
    await mount(tester, chat: true, english: true);
    await tap(tester, 'chat');
    await tap(tester, 'Confirm download');
    await tap(tester, 'Install');
    expect(find.text('Install'), findsNothing);
    expect(calls, ['info', 'verify', 'open']);
    expect(feed.checks, 1);
  });

  testWidgets('background completion cannot interrupt another route or trigger download', (tester) async {
    feed.wait = Completer<void>();
    final controller = await mount(tester);
    await tester.pump(const Duration(seconds: 7));
    expect(await controller.check(automatic: false), PrismCheck.skipped);
    tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.inactive);
    feed.wait!.complete();
    await tester.pumpAndSettle();
    await resume(tester);
    expect(feed.checks, 1);
    expect(find.byType(AlertDialog), findsNothing);
    expect(feed.downloads, 0);
  });

  testWidgets('no update when the signed build is already installed', (tester) async {
    installed['versionCode'] = 26;
    installed['versionName'] = '0.7.10';
    final controller = await mount(tester);
    expect(await controller.check(automatic: false), PrismCheck.current);
    expect(feed.downloads, 0);
    expect(find.byType(AlertDialog), findsNothing);
  });

  testWidgets('missing Android build cannot be replaced with a display version', (tester) async {
    installed.clear();
    await mount(tester);
    await tap(tester, '检查更新');
    expect(find.text('暂时检查不了更新，稍后再试'), findsOneWidget);
    expect(feed.checks, 0);
  });
}
