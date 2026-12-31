import 'package:http/http.dart' as http;

import 'bridge.dart';
import 'client_gateway.dart';
import 'gateway.dart';

/// Bind the signed-in account once. Never enumerate, create or export ordinary
/// website keys. Refreshing a catalog must not reactivate a revoked device.
class AccountRoute {
  AccountRoute(this.access, this.client, {required this.current});
  final bool Function() current;
  final PrismAccess access;
  final http.Client client;
  static const name = 'Prism Dock · Android';

  Future<PrismAccess> resolve() async {
    final session = access.session;
    if (session == null) return access;
    if (!current()) throw const Notice('账号已切换。');
    if (access.device != null) {
      if (access.device!.expired) throw const Notice('客户端授权已到期，请重新登录。');
      return access;
    }
    final device = await ClientDevice.create();
    final req = http.Request('POST', clientUri(prismOrigin, '/api/client/android/authorize'));
    await access.authorize(req);
    req.headers['Origin'] = prismOrigin.origin;
    req.headers['Content-Type'] = 'application/json';
    req.body = '{}';
    await device.sign(req, session.access);
    if (!current()) throw const Notice('账号已切换。');
    final response = await client.send(req).timeout(const Duration(seconds: 20));
    if (response.statusCode != 200) {
      await response.stream.listen(null).cancel();
      throw Notice(
        response.statusCode == 409 ? '客户端授权数量已达上限，请在网站清理不用的授权。' : '网站未完成客户端授权。',
        statusCode: response.statusCode,
      );
    }
    final data = decodeMap(await limitBytes(response.stream).join().timeout(const Duration(seconds: 15)));
    final token = data['token_id'], until = data['expires_at'];
    if (!current()) throw const Notice('账号已切换。');
    if (data['user_id'] != session.id ||
        data['client_id'] != device.id ||
        data.containsKey('token') ||
        token is! int ||
        token <= 0 ||
        until is! int ||
        until <= DateTime.now().millisecondsSinceEpoch ~/ 1000) {
      throw const Notice('网站返回的客户端授权无效，请重新登录。');
    }
    return PrismAccess.account(session, routeKey: token, device: device.approved(until));
  }
}
