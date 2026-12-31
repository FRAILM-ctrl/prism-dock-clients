import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:crypto/crypto.dart' show sha256;

import 'package:flutter/foundation.dart' show ValueNotifier;

import 'dart:math';
import 'dart:typed_data';

import 'package:dsh_client/dsh_client.dart' show ProviderApi, ProviderModelSpec, ProviderProfile, deriveProviderKeyRef;
import 'package:http/http.dart' as http;

import '../state/provider_backend.dart';
import 'account.dart';
import 'client_gateway.dart';
import 'gateway.dart';
import 'relay_failure.dart';
import 'gemini.dart';

final prismOrigin = Uri.https('shenqivip.com', '');

class PrismAccess {
  PrismAccess.account(AccountSession session, {int? routeKey, ClientDevice? device})
    : this._(session, session.access, routeKey, device);
  PrismAccess.key(String key) : this._(null, _manualKey(key));
  static String _manualKey(String input) {
    final value = input.trim().replaceFirst(RegExp(r'^Bearer\s+', caseSensitive: false), '');
    if (value.contains('***') || value.contains('…') || value.contains('...')) {
      throw const Notice('这是隐藏了部分字符的密钥，请使用网站的复制完整密钥功能。');
    }
    return value;
  }

  PrismAccess._(this.session, this._secret, [this.routeKey, this.device]) {
    if (!RegExp(r'^[!-~]{1,8192}$').hasMatch(_secret)) throw const Notice('请检查网站凭据。');
  }
  final AccountSession? session;
  final int? routeKey;

  final ClientDevice? device;

  /// Account traffic uses the session. Model requests get a public device
  /// handle and a fresh proof, never the login session or a website key.
  PrismAccess relayAccess() {
    if (session == null) return this;
    final bound = device;
    if (routeKey == null || bound == null || bound.expired) {
      throw const Notice('客户端授权不可用，请重新登录。');
    }
    return PrismAccess._(null, bound.id, routeKey, bound);
  }

  final String _secret;
  bool get expired => session?.expired ?? false;
  String? encode() => session == null
      ? device == null
            ? jsonEncode({'site': prismOrigin.origin, 'key': _secret})
            : null
      : session!.restorable
      ? jsonEncode({
          ...decodeMap(session!.encode(prismOrigin)),
          if (routeKey != null) 'routeKey': routeKey,
          if (device != null) 'clientDevice': device!.forVault(),
        })
      : null;
  static PrismAccess? restore(String data) {
    final raw = jsonDecode(data);
    if (raw is! Json || raw['site'] != prismOrigin.origin) return null;
    if (raw['key'] case final String key) return PrismAccess.key(key);
    final saved = AccountSession.restore(prismOrigin, data);
    final selected = raw['routeKey'];
    if (selected != null && (selected is! int || selected <= 0)) return null;
    if (saved == null) return null;
    // A previous release stored an ordinary key id; never fetch that key.
    final value = raw['clientDevice'];
    if (value == null) return PrismAccess.account(saved);
    if (value is! Json || selected == null) return null;
    return PrismAccess.account(saved, routeKey: selected as int, device: ClientDevice.restore(value));
  }

  Future<void> authorize(http.BaseRequest req) {
    if (expired ||
        req.url.origin != prismOrigin.origin ||
        !req.url.path.startsWith('$clientPath/') ||
        req.url.userInfo.isNotEmpty ||
        req.url.hasFragment ||
        (session != null &&
            !req.url.path.startsWith('$clientPath/api/') &&
            !req.url.path.startsWith('$clientPath/site/api/'))) {
      throw const Notice('请重新登录。', statusCode: 401);
    }
    req.followRedirects = false;
    final bound = device;
    req.headers['Authorization'] = session == null && bound != null ? 'DPoP $_secret' : 'Bearer $_secret';
    if (session case final account?) {
      req.headers['New-Api-User'] = account.id.toString();
      req.headers['X-Auth-Session'] = account.sid;
    }
    if (bound == null) return Future.value();
    if (bound.expired) throw const Notice('客户端授权已过期，请重新登录。');
    return bound.sign(req, _secret);
  }

  Future<List<Model>> catalog(http.Client client) async {
    final account = session != null;
    final req = http.Request('GET', clientUri(prismOrigin, account ? '/api/user/models' : '/v1/models'));
    await authorize(req);
    if (account) req.headers['X-Prism-Model-Routes'] = '1';
    final res = await client.send(req).timeout(const Duration(seconds: 20));
    if (res.statusCode != 200) {
      await res.stream.listen(null).cancel();
      throw Notice(
        res.statusCode == 401 ? '网站登录或密钥已失效，请重新登录。' : '网站模型目录暂不可用（${res.statusCode}）。',
        statusCode: res.statusCode,
      );
    }
    final data = decodeMap(await limitBytes(res.stream).join().timeout(const Duration(seconds: 20)));
    return account ? Model.accountCatalog(data) : Model.catalog(data);
  }
}

// Gemini uses a local transport adapter; its upstream endpoint is always native.
const _apis = {
  Wire.gemini: ProviderApi.openaiCompletions,
  Wire.responses: ProviderApi.openaiResponses,
  Wire.chat: ProviderApi.openaiCompletions,
  Wire.claude: ProviderApi.anthropicMessages,
};
const _paths = {
  '/gemini/chat/completions': Wire.gemini,
  '/gemini/v1/chat/completions': Wire.gemini,
  '/v1/responses': Wire.responses,
  '/v1/chat/completions': Wire.chat,
  '/messages': Wire.claude,
  '/responses': Wire.responses,
  '/chat/completions': Wire.chat,
  '/v1/messages': Wire.claude,
};
String _route(Wire wire) => 'prism-dock-${wire.name}';

/// One loopback listener per authenticated session. DSH receives a revocable
/// random capability only, never the site's account token, SID or API key.
class PrismBridge {
  PrismBridge(PrismAccess access, List<Model> catalog, this.onExpired, {http.Client? client})
    : access = access.relayAccess(),
      _client = client ?? http.Client(),
      models = [
        for (final m in catalog)
          if (!m.blocked && _apis.containsKey(m.wire)) m,
      ];
  final PrismAccess access;
  final _gemini = GeminiAdapter();
  final progress = ValueNotifier<String>('尚未收到本机引擎的请求');
  int _latest = 0;
  // Per-login only: identify an immediate replay without retaining the prompt.
  final _pending = <String>{};
  final _failed = <String, ({DateTime until, String ticket, String reason})>{};
  bool allowUserRetry(String? message) {
    final ticket = retryTicket(message);
    if (ticket == null || _closed) return false;
    final id = _failed.entries
        .where((e) => e.value.ticket == ticket && e.value.until.isAfter(DateTime.now()))
        .firstOrNull
        ?.key;
    if (id == null || _pending.contains(id)) return false;
    _failed.remove(id);
    return true;
  }

  void _report(int serial, String stage) {
    if (!_closed && _latest == serial) progress.value = stage;
  }

  String baseFor(Wire wire) => wire == Wire.gemini ? '$baseUrl/gemini' : baseUrl;
  final List<Model> models;
  final void Function() onExpired;
  final http.Client _client;
  final _rng = Random.secure();
  late final String _capability = base64Url.encode(List.generate(32, (_) => _rng.nextInt(256)));
  HttpServer? _listener;
  bool _closed = false;
  String get baseUrl => 'http://127.0.0.1:${_listener!.port}';

  Future<void> start() async {
    final server = await HttpServer.bind(InternetAddress.loopbackIPv4, 0);
    if (_closed) {
      await server.close(force: true);
      return;
    }
    _listener = server;
    server.listen(_handle, onError: (Object _) {});
  }

  void close() {
    if (_closed) return;
    _closed = true;
    progress.dispose();
    _client.close();
    unawaited(_listener?.close(force: true));
  }

  // Reasoning routes may queue before the gateway sends HTTP headers.
  static const _responsesWait = Duration(minutes: 3);
  static const _defaultWait = Duration(seconds: 75);

  Future<void> _handle(HttpRequest req) async {
    final out = req.response;
    int serial = 0;
    String? fingerprint;
    bool completed = false;
    String failureSummary = '连接中断，请检查网站线路';
    final ticket = base64Url.encode(List.generate(12, (_) => _rng.nextInt(256)));
    String label = '本机引擎';
    final abort = Completer<void>();
    Timer? waiting;
    bool gotHeaders = false;
    void cancel() {
      if (!abort.isCompleted) abort.complete();
    }

    void report(String stage) {
      if (serial > 0) _report(serial, '$label · $stage');
    }

    void problem(int code, String message, {String? previousTicket}) {
      failureSummary = message;
      report(message);
      final retry = previousTicket ?? (fingerprint == null ? null : ticket);
      final safe = retry == null ? message : '$message [PD:$retry]';
      try {
        // The local engine treats 408, 409, 429 and 5xx as retryable. Keep
        // the original code in the payload but don't replay a billed POST.
        out.statusCode = code >= 500 || const {408, 409, 429}.contains(code) ? 422 : code;
        out.headers.set('x-should-retry', 'false');
        out.headers.contentType = ContentType.json;
        out.write(
          jsonEncode({
            'error': {'message': safe, 'type': 'prism_relay_error', 'code': code},
          }),
        );
      } on StateError {
        /* Already streaming; close in finally. */
      }
    }

    try {
      final headers = req.headers;
      final wire = _paths[req.uri.path];
      final allowed =
          headers.value('authorization') == 'Bearer $_capability' || headers.value('x-api-key') == _capability;
      if (_closed || !allowed || access.expired) {
        out.statusCode = 401;
        return;
      }
      serial = ++_latest;
      if (req.method != 'POST' || wire == null || req.uri.hasAuthority) {
        problem(404, '引擎请求路径不匹配，请刷新网站模型。');
        return;
      }
      final bytes = BytesBuilder(copy: false);
      await for (final chunk in req.timeout(const Duration(seconds: 30))) {
        if (bytes.length + chunk.length > 16 << 20) {
          problem(413, siteRejection(413, const []));
          return;
        }
        bytes.add(chunk);
      }
      final data = bytes.takeBytes();
      final body = jsonDecode(utf8.decode(data));
      if (body is! Json || !models.any((m) => m.wire == wire && m.id == body['model'])) {
        report('模型与线路不匹配，请刷新并重新选模型。');
        out.statusCode = 403;
        out.headers.contentType = ContentType.json;
        out.write(
          jsonEncode({
            'error': {'message': '当前密钥未授权该完整模型 ID 或协议，请刷新后重新选择模型与计费分组。', 'type': 'model_route_unavailable'},
          }),
        );
        return;
      }
      // Engine adapters differ on whether they prepend /v1. Resolve to one
      // canonical upstream path only after validating the exact model and wire.
      final path = switch (wire) {
        Wire.claude => '/messages',
        Wire.responses => '/responses',
        Wire.chat => '/chat/completions',
        Wire.gemini => '',
      };
      label = '${wire.label} · ${body['model']}';
      final now = DateTime.now();
      _failed.removeWhere((_, failure) => !now.isBefore(failure.until));
      final key = sha256.convert(data).toString();
      if (_pending.contains(key)) {
        problem(422, '相同请求仍在处理中，已阻止重复发送。');
        return;
      }
      final previous = _failed[key];
      if (previous != null) {
        problem(422, previous.reason, previousTicket: previous.ticket);
        return;
      }
      _pending.add(key);
      fingerprint = key;
      report('正在连接网站');
      final stream = body['stream'] == true;
      final target = wire == Wire.gemini
          ? _gemini.target(prismOrigin, body['model'], stream: stream)
          : clientUri(prismOrigin, '/v1$path');
      final wait = wire == Wire.responses ? _responsesWait : _defaultWait;
      final request = http.AbortableRequest('POST', target, abortTrigger: abort.future)
        ..bodyBytes = wire == Wire.gemini ? utf8.encode(jsonEncode(_gemini.request(body))) : data;
      await access.authorize(request);
      request.headers['Content-Type'] = 'application/json';
      if (wire == Wire.claude) request.headers['anthropic-version'] = '2023-06-01';
      request.headers['Accept'] = stream ? 'text/event-stream' : 'application/json';
      // Future.timeout alone leaves the original POST running. Cancel only this
      // request, not the client shared with other conversations.
      unawaited(
        out.done.then<void>((_) {
          if (!completed) cancel();
        }, onError: (Object _) => cancel()),
      );
      waiting = Timer(const Duration(seconds: 15), () => report('网站尚未开始回复，正在等待，请勿重复发送'));
      final res = await _client.send(request).timeout(wait);
      gotHeaders = true;
      waiting.cancel();
      if (res.statusCode == 401 || res.statusCode >= 300 && res.statusCode < 400) {
        await res.stream.listen(null).cancel();
        if (res.statusCode == 401) {
          problem(401, siteRejection(401, const []));
          await out.flush();
          onExpired();
        } else {
          problem(502, '网站返回了意外跳转。');
        }
        return;
      }
      if (res.statusCode != 200) {
        final sample = BytesBuilder(copy: false);
        try {
          await for (final chunk in res.stream.timeout(const Duration(seconds: 5))) {
            if (sample.length + chunk.length > 16384) break;
            sample.add(chunk);
          }
        } on Object {
          /* Preserve status even when the body is interrupted. */
        }
        problem(res.statusCode, siteRejection(res.statusCode, sample.takeBytes()));
        return;
      }
      report('等待网站返回内容');
      out.bufferOutput = false;
      bool received = false;
      final responseChunks = res.stream.timeout(wait).map((chunk) {
        if (!received && chunk.isNotEmpty) {
          received = true;
          report('正在接收回复');
        }
        return chunk;
      });
      if (wire == Wire.gemini) {
        await _gemini.reply(responseChunks, out, body['model'], stream);
      } else {
        out.headers.set(
          'content-type',
          res.headers['content-type'] ?? (stream ? 'text/event-stream; charset=utf-8' : 'application/json'),
        );
        await for (final chunk in responseChunks) {
          if (chunk.isEmpty) continue;
          out.add(chunk);
          if (stream) await out.flush();
        }
      }
      if (!received) {
        problem(502, '网站未返回任何内容，请检查模型线路。');
        return;
      }
      completed = true;
      report('已转发至本机引擎');
    } on TimeoutException {
      cancel();
      problem(504, gotHeaders ? relayStreamTimeout : relayHeaderTimeout);
    } on FormatException {
      problem(502, '回复格式异常或流式传输中断。');
    } catch (_) {
      problem(502, '连接中断，请检查网络和网站模型。');
    } finally {
      waiting?.cancel();
      if (!completed) cancel();
      if (fingerprint != null) {
        _pending.remove(fingerprint);
        if (!completed && !_closed) {
          _failed[fingerprint] = (
            until: DateTime.now().add(const Duration(seconds: 30)),
            ticket: ticket,
            reason: failureSummary,
          );
        }
      }
      try {
        await out.close();
      } catch (_) {
        /* Caller cancelled. */
      }
    }
  }

  static bool _owned(ProviderProfile p, Wire wire) {
    final uri = Uri.tryParse(p.baseUrl ?? '');
    return uri != null &&
        uri.scheme == 'http' &&
        uri.host == '127.0.0.1' &&
        uri.hasPort &&
        uri.path == (wire == Wire.gemini ? '/gemini' : '') &&
        p.apiKeyEnv == deriveProviderKeyRef(_route(wire)) &&
        p.api == _apis[wire]!.wire &&
        p.displayName == 'Prism Dock · ${wire.label}';
  }

  // Only edit routes reserved by this client, never user-created providers.
  static Future<void> sync(ProviderBackend backend, PrismBridge? bridge) async {
    if (!backend.isLocal) throw const Notice('仅允许连接本机引擎。');
    var settings = await backend.read();
    if (settings == null || !settings.writable) throw const Notice('本机引擎尚未就绪。');
    for (final wire in _apis.keys) {
      if (bridge?._closed == true) return;
      final id = _route(wire), key = deriveProviderKeyRef(id);
      final old = settings!.byRoute(id);
      if (old != null && !_owned(old, wire)) throw const Notice('网站渠道名已被占用，请检查自定义渠道。');
      final specs = [
        for (final m in bridge?.models ?? const <Model>[])
          if (m.wire == wire) ProviderModelSpec(id: m.id),
      ];
      if (bridge == null || specs.isEmpty) {
        if (old != null) {
          await backend.clearKey(key);
          settings = await backend.remove(id, expectedRevision: settings.revision);
        }
        continue;
      }
      if (old == null) {
        settings = await backend.create(
          ProviderProfile(
            route: id,
            displayName: 'Prism Dock · ${wire.label}',
            api: _apis[wire]!.wire,
            baseUrl: bridge.baseFor(wire),
            apiKeyEnv: key,
            models: specs,
          ),
        );
      } else {
        settings = await backend.update(
          id,
          baseUrl: bridge.baseFor(wire),
          models: specs,
          headers: const {},
          expectedRevision: settings.revision,
        );
      }
      if (!bridge._closed) await backend.storeKey(key, bridge._capability);
    }
  }
}
