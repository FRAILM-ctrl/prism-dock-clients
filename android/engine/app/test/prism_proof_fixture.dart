import 'dart:convert';

import 'package:crypto/crypto.dart';
import 'package:cryptography/cryptography.dart';
import 'package:dsh_app/prism/bridge.dart';
import 'package:dsh_app/prism/client_gateway.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;

String _digest(String value) => base64Url.encode(sha256.convert(utf8.encode(value)).bytes).replaceAll('=', '');
List<int> _bytes(String value) => base64Url.decode(base64Url.normalize(value));
Map<String, dynamic> _parse(String value) => jsonDecode(utf8.decode(_bytes(value))) as Map<String, dynamic>;

Future<String> verifyProof(http.BaseRequest r, {String? session}) async {
  expect(r.url.origin, prismOrigin.origin);
  expect(r.url.path, startsWith('$clientPath/'));
  expect(r.followRedirects, isFalse);
  final parts = r.headers['DPoP']!.split('.');
  expect(parts, hasLength(3));
  final header = _parse(parts.first), claims = _parse(parts[1]);
  expect(header['typ'], 'dpop+jwt');
  expect(header['alg'], 'EdDSA');
  final jwk = header['jwk'] as Map<String, dynamic>;
  expect(jwk.keys, unorderedEquals(['kty', 'crv', 'x']));
  expect(jwk['crv'], 'Ed25519');
  expect(jwk['kty'], 'OKP');
  final id = _digest(jsonEncode({'crv': 'Ed25519', 'kty': 'OKP', 'x': jwk['x']}));
  expect(r.headers['Authorization'], session == null ? 'DPoP $id' : 'Bearer $session');
  expect(claims['htu'], r.url.origin + r.url.path);
  expect(claims['htm'], r.method);
  expect(claims['jti'], hasLength(32));
  expect(claims['iat'], closeTo(DateTime.now().millisecondsSinceEpoch ~/ 1000, 60));
  expect(claims['ath'], _digest(session ?? id));
  final key = SimplePublicKey(_bytes(jwk['x'] as String), type: KeyPairType.ed25519);
  final valid = await Ed25519().verify(
    utf8.encode('${parts[0]}.${parts[1]}'),
    signature: Signature(_bytes(parts.last), publicKey: key),
  );
  expect(valid, isTrue);
  return id;
}

Future<http.Response> approve(
  http.Request r, {
  int user = 1,
  int token = 9,
  Map<String, dynamic> override = const {},
}) async {
  expect(r.url.path, '$clientPath/api/client/android/authorize');
  expect(r.method, 'POST');
  expect(r.headers['Origin'], prismOrigin.origin);
  expect(jsonDecode(r.body), isEmpty);
  final session = r.headers['Authorization']!.split(' ').last;
  final id = await verifyProof(r, session: session);
  return http.Response(
    jsonEncode({
      'client_id': id,
      'token_id': token,
      'user_id': user,
      'expires_at': DateTime.now().millisecondsSinceEpoch ~/ 1000 + 3600,
      ...override,
    }),
    200,
  );
}
