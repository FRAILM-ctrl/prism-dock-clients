import 'dart:async';
import 'dart:convert';

import 'package:http/http.dart' as http;

import 'client_gateway.dart';
import 'gateway.dart';

int get _now => DateTime.now().millisecondsSinceEpoch ~/ 1000;

class AccountSession {
  const AccountSession(
    this.id,
    this.name,
    this.access,
    this.sid, {
    this.expiresAt,
    this.refreshCookie,
    this.sessionUntil,
  });
  final int id;
  final String name, access, sid;
  final int? expiresAt, sessionUntil;
  final String? refreshCookie;
  bool get sessionEnded => sessionUntil != null && sessionUntil! <= _now;
  bool get expired => sessionEnded || expiresAt != null && expiresAt! <= _now;
  bool get canRefresh => !sessionEnded && refreshCookie != null && _validCookie(refreshCookie!, sid);
  bool get restorable => expiresAt != null && (!expired || canRefresh);
  bool get needsRefresh => canRefresh && expiresAt != null && expiresAt! <= _now + 60;

  // Only the site's session-bound, opaque cookie is ever sent back. Never
  // forward the companion hint, cookie attributes or an unrelated cookie.
  static bool _validCookie(String value, String sid) =>
      sid.isNotEmpty &&
      value.startsWith('$sid.') &&
      value.length > sid.length + 1 &&
      RegExp(r'^[A-Za-z0-9._~-]{1,4096}$').hasMatch(value);

  String encode(Uri origin) => jsonEncode({
    'site': origin.origin,
    'id': id,
    'name': name,
    'access': access,
    'sid': sid,
    'until': expiresAt,
    if (canRefresh) 'refresh': refreshCookie,
    if (sessionUntil != null) 'sessionUntil': sessionUntil,
  });
  static AccountSession? restore(Uri origin, String raw) {
    final data = jsonDecode(raw);
    if (data is! Json || data['site'] != origin.origin) return null;
    final session = AccountSession(
      data['id'],
      data['name'],
      data['access'],
      data['sid'],
      expiresAt: data['until'],
      refreshCookie: data['refresh'],
      sessionUntil: data['sessionUntil'],
    );
    return session.restorable ? session : null;
  }
}

class AccountProfile {
  const AccountProfile(this.id, this.username, this.displayName, this.email, this.requests, this.hasPassword);
  final int id;
  final String username, displayName, email;
  final int? requests;
  final bool? hasPassword;
}

class AccountApi {
  final Uri origin;
  final http.Client _client;
  AccountApi(Uri site, {http.Client? client}) : origin = originOf(site.toString()), _client = client ?? http.Client();
  void close() => _client.close();

  Future<dynamic> _call(
    String path, {
    Json? body,
    AccountSession? session,
    String? method,
    String? proof,
    void Function(String?)? cookies,
  }) async {
    final request = http.Request(method ?? (body == null ? 'GET' : 'POST'), clientUri(origin, path))
      ..followRedirects = false;
    if (body != null) {
      request.headers['Content-Type'] = 'application/json; charset=utf-8';
      request.bodyBytes = utf8.encode(jsonEncode(body));
    }
    if (session != null) {
      final renewing = path == '/api/user/auth/refresh';
      final cookieEndpoint = renewing || path == '/api/user/auth/logout';
      if (cookieEndpoint &&
          session.canRefresh &&
          request.url.scheme == 'https' &&
          request.url.origin == origin.origin) {
        request.headers['Cookie'] = 'new_api_refresh=${session.refreshCookie}';
      } else if (renewing || session.expired) {
        throw const Notice('登录已过期，请重新登录。', statusCode: 401);
      }
      // The site validates the origin for session mutations, including logout.
      if (request.method != 'GET') request.headers['Origin'] = origin.origin;
      if (!renewing && !session.expired) request.headers['Authorization'] = 'Bearer ${session.access}';
      request.headers['X-Auth-Session'] = session.sid;
    }
    if (proof != null) request.headers['X-Security-Proof'] = proof;
    final result = await _client.send(request).timeout(const Duration(seconds: 18));
    final bytes = await result.stream.timeout(const Duration(seconds: 12)).toBytesLimited();
    if (result.statusCode == 429) throw const Notice('操作过于频繁，请稍后再试。');
    if (result.statusCode != 200) {
      if (session != null && result.statusCode == 401 && path != '/api/verify') {
        throw const Notice('登录已过期，请重新登录。', statusCode: 401);
      }
      throw Notice('站点未接受请求（${result.statusCode}）。', statusCode: path == '/api/verify' ? null : result.statusCode);
    }
    final envelope = jsonDecode(utf8.decode(bytes));
    if (envelope is! Json || envelope['success'] != true) {
      throw Notice(switch (path) {
        '/api/user/login' => '登录失败，请核对账号和密码。',
        '/api/user/login/verify' => '验证码无效或已过期。',
        '/api/verify' => '身份验证未通过，请核对当前密码或动态验证码。',
        '/api/user/self' when proof != null => '密码修改未完成，请核对当前密码和新密码要求。',
        '/api/user/self' when method == 'PUT' => '显示名未保存，请核对输入。',
        _ => '站点未完成请求。',
      });
    }
    cookies?.call(result.headers['set-cookie']);
    return envelope['data'];
  }

  Future<AccountSession?> login(String username, String password, Future<String?> Function() askCode) async {
    if (username.trim().isEmpty || password.isEmpty) {
      throw const Notice('请输入账号和密码。');
    }
    final status = await _call('/api/status');
    if (status is! Json || status['password_login_enabled'] != true) {
      throw const Notice('站点未开放密码登录。');
    }
    if (status['turnstile_check'] != false || status['password_login_encryption_enabled'] != false) {
      throw const Notice('该站点需要额外验证，当前版本无法登录。可切换到 API 密钥。');
    }
    String? setCookie;
    var data = await _call(
      '/api/user/login',
      cookies: (s) => setCookie = s,
      body: {'username': username.trim(), 'password': password},
    );
    if (data is Json && data['require_verification'] == true) {
      final methods = data['methods'];
      final token = data['flow_token'];
      if (token is! String ||
          token.isEmpty ||
          methods is! List ||
          !methods.whereType<Json>().any((m) => m['method'] == '2fa' && m['available'] == true)) {
        throw const Notice('此账号需要其他验证方式，暂无法登录。');
      }
      final code = await askCode();
      if (code == null || code.trim().isEmpty) return null;
      data = await _call(
        '/api/user/login/verify',
        cookies: (s) => setCookie = s,
        body: {'flow_token': token, 'method': '2fa', 'code': code.trim()},
      );
    }
    return _session(data, setCookie);
  }

  Future<AccountSession> renew(AccountSession previous) async {
    String? setCookie;
    final data = await _call('/api/user/auth/refresh', body: {}, session: previous, cookies: (s) => setCookie = s);
    final next = _session(data, setCookie);
    if (next.id != previous.id || next.sid != previous.sid) {
      throw const Notice('账号会话已变更，请重新登录。', statusCode: 401);
    }
    if (!next.canRefresh || next.refreshCookie == previous.refreshCookie || next.expiresAt == null || next.expired) {
      throw const Notice('网站未返回完整的续期信息，请稍后重试。');
    }
    return next;
  }

  AccountSession _session(dynamic data, String? header) {
    if (data is Json && data['token_type'] == 'Bearer' && data['user'] is Json && data['session'] is Json) {
      final id = data['user']['id'],
          name = data['user']['username'],
          access = data['access_token'],
          sid = data['session']['sid'];
      if (id is int &&
          id > 0 &&
          name is String &&
          access is String &&
          access.isNotEmpty &&
          sid is String &&
          sid.isNotEmpty) {
        // package:http joins Set-Cookie headers. Expires also contains a comma.
        final cookie = RegExp(r'(?:^|,)\s*new_api_refresh=([^;,\s]+)').firstMatch(header ?? '')?.group(1);
        return AccountSession(
          id,
          name,
          access,
          sid,
          expiresAt: data['access_expires_at'] as int?,
          refreshCookie: origin.scheme == 'https' && cookie != null && AccountSession._validCookie(cookie, sid)
              ? cookie
              : null,
          sessionUntil: data['session']['expires_at'] as int?,
        );
      }
    }
    throw const Notice('未收到有效的登录信息。');
  }

  Future<AccountProfile> profile(AccountSession session) async {
    final data = await _call('/api/user/self', session: session);
    if (data is! Json ||
        data['id'] != session.id ||
        data['username'] is! String ||
        (data['username'] as String).trim().isEmpty) {
      throw const Notice('账号资料不匹配，请重新登录。');
    }
    return AccountProfile(
      session.id,
      data['username'],
      data['display_name'] as String? ?? '',
      data['email'] as String? ?? '',
      data['request_count'] as int?,
      data['has_password'] as bool?,
    );
  }

  Future<void> rename(AccountSession session, AccountProfile profile, String value) async {
    final name = value.trim();
    if (profile.id != session.id || name.isEmpty || name.runes.length > 20) {
      throw const Notice('显示名需为 1 至 20 个字符。');
    }
    if (name == profile.displayName) return;
    await _call(
      '/api/user/self',
      method: 'PUT',
      session: session,
      body: {'username': profile.username, 'display_name': name},
    );
  }

  Future<bool> changePassword(
    AccountSession session,
    AccountProfile profile,
    String current,
    String next,
    String repeat,
    Future<String?> Function() askCode,
  ) async {
    if (profile.id != session.id || profile.hasPassword != true) {
      throw const Notice('当前账号不支持此修改方式。');
    }
    if (current.isEmpty) throw const Notice('请输入当前密码。');
    if (next.runes.length < 8 || next.runes.length > 128 || next.trim().isEmpty) {
      throw const Notice('新密码需为 8 至 128 个字符。');
    }
    if (next != repeat) throw const Notice('两次输入的新密码不一致。');
    if (current == next) throw const Notice('请使用与当前密码不同的新密码。');
    const scope = 'account.password.change';
    const unsupported = Notice('当前验证方式暂不支持，请在网站账号设置中完成修改。');
    final methods = await _call('/api/verify/methods?scope=$scope', session: session);
    if (methods is! Json ||
        methods['scope'] != scope ||
        methods['methods'] is! List ||
        methods['password_encryption_enabled'] != false) {
      throw unsupported;
    }
    final supported = (methods['methods'] as List)
        .whereType<Json>()
        .where((m) => m['available'] == true)
        .map((m) => m['method'])
        .toSet();
    final useCode = supported.contains('2fa');
    if (!useCode && !supported.contains('password')) throw unsupported;
    final method = useCode ? '2fa' : 'password';
    final code = useCode ? (await askCode())?.trim() : null;
    if (useCode && (code == null || code.isEmpty)) {
      throw const Notice('已取消验证，密码未修改。');
    }
    final verified = await _call(
      '/api/verify',
      session: session,
      body: {'scope': scope, 'method': method, if (useCode) 'code': code else 'password': current},
    );
    if (verified is! Json ||
        verified['scope'] != scope ||
        verified['method'] != method ||
        verified['proof_token'] is! String ||
        (verified['proof_token'] as String).isEmpty) {
      throw const Notice('身份验证未完成，请重新操作。');
    }
    final result = await _call(
      '/api/user/self',
      method: 'PUT',
      session: session,
      proof: verified['proof_token'],
      body: {
        'username': profile.username,
        'display_name': profile.displayName,
        'original_password': current,
        'password': next,
      },
    );
    return result is Json && result['notification_warning'] == true;
  }

  Future<void> logout(AccountSession session) async {
    await _call('/api/user/auth/logout', body: {}, session: session);
  }
}

extension on Stream<List<int>> {
  Future<List<int>> toBytesLimited() async {
    final result = <int>[];
    await for (final bytes in this) {
      if (result.length + bytes.length > 1024 * 1024) {
        throw const Notice('站点响应过大。');
      }
      result.addAll(bytes);
    }
    return result;
  }
}
