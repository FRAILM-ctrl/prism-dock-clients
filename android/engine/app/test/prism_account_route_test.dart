import 'dart:convert';

import 'package:dsh_app/prism/account.dart';
import 'package:dsh_app/prism/account_route.dart';
import 'package:dsh_app/prism/bridge.dart';
import 'package:dsh_app/prism/gateway.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';

import 'package:dsh_app/prism/client_gateway.dart';

import 'prism_proof_fixture.dart';

void main() {
  final access = PrismAccess.account(
    AccountSession(1, 'test', 'session', 'sid', expiresAt: DateTime.now().millisecondsSinceEpoch ~/ 1000 + 3600),
  );
  test('authorize once without listing, creating or copying any website key; restore signed relay', () async {
    var posts = 0;
    final client = MockClient((r) async {
      posts++;
      expect(r.headers['Authorization'], 'Bearer session');
      expect(r.headers['New-Api-User'], '1');
      expect(r.headers['X-Auth-Session'], 'sid');
      return approve(r);
    });
    final result = await AccountRoute(access, client, current: () => true).resolve();
    expect(result.routeKey, 9);
    final raw = result.encode()!;
    expect(jsonDecode(raw), isNot(contains('key')));
    final restored = PrismAccess.restore(raw)!;
    final bound = await AccountRoute(restored, client, current: () => true).resolve();
    expect(posts, 1);
    final relay = bound.relayAccess();
    expect(relay.encode(), isNull);
    expect(relay.session, isNull);
    expect(identical(relay.relayAccess(), relay), isTrue);
    final url = clientUri(prismOrigin, '/v1beta/models/demo:streamGenerateContent?alt=sse');
    final r = http.Request('POST', url), second = http.Request('POST', url);
    await relay.authorize(r);
    await relay.authorize(second);
    expect(await verifyProof(r), result.device!.id);
    expect(await verifyProof(second), result.device!.id);
    expect(r.headers['dpop'], isNot(second.headers['dpop']));
    expect(r.headers.containsKey('X-Auth-Session'), isFalse);
    expect(r.headers.containsKey('New-Api-User'), isFalse);
    await expectLater(relay.catalog(MockClient((_) async => http.Response('', 401))), throwsA(isA<Notice>()));
    expect(posts, 1);
  });
  test('no previous ordinary route id, session, or expired device can become a model identity', () async {
    final old = jsonDecode(access.encode()!) as Json;
    old['routeKey'] = 45;
    final legacy = PrismAccess.restore(jsonEncode(old))!;
    expect(legacy.routeKey, isNull);
    expect(() => legacy.relayAccess(), throwsA(isA<Notice>()));
    expect(() => PrismBridge(legacy, [], () {}), throwsA(isA<Notice>()));
    final expired = PrismAccess.account(
      access.session!,
      routeKey: 2,
      device: (await ClientDevice.create()).approved(1),
    );
    await expectLater(
      AccountRoute(expired, MockClient((_) async => fail('must not reactivate')), current: () => true).resolve(),
      throwsA(isA<Notice>()),
    );
    expect(() => expired.relayAccess(), throwsA(isA<Notice>()));
    final req = http.Request('GET', clientUri(prismOrigin, '/v1/models'));
    expect(() => access.authorize(req), throwsA(isA<Notice>()));
    expect(req.headers, isEmpty);
  });
  test('manual website keys never enroll; external and unscoped requests fail closed', () async {
    final key = PrismAccess.key('sk-test');
    final unchanged = await AccountRoute(
      key,
      MockClient((_) async => fail('unexpected network')),
      current: () => true,
    ).resolve();
    expect(unchanged, same(key));
    for (final url in [
      prismOrigin.resolve('/v1/models'),
      Uri.parse('https://other.invalid$clientPath/v1/models'),
      prismOrigin.resolve('/client-gateway/windows/v1/models'),
    ]) {
      final req = http.Request('GET', url);
      expect(() => key.authorize(req), throwsA(isA<Notice>()));
      expect(req.headers, isEmpty);
    }
    for (final path in ['/../private', '//other.invalid/api', '/v1/models#fragment', '$clientPath/v1/models']) {
      expect(() => clientUri(prismOrigin, path), throwsA(isA<Notice>()));
    }
  });
  test('logout during enrollment discards the result, logout before it makes zero requests', () async {
    var valid = true, posts = 0;
    final route = AccountRoute(
      access,
      MockClient((r) async {
        posts++;
        valid = false;
        return approve(r);
      }),
      current: () => valid,
    );
    for (var i = 0; i < 2; i++) {
      await expectLater(route.resolve(), throwsA(isA<Notice>()));
    }
    expect(posts, 1);
  });
  test('malformed, wrong account, expired, secret-bearing and rejected grants are never retried', () async {
    for (final overrides in <Json?>[
      {'token': 'sk-unexpected'},
      {'client_id': 'wrong'},
      {'token_id': 0},
      {'user_id': 7},
      {'expires_at': 42},
      null,
    ]) {
      var posts = 0;
      final route = AccountRoute(
        access,
        MockClient((r) async {
          posts++;
          if (overrides == null) return http.Response('', 503);
          return approve(r, override: overrides);
        }),
        current: () => true,
      );
      await expectLater(route.resolve(), throwsA(isA<Notice>()));
      expect(posts, 1);
    }
  });
}
