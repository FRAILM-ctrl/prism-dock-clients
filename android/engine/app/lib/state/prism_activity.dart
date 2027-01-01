import 'dart:async';
import 'dart:convert';
import 'dart:math';

import 'package:clock/clock.dart';
import 'package:crypto/crypto.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:http/http.dart' as http;
import 'package:shared_preferences/shared_preferences.dart';

import '../prism/bridge.dart' show prismOrigin;
import '../prism/client_gateway.dart' show clientUri;
import 'android_features.dart';
import 'prism_update.dart';

final prismActivityProvider = NotifierProvider<PrismActivity, bool>(PrismActivity.new);
final activityClientProvider = Provider<http.Client Function()>((ref) => http.Client.new);

String _installation() {
  final random = Random.secure();
  final bytes = List<int>.generate(32, (_) => random.nextInt(256));
  return sha256.convert([...utf8.encode('prism-dock/android/active/v1:'), ...bytes]).toString();
}

/// Installation-wide consent, independent of the selected host and any account.
class PrismActivity extends Notifier<bool> {
  static const _key = 'prism.install.stats.v1';
  static const _interval = Duration(hours: 4);
  late final Future<void> ready;
  SharedPreferences? _prefs;
  String? _digest;
  int _attempted = 0;
  bool _foreground = false;
  bool _sending = false;
  bool _changing = false;
  bool _suspended = false;
  Timer? _timer;
  http.Client? _client;
  Future<bool>? _write;

  @override
  bool build() {
    ref.onDispose(_pause);
    ready = _load();
    return false;
  }

  Future<void> _load() async {
    if (ref.read(operatingSystemProvider) != 'android') return;
    try {
      final prefs = await SharedPreferences.getInstance();
      if (!ref.mounted) return;
      _prefs = prefs;
      final raw = prefs.get(_key);
      if (raw is! String) return;
      if (jsonDecode(raw) case {'enabled': bool enabled, 'installation': String digest, 'attempted': int time}
          when RegExp(r'^[a-f0-9]{64}$').hasMatch(digest) && time >= 0) {
        _digest = digest;
        _attempted = time;
        state = enabled;
      }
    } on Exception {
      // No stored consent means no identifier and no traffic.
    }
  }

  void _pause() {
    _timer?.cancel();
    _client?.close();
    _client = null;
  }

  void foreground(bool visible) {
    _foreground = visible;
    if (!visible) {
      _pause();
    } else {
      unawaited(ready.then((_) => _schedule()));
    }
  }

  bool get _eligible => ref.mounted && _foreground && !_changing && !_suspended && state;

  void _schedule() {
    _timer?.cancel();
    if (!_eligible || _sending) return;
    final elapsed = clock.now().millisecondsSinceEpoch - _attempted;
    if (_attempted == 0 || elapsed < 0 || elapsed >= _interval.inMilliseconds) {
      unawaited(_send());
    } else {
      _timer = Timer(_interval - Duration(milliseconds: elapsed), _schedule);
    }
  }

  Future<bool> _persist(bool enabled) async {
    try {
      return await _prefs!.setString(
        _key,
        jsonEncode({'enabled': enabled, 'installation': _digest, 'attempted': _attempted}),
      );
    } catch (_) {
      return false;
    }
  }

  Future<bool> setEnabled(bool enabled) async {
    await ready;
    if (!ref.mounted || _prefs == null || _changing) return false;
    if (state == enabled) return true;
    _changing = true;
    try {
      if (!enabled) {
        // A failed disk write must not resume traffic in this process.
        _suspended = true;
        _pause();
      }
      await _write;
      if (!ref.mounted) return false;
      _digest ??= _installation();
      final saved = await _persist(enabled);
      if (!ref.mounted) return false;
      if (saved) {
        _suspended = false;
        state = enabled;
      }
      return saved;
    } finally {
      _changing = false;
      _schedule();
    }
  }

  Future<void> _send() async {
    _sending = true;
    _attempted = clock.now().millisecondsSinceEpoch;
    try {
      // Reserve the interval before sending, including failed attempts and app restarts.
      _write = _persist(true);
      if (!await _write! || !_eligible) return;
      await ref.read(prismUpdateProvider.notifier).ready.timeout(const Duration(seconds: 8));
      if (!_eligible) return;
      final version = ref.read(prismUpdateProvider).current.name;
      if (!RegExp(r'^\d+\.\d+\.\d+$').hasMatch(version)) return;
      final request = http.Request('POST', clientUri(prismOrigin, '/stats/active'))
        ..followRedirects = false
        ..headers['content-type'] = 'application/json'
        ..headers['cache-control'] = 'no-store'
        ..body = jsonEncode({'installation': _digest, 'version': version, 'platform': 'android'});
      final client = _client = ref.read(activityClientProvider)();
      final response = await client.send(request).timeout(const Duration(seconds: 8));
      if (response.statusCode != 204 || response.isRedirect) return;
      await response.stream.drain<void>().timeout(const Duration(seconds: 8));
    } catch (_) {
      // Background statistics are optional. No fallback to account transport or automatic retry.
    } finally {
      _write = null;
      _client?.close();
      _client = null;
      _sending = false;
      _schedule();
    }
  }
}
