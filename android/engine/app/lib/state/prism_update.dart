import 'dart:async';
import 'dart:io';

import 'package:clock/clock.dart';
import 'package:flutter/services.dart';
import 'package:flutter/widgets.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:path_provider/path_provider.dart';
import 'package:shared_preferences/shared_preferences.dart';

import '../prism/update_feed.dart';
import '../update/version.dart';
import 'app_info.dart';

final prismFeedProvider = Provider((ref) => PrismUpdateFeed());
final prismUpdateProvider = NotifierProvider<PrismUpdateController, PrismUpdateState>(PrismUpdateController.new);

enum PrismUpdateStep {
  idle,
  checking,
  downloading,
  verifying,
  ready,
  opening,
  permission,
  invalid,
  failed,
  unavailable,
  settingsFailed,
}

enum PrismCheck { skipped, current, offer, failed }

class PrismUpdateState {
  const PrismUpdateState(
    this.current, {
    this.automatic = true,
    this.release,
    this.step = PrismUpdateStep.idle,
    this.progress = 0,
  });
  final AppVersion current;
  final bool automatic;
  final PrismRelease? release;
  final PrismUpdateStep step;
  final double progress;

  bool get busy => switch (step) {
    PrismUpdateStep.checking ||
    PrismUpdateStep.downloading ||
    PrismUpdateStep.verifying ||
    PrismUpdateStep.opening => true,
    _ => false,
  };

  bool get verified => switch (step) {
    PrismUpdateStep.ready ||
    PrismUpdateStep.permission ||
    PrismUpdateStep.settingsFailed ||
    PrismUpdateStep.unavailable => true,
    _ => false,
  };
}

bool get updateForeground => WidgetsBinding.instance.lifecycleState == AppLifecycleState.resumed;

class PrismUpdateController extends Notifier<PrismUpdateState> {
  static const _channel = MethodChannel('prism/update');
  static const _enabled = 'prism.update.automatic';
  static const _attempt = 'prism.update.lastAttempt';
  static const _interval = Duration(hours: 6);
  late final Future<void> ready;
  SharedPreferences? _prefs;
  AppVersion? _installed;
  bool presenting = false;

  @override
  PrismUpdateState build() {
    ready = _load();
    return PrismUpdateState(AppVersion.tryParse(AppInfo.version)!);
  }

  Future<void> _load() async {
    try {
      _prefs = await SharedPreferences.getInstance();
    } catch (_) {
      // Manual checks can work without storage. Automatic checks require a durable throttle.
    }
    await _readInstalled();
    if (!ref.mounted) return;
    state = PrismUpdateState(_installed ?? state.current, automatic: _prefs?.get(_enabled) != false);
  }

  Future<void> _readInstalled() async {
    try {
      final info = await _channel.invokeMapMethod<String, Object?>('info');
      if (info case {'abi': 'arm64', 'versionName': String name, 'versionCode': int build} when build > 0) {
        _installed = AppVersion.tryParse(name)?.withBuild(build);
      }
    } on Exception {
      // The display version alone must never authorize an update.
    }
  }

  void _set(PrismUpdateStep step, {double progress = 0, bool? automatic}) {
    state = PrismUpdateState(
      _installed ?? state.current,
      automatic: automatic ?? state.automatic,
      step: step,
      release: state.release,
      progress: progress,
    );
  }

  Future<bool> setAutomatic(bool enabled) async {
    await ready;
    try {
      if (await _prefs?.setBool(_enabled, enabled) != true || !ref.mounted) return false;
      _set(state.step, progress: state.progress, automatic: enabled);
      return true;
    } on Exception {
      return false;
    }
  }

  Future<PrismCheck> check({required bool automatic}) async {
    await ready;
    if (!ref.mounted || !updateForeground || presenting || state.busy) return PrismCheck.skipped;
    final prefs = _prefs;
    final now = clock.now().millisecondsSinceEpoch;
    if (automatic) {
      if (!state.automatic || prefs == null) return PrismCheck.skipped;
      final last = prefs.get(_attempt);
      if (last is int && now - last < _interval.inMilliseconds) return PrismCheck.skipped;
    }
    final previous = state.step;
    _set(PrismUpdateStep.checking);
    try {
      // A manual check during the launch delay also defers the next automatic prompt.
      try {
        final saved = await prefs?.setInt(_attempt, now);
        if (automatic && saved != true) return PrismCheck.skipped;
      } on Exception {
        if (automatic) return PrismCheck.skipped;
      }
      if (_installed == null) await _readInstalled();
      if (_installed == null) return PrismCheck.failed;
      if (!ref.mounted || !updateForeground || (automatic && !state.automatic)) return PrismCheck.skipped;
      final release = await ref.read(prismFeedProvider).check();
      if (!ref.mounted || (automatic && !state.automatic)) return PrismCheck.skipped;
      final offer = release.newerThan(_installed!);
      final old = state.release;
      final retained =
          old != null && old.digest == release.digest && old.size == release.size && old.version == release.version;
      state = PrismUpdateState(
        _installed!,
        automatic: state.automatic,
        release: offer ? release : null,
        step: offer && retained ? previous : PrismUpdateStep.idle,
      );
      return offer ? PrismCheck.offer : PrismCheck.current;
    } catch (_) {
      return PrismCheck.failed;
    } finally {
      if (ref.mounted && state.step == PrismUpdateStep.checking) _set(previous);
    }
  }

  Future<String?> _apk(String method, PrismRelease release) => _channel.invokeMethod<String>(method, {
    'sha256': release.digest,
    'version': release.version.name,
    'build': release.version.build,
    'size': release.size,
  });

  Future<void> download() async {
    final release = state.release;
    if (release == null || !updateForeground || state.busy || state.verified) return;
    _set(PrismUpdateStep.downloading);
    File? file;
    try {
      final cache = await getTemporaryDirectory();
      if (!ref.mounted) return;
      if (!updateForeground) {
        _set(PrismUpdateStep.idle);
        return;
      }
      file = await ref.read(prismFeedProvider).download(release, cache, (progress) {
        if (ref.mounted && (progress - state.progress >= 0.005 || progress == 1)) {
          _set(PrismUpdateStep.downloading, progress: progress);
        }
      });
      if (!ref.mounted) return;
      _set(PrismUpdateStep.verifying);
      if (await _apk('verify', release) != 'verified') throw const FormatException();
      if (ref.mounted) _set(PrismUpdateStep.ready);
    } catch (error) {
      if (file != null) {
        try {
          await file.delete();
        } on FileSystemException {
          // The system may already have evicted this private cache file.
        }
      }
      if (ref.mounted) {
        _set(error is FormatException || file != null ? PrismUpdateStep.invalid : PrismUpdateStep.failed);
      }
    }
  }

  Future<void> install() async {
    if (!state.verified || !updateForeground) return;
    _set(PrismUpdateStep.opening);
    try {
      final result = await _apk('open', state.release!);
      if (!ref.mounted) return;
      _set(switch (result) {
        'opened' => PrismUpdateStep.ready,
        'permission' => PrismUpdateStep.permission,
        'invalid' => PrismUpdateStep.invalid,
        _ => PrismUpdateStep.unavailable,
      });
    } on Exception {
      if (ref.mounted) _set(PrismUpdateStep.unavailable);
    }
  }

  Future<void> settings() async {
    if (!updateForeground || state.step != PrismUpdateStep.permission) return;
    _set(PrismUpdateStep.opening);
    try {
      final opened = await _channel.invokeMethod<bool>('settings');
      if (ref.mounted) _set(opened == true ? PrismUpdateStep.ready : PrismUpdateStep.settingsFailed);
    } on Exception {
      if (ref.mounted) _set(PrismUpdateStep.settingsFailed);
    }
  }
}
