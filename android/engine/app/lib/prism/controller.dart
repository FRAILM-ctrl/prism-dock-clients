import 'dart:async';

import 'package:flutter/widgets.dart' show AppLifecycleListener;

import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:dsh_client/dsh_client.dart' show ModelSelection, ModelCatalog;
import 'package:http/http.dart' as http;

import '../secrets/secure_storage.dart';
import '../state/providers_state.dart';
import '../state/models_state.dart';
import 'account.dart';
import 'account_route.dart';
import 'bridge.dart';
import 'gateway.dart';
import 'media_api.dart';
import 'media_jobs.dart';

const _slot = 'prism.site.auth.v1';
final prismVaultProvider = Provider((ref) => const AppSecureStorage());
final prismClientProvider = Provider<http.Client Function()>((ref) => http.Client.new);
final prismProvider = NotifierProvider<PrismController, PrismState>(PrismController.new);

class PrismState {
  const PrismState({
    this.name,
    this.busy = false,
    this.ready = false,
    this.message,
    this.models = 0,
    this.account = false,
  });
  final String? name, message;
  final bool busy, ready, account;
  final int models;
  bool get connected => name != null;
  String get subtitle =>
      message ??
      (busy
          ? '正在连接…'
          : !connected
          ? '使用网站账号或网站 API Key'
          : account && models == 0
          ? '已登录，可前往图像与视频创作'
          : ready
          ? '已连接本机 · $models 个模型'
          : '等待本机引擎连接');
}

class PrismController extends Notifier<PrismState> {
  late final AccountApi _auth;
  late final AppSecureStorage _vault;
  PrismAccess? _access;
  PrismBridge? get localRelay => _bridge;
  bool get accountRouted => _access?.routeKey != null && _bridge != null;
  int get aliasCount => _bridge?.models.where((m) => m.id.contains('@')).length ?? 0;
  String? _routeIssue;
  StudioJobs? _studio;
  StudioJobs? get studio {
    final access = _access;
    if (access == null || access.session == null || (access.expired && !access.session!.canRefresh)) return null;
    final generation = _change;
    return _studio ??= StudioJobs(
      StudioApi(
        access,
        ref.read(prismClientProvider)(),
        currentAccess: () async {
          if (!ref.mounted || generation != _change) throw const Notice('账号已切换。');
          return _freshAccess();
        },
      ),
    );
  }

  void _dropStudio() {
    _studio?.dispose();
    _studio = null;
  }

  PrismBridge? _bridge;
  Timer? _expiry;
  Future<PrismAccess>? _renewal;
  Future<void> _storage = Future.value();
  bool _retryRestore = false;

  // Serialize writes and clears so a rotation already writing to secure storage
  // cannot resurrect credentials after sign-out.
  Future<void> _save(PrismAccess? access) {
    final value = access?.encode();
    final operation = _storage.then(
      (_) => value == null ? _vault.delete(key: _slot) : _vault.write(key: _slot, value: value),
    );
    _storage = operation.catchError((Object _) {});
    return operation;
  }

  void _schedule(PrismAccess current, {bool retry = false}) {
    _expiry?.cancel();
    final session = current.session;
    if (session == null || session.expiresAt == null) return;
    final now = DateTime.now().millisecondsSinceEpoch ~/ 1000;
    final remaining = session.expiresAt! - now;
    var delay = retry
        ? 60
        : session.canRefresh
        ? (remaining > 60 ? remaining - 60 : 10)
        : remaining;
    if (session.sessionUntil case final int end) {
      if (delay > end - now) delay = end - now;
    }
    _expiry = Timer(Duration(seconds: delay < 0 ? 0 : delay), () {
      if (ref.mounted && identical(current, _access)) unawaited(_resume());
    });
  }

  Future<void> _resume() async {
    final current = _access;
    if (!ref.mounted || current == null) return;
    if (_working) {
      _expiry?.cancel();
      _expiry = Timer(const Duration(seconds: 10), () {
        if (ref.mounted && identical(_access, current)) unawaited(_resume());
      });
      return;
    }
    if (_retryRestore) {
      await refresh();
      return;
    }
    try {
      await _freshAccess();
    } catch (_) {
      /* _rotate schedules transient retries. */
    }
  }

  Future<PrismAccess> _freshAccess({bool force = false}) async {
    final pending = _renewal;
    if (pending != null) return pending;
    final active = _access;
    if (active == null) throw const Notice('请重新登录。');
    final session = active.session;
    if (session == null) return active;
    if (!session.canRefresh && session.expired) {
      await logout(expired: true);
      throw const Notice('登录已过期，请重新登录。');
    }
    if (!session.canRefresh || (!force && !session.needsRefresh)) {
      _schedule(active);
      return active;
    }
    final task = _rotate(active);
    _renewal = task;
    try {
      return await task;
    } finally {
      if (identical(_renewal, task)) _renewal = null;
    }
  }

  Future<PrismAccess> _rotate(PrismAccess active) async {
    final generation = _change;
    bool current() => ref.mounted && generation == _change;
    try {
      final renewed = await _auth.renew(active.session!);
      if (!current() || !identical(active, _access)) throw const Notice('账号已切换。');
      final next = PrismAccess.account(renewed, routeKey: active.routeKey, device: active.device);
      _access = next;
      _schedule(next);
      await _save(next);
      if (!current()) throw const Notice('账号已切换。');
      _publish();
      return next;
    } catch (e) {
      if (!current()) rethrow;
      if (e is Notice && e.statusCode == 401) {
        await logout(expired: true);
      } else {
        _schedule(_access!, retry: true);
        _publish('登录续期暂未完成，请检查网络，稍后会再试。');
      }
      rethrow;
    }
  }

  Future<void> _queue = Future.value();
  bool _working = false;
  bool _ready = false;
  int _change = 0;

  @override
  PrismState build() {
    _vault = ref.read(prismVaultProvider);
    _auth = AccountApi(prismOrigin, client: ref.read(prismClientProvider)());
    final lifecycle = AppLifecycleListener(onResume: () => unawaited(_resume()));
    ref.onDispose(() {
      lifecycle.dispose();
      _dropStudio();
      _bridge?.close();
      _expiry?.cancel();
      _auth.close();
    });
    ref.listen(providerBackendProvider, (_, next) {
      if (_bridge == null) return;
      _ready = false;
      _publish();
      _sync(next);
    });
    Future.microtask(_restore);
    return const PrismState(busy: true);
  }

  void _publish([String? message]) {
    if (!ref.mounted) return;
    state = PrismState(
      name: _access == null ? null : _access!.session?.name ?? 'Prism Dock · API Key',
      account: _access?.session != null,
      models: _bridge?.models.length ?? 0,
      ready: _ready,
      busy: _working,
      message: message ?? (_working ? null : _routeIssue),
    );
  }

  void _sync(ProviderBackend? backend) {
    final bridge = _bridge;
    if (backend == null || !backend.isLocal) return;
    _queue = _queue.then((_) async {
      if (!ref.mounted || !identical(bridge, _bridge) || !identical(ref.read(providerBackendProvider), backend)) return;
      try {
        await PrismBridge.sync(backend, bridge);
        if (!ref.mounted || !identical(bridge, _bridge) || !identical(ref.read(providerBackendProvider), backend)) {
          return;
        }
        if (bridge != null) {
          _ready = bridge.models.isNotEmpty;
          _publish(_ready || _access?.session != null && bridge.models.isEmpty ? null : '暂无适配本机引擎的模型。');
        }
      } catch (_) {
        if (ref.mounted && identical(bridge, _bridge) && bridge != null) _publish('已登录，本机模型配置未完成，请刷新。');
      } finally {
        if (ref.mounted) {
          ref.invalidate(customProvidersProvider);
          ref.invalidate(modelCatalogProvider);
        }
      }
    });
  }

  Future<void> _restore() async {
    if (!ref.mounted) return;
    final generation = _change;
    _working = true;
    try {
      final saved = await _vault.read(key: _slot);
      if (!ref.mounted || generation != _change) return;
      if (saved != null) {
        final value = PrismAccess.restore(saved);
        if (value == null) throw const Notice('登录已过期，请重新登录。', statusCode: 401);
        if (value.session == null) {
          await _activate(value, persist: false);
        } else {
          _access = value;
          _retryRestore = true;
          await _refreshRoutes();
        }
        if (!ref.mounted || generation != _change) return;
      }
      _working = false;
      _publish();
    } catch (e) {
      if (ref.mounted && generation == _change) await _error(e);
    }
  }

  Future<void> _error(Object error) async {
    if (!ref.mounted) return;
    var message = error is Notice ? error.text : '连接未完成，请检查网络和本机安全存储后重试。';
    if (error is Notice && error.statusCode == 401) {
      _disconnect();
      try {
        await _save(null);
      } catch (_) {
        message = '请在系统设置中检查应用安全存储。';
      }
    }
    _working = false;
    _publish(message);
  }

  Future<void> _activate(PrismAccess access, {required bool persist}) async {
    final generation = _change;
    bool current() => ref.mounted && generation == _change;
    final client = ref.read(prismClientProvider)();
    final previousId = access.routeKey;
    PrismBridge? next;
    String? issue;
    try {
      try {
        if (access.session != null) {
          access = await AccountRoute(access, client, current: current).resolve();
          persist = persist || previousId != access.routeKey;
        }
        if (!current()) return;
        final relay = access.relayAccess();
        if (!current()) return;
        final List<Model> models;
        try {
          models = await relay.catalog(client);
        } on Notice catch (e) {
          // A revoked relay key is not an expired website login.
          if (access.session != null && e.statusCode == 401) throw const Notice('客户端授权已失效，请检查网站授权或重新登录。');
          rethrow;
        }
        if (!current()) return;
        final bridge = PrismBridge(relay, models, () {
          if (!current() || !identical(_bridge, next)) return;
          if (access.session == null) {
            unawaited(logout(expired: true));
            return;
          }
          _bridge?.close();
          _bridge = null;
          _ready = false;
          _dropStudio();
          _routeIssue = '客户端授权已失效，请检查网站授权或重新登录。';
          _publish();
          _sync(ref.read(providerBackendProvider));
        }, client: ref.read(prismClientProvider)());
        next = bridge;
        if (bridge.models.isEmpty && (access.session == null || models.isNotEmpty)) {
          throw const Notice('网站没有授权本机支持的模型，请检查模型权限。');
        }
        await bridge.start();
      } catch (e) {
        if (!current()) return;
        if (access.session == null || e is Notice && e.statusCode == 401) rethrow;
        next?.close();
        next = null;
        issue = e is Notice ? e.text : '已登录，账号线路暂时不可用，请刷新网站模型。';
      } finally {
        client.close();
      }
      if (!current()) return;
      if (persist) await _save(access);
      if (!current()) return;
      if (access.expired && access.session?.canRefresh != true) throw const Notice('登录已过期，请重新登录。', statusCode: 401);
      _expiry?.cancel();
      if (!identical(_access?.session, access.session) || _access?.routeKey != access.routeKey || issue != null) {
        _dropStudio();
      }
      _bridge?.close();
      _bridge = next;
      _routeIssue = issue;
      _access = access;
      _ready = false;
      _retryRestore = false;
      _schedule(access);
      _sync(ref.read(providerBackendProvider));
    } finally {
      if (!identical(_bridge, next)) next?.close();
    }
  }

  Future<bool> login(String user, String secret, Future<String?> Function() askCode, {bool key = false}) async {
    if (state.busy || state.connected) return false;
    _working = true;
    _publish();
    final generation = _change;
    AccountSession? session;
    try {
      if (!key) {
        session = await _auth.login(user, secret, askCode);
        if (session == null) {
          _working = false;
          _publish();
          return false;
        }
      }
      if (!ref.mounted || generation != _change) return false;
      await _activate(session == null ? PrismAccess.key(secret) : PrismAccess.account(session), persist: true);
      if (!ref.mounted || generation != _change) return false;
      _working = false;
      _publish();
      return _access != null;
    } catch (e) {
      if (session != null) {
        try {
          await _auth.logout(session);
        } catch (_) {
          /* Session was never installed. */
        }
      }
      await _error(e);
      return false;
    }
  }

  Future<void> _refreshRoutes() async {
    final active = await _freshAccess();
    if (!ref.mounted || !identical(active, _access)) return;
    try {
      await _activate(active, persist: false);
    } on Notice catch (e) {
      // Only retry the account lookup, never a model or creation request.
      if (e.statusCode != 401 || active.session?.canRefresh != true || !identical(active, _access)) rethrow;
      final rotated = await _freshAccess(force: true);
      if (ref.mounted && identical(rotated, _access)) await _activate(rotated, persist: false);
    }
  }

  Future<void> refresh() async {
    if (state.busy || _access == null) return;
    _working = true;
    _publish();
    final generation = _change;
    try {
      await _refreshRoutes();
      if (!ref.mounted || generation != _change) return;
      _working = false;
      _publish();
    } catch (e) {
      if (ref.mounted && generation == _change) await _error(e);
    }
  }

  Future<void> changePassword(String current, String next, String repeat, Future<String?> Function() askCode) async {
    if (state.busy || _access?.session == null) return;
    final generation = _change;
    _working = true;
    _publish();
    try {
      final session = (await _freshAccess()).session!;
      if (!ref.mounted || generation != _change) return;
      final profile = await _auth.profile(session);
      final warning = await _auth.changePassword(session, profile, current, next, repeat, askCode);
      if (ref.mounted && identical(session, _access?.session)) {
        await logout(message: warning ? '密码已修改，通知发送失败，请重新登录。' : '密码已修改，请重新登录。');
      }
    } catch (e) {
      if (ref.mounted && generation == _change) await _error(e);
    }
  }

  void _disconnect() {
    ++_change;
    _renewal = null;
    _retryRestore = false;
    _expiry?.cancel();
    _routeIssue = null;
    _dropStudio();
    _bridge?.close();
    _bridge = null;
    _access = null;
    _ready = false;
    if (ref.mounted) _sync(ref.read(providerBackendProvider));
  }

  Future<void> logout({bool expired = false, String? message}) async {
    final session = _access?.session;
    _disconnect();
    _working = true;
    _publish();
    if (expired) message = '登录或密钥已过期，请重新登录。';
    try {
      await _save(null);
    } catch (_) {
      message = '本机凭据未清除，请检查安全存储。';
    }
    if (!expired && session != null) {
      try {
        await _auth.logout(session);
      } catch (_) {
        message ??= '已断开本机连接，网站会话注销未确认。';
      }
    }
    _working = false;
    _publish(message);
  }
}

// A user's explicit choice wins. Do not take an upstream engine default when
// the current live catalog has a ready website model for a new conversation.
ModelSelection? prismDefault(ModelCatalog? catalog) {
  if (catalog == null) return null;
  const managed = {'prism-dock-responses', 'prism-dock-chat', 'prism-dock-claude', 'prism-dock-gemini'};
  final existing = catalog.defaultSelection;
  if (existing != null && managed.contains(existing.provider) && isValidModelSelection(catalog, existing)) {
    return existing;
  }
  final available = catalog.models.where((m) => managed.contains(m.provider));
  final first = available.where((m) => m.id == 'gpt-6.3-astra').firstOrNull ?? available.firstOrNull;
  return first == null ? null : ModelSelection(provider: first.provider, model: first.id);
}

final prismChatModelProvider = Provider<ModelSelection?>((ref) {
  final chosen = ref.watch(pendingModelProvider);
  if (chosen != null || !ref.watch(prismProvider.select((s) => s.ready))) return chosen;
  return prismDefault(ref.watch(currentModelCatalogProvider));
});
