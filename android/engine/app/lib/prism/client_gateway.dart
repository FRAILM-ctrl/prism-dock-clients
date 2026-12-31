import 'dart:convert';
import 'dart:math';

import 'package:crypto/crypto.dart';
import 'package:cryptography/cryptography.dart';
import 'package:http/http.dart' as http;

import 'gateway.dart';

const clientPath = '/client-gateway/android';

/// Used only by the Prism site adapter. Never rewrite a third-party provider
/// or the local engine's loopback address, and never retry on a public path.
Uri clientUri(Uri origin, String path) {
  if (!path.startsWith('/') || path.startsWith('//') || path.startsWith(clientPath)) {
    throw const Notice('客户端网关路径无效。');
  }
  final target = origin.resolve('$clientPath$path');
  if (target.origin != origin.origin || !target.path.startsWith('$clientPath/') || target.hasFragment) {
    throw const Notice('客户端网关地址无效。');
  }
  return target;
}

String _encode(List<int> bytes) => base64Url.encode(bytes).replaceAll('=', '');
String _json(Json value) => _encode(utf8.encode(jsonEncode(value)));
String _hash(String text) => _encode(sha256.convert(utf8.encode(text)).bytes);

/// A per-login Ed25519 device binding. The seed belongs to the encrypted
/// account vault only. It is not a website API key or a provider credential.
class ClientDevice {
  ClientDevice._(this._seed, this.id, this.until);
  final String _seed;
  final String id;
  final int until;

  static final _algorithm = Ed25519();
  static Json _jwk(SimplePublicKey key) => {'crv': 'Ed25519', 'kty': 'OKP', 'x': _encode(key.bytes)};

  static Future<ClientDevice> create() async {
    final random = Random.secure();
    final bytes = List.generate(32, (_) => random.nextInt(256));
    final pair = await _algorithm.newKeyPairFromSeed(bytes);
    final public = await pair.extractPublicKey();
    return ClientDevice._(_encode(bytes), _hash(jsonEncode(_jwk(public))), 0);
  }

  ClientDevice approved(int expires) => ClientDevice._(_seed, id, expires);
  bool get expired => until <= DateTime.now().millisecondsSinceEpoch ~/ 1000;

  Json forVault() => {'seed': _seed, 'id': id, 'until': until};
  static ClientDevice restore(Json value) {
    final seed = value['seed'], identifier = value['id'], expiry = value['until'];
    final valid = RegExp(r'^[a-zA-Z0-9_-]{43}$');
    if (seed is! String ||
        !valid.hasMatch(seed) ||
        identifier is! String ||
        !valid.hasMatch(identifier) ||
        expiry is! int ||
        expiry <= 0) {
      throw const Notice('本机授权无效，请重新登录。');
    }
    return ClientDevice._(seed, identifier, expiry);
  }

  /// Proof of possession for the exact method, public URI and access handle.
  Future<void> sign(http.BaseRequest request, String bearer) async {
    final pair = await _algorithm.newKeyPairFromSeed(base64Url.decode(base64Url.normalize(_seed)));
    final jwk = _jwk(await pair.extractPublicKey());
    if (_hash(jsonEncode(jwk)) != id) throw const Notice('本机授权不匹配，请重新登录。');
    final header = _json({'typ': 'dpop+jwt', 'alg': 'EdDSA', 'jwk': jwk});
    final random = Random.secure();
    final body = _json({
      'htm': request.method,
      'htu': request.url.origin + request.url.path,
      'jti': _encode(List.generate(24, (_) => random.nextInt(256))),
      'iat': DateTime.now().millisecondsSinceEpoch ~/ 1000,
      'ath': _hash(bearer),
    });
    final signature = await _algorithm.sign(utf8.encode('$header.$body'), keyPair: pair);
    request.headers['DPoP'] = '$header.$body.${_encode(signature.bytes)}';
  }
}
